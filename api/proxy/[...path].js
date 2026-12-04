import { Readable } from "node:stream";
import {
  applyCorsHeaders,
  sendJsonCors,
  validateExternalWebhookUrl,
} from "../../server/lib/security.js";

const HOP_BY_HOP_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "content-length",
]);

const SAFE_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "content-disposition",
  "x-accel-buffering",
  "x-request-id",
];

function readRawRequestBody(req, maxBytes = 4_000_000) {
  if (req.body !== undefined) {
    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > maxBytes) {
        return Promise.reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
      }
      return Promise.resolve(req.body.length > 0 ? req.body : undefined);
    }
    if (typeof req.body === "string") {
      if (Buffer.byteLength(req.body, "utf8") > maxBytes) {
        return Promise.reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
      }
      return Promise.resolve(req.body.length > 0 ? req.body : undefined);
    }
    if (typeof req.body === "object" && req.body !== null) {
      const serialized = JSON.stringify(req.body);
      if (Buffer.byteLength(serialized, "utf8") > maxBytes) {
        return Promise.reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
      }
      return Promise.resolve(serialized);
    }
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let byteLength = 0;
    let settled = false;

    const cleanup = () => {
      if (typeof req.off === "function") {
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("error", onError);
      } else if (typeof req.removeListener === "function") {
        req.removeListener("data", onData);
        req.removeListener("end", onEnd);
        req.removeListener("error", onError);
      }
    };

    const onData = (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
      byteLength += buf.length;
      if (byteLength > maxBytes) {
        settled = true;
        chunks.length = 0;
        cleanup();
        if (typeof req.pause === "function") {
          req.pause();
        }
        reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (chunks.length === 0 || byteLength === 0) {
        resolve(undefined);
        return;
      }
      const out = Buffer.concat(chunks);
      chunks.length = 0;
      resolve(out);
    };

    const onError = (err) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      cleanup();
      reject(err);
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return sendJsonCors(res, 204, {}, req);
  }

  const rawBackend = process.env.RENDER_BACKEND_URL?.trim();
  if (!rawBackend) {
    return sendJsonCors(res, 503, { error: "RENDER_BACKEND_URL is not configured" }, req);
  }

  let baseUrl;
  try {
    const validated = validateExternalWebhookUrl(rawBackend);
    const parsed = new URL(validated);
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== "https:" ||
      host === "127.0.0.1" ||
      host === "localhost" ||
      host === "[::1]"
    ) {
      throw new Error("RENDER_BACKEND_URL must be a public HTTPS URL.");
    }
    baseUrl = validated.replace(/\/+$/, "");
  } catch (err) {
    return sendJsonCors(
      res,
      500,
      { error: `Invalid RENDER_BACKEND_URL: ${err instanceof Error ? err.message : String(err)}` },
      req
    );
  }

  const rawUrl = String(req.url || "/");
  const stripped = rawUrl.replace(/^\/api\/proxy(?=\/|\?|$)/, "");
  let targetSuffix;
  if (!stripped || stripped === "/") {
    targetSuffix = "";
  } else if (stripped.startsWith("?") || stripped.startsWith("/")) {
    targetSuffix = stripped;
  } else {
    targetSuffix = `/${stripped}`;
  }
  const targetUrl = `${baseUrl}/api${targetSuffix}`;

  const forwardHeaders = {};
  for (const [k, v] of Object.entries(req.headers || {})) {
    const lower = k.toLowerCase();
    if (!HOP_BY_HOP_HEADERS.has(lower) && v !== undefined) {
      forwardHeaders[lower] = Array.isArray(v) ? v.join(", ") : String(v);
    }
  }

  let bodyPayload;
  if (!["GET", "HEAD"].includes(String(req.method || "GET").toUpperCase())) {
    try {
      bodyPayload = await readRawRequestBody(req);
    } catch (err) {
      const status = err && typeof err === "object" && err.statusCode === 413 ? 413 : 400;
      return sendJsonCors(
        res,
        status,
        { error: err instanceof Error ? err.message : "Invalid request body" },
        req
      );
    }
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method || "GET",
      headers: forwardHeaders,
      body: bodyPayload,
      redirect: "error",
    });

    const corsHeaders = applyCorsHeaders(req, res);
    const responseHeaders = { ...corsHeaders };
    for (const hdr of SAFE_RESPONSE_HEADERS) {
      const val = upstream.headers.get(hdr);
      if (val !== null) {
        responseHeaders[hdr] = val;
      }
    }
    if (!responseHeaders["content-type"]) {
      responseHeaders["content-type"] = "application/json";
    }

    res.writeHead(upstream.status, responseHeaders);

    if (upstream.body) {
      if (typeof res.on === "function") {
        await new Promise((resolve, reject) => {
          const nodeStream = Readable.fromWeb(upstream.body);
          nodeStream.on("error", reject);
          res.on("close", () => nodeStream.destroy());
          res.on("finish", resolve);
          nodeStream.pipe(res);
        });
      } else {
        const reader = upstream.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.length > 0) {
            res.write(Buffer.from(value));
          }
        }
        res.end();
      }
      return;
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    res.end(buf.length > 0 ? buf : undefined);
  } catch (err) {
    if (!res.headersSent) {
      return sendJsonCors(
        res,
        502,
        { error: `Proxy upstream error: ${err instanceof Error ? err.message : String(err)}` },
        req
      );
    }
    res.end();
  }
}
