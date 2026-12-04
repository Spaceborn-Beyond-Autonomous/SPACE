import dns from "node:dns";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

dns.setDefaultResultOrder("ipv4first");

// Load local .env if present (without overwriting existing process.env vars)
const __envPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".env");
if (fs.existsSync(__envPath)) {
  for (const rawLine of fs.readFileSync(__envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}
import { WebSocketServer } from "ws";
import {
  compareAcrossProviders,
  detectHostCompilers,
  forwardToLiveLlm,
  isAuthorizedRequest,
  runHostCompile,
} from "./core.js";
import {
  applyCorsHeaders,
  authenticateRequest,
  getJsonBody,
  sendJsonCors,
} from "./lib/security.js";
import { store } from "./lib/supabaseAdmin.js";
import { handleProjectsRoute } from "./routes/projects.js";
import { handleWorkerRoutes } from "./routes/workers.js";
import { handleGitRoute } from "./routes/git.js";
import { handleAgentsRoute } from "./routes/agents.js";
import { handleOrgsRoute } from "./routes/orgs.js";
import { handleExtensionsRoute } from "./routes/extensions.js";
import { handleMcpRoute } from "./routes/mcp.js";
import { handleA2aRoute } from "./routes/a2a.js";
import { handleLspRoute, attachLspWebSocket } from "./ws/lspBridge.js";
import { attachWorkerWebSocket } from "./ws/workerStream.js";
import { handleRtlEdaRoute } from "./routes/rtlEda.js";
import { handlePcbRoute } from "./routes/pcb.js";
import { handleRoboticsRoute } from "./routes/robotics.js";

const portArg = process.argv.find((a) => a.startsWith("--port="));
const PORT = Number(
  portArg
    ? portArg.split("=")[1]
    : process.env.PORT || process.env.SPACEBORN_PORT || 4310
);
const HOST =
  process.env.SPACEBORN_HOST ||
  (process.env.PORT || process.env.NODE_ENV === "production"
    ? "0.0.0.0"
    : "127.0.0.1");

const DIST_DIR = path.resolve(import.meta.dirname, "..", "dist");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
};

function resolveErrorStatusCode(err, fallback = 500) {
  const code = err && typeof err === "object" ? err.statusCode : undefined;
  return typeof code === "number" && Number.isInteger(code) && code >= 400 && code < 600
    ? code
    : fallback;
}

async function isLegacyAuthorized(req) {
  if (process.env.NODE_ENV === "production") {
    const authCtx = await authenticateRequest(req);
    return authCtx?.authenticated === true;
  }
  return isAuthorizedRequest(req);
}

async function handleRequest(req, res) {
  try {
    applyCorsHeaders(req, res);

    if (req.method === "OPTIONS") {
      return sendJsonCors(res, 204, {}, req);
    }

    const url = new URL(req.url || "/", "http://localhost");
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/api/health") {
      return sendJsonCors(
        res,
        200,
        {
          status: "ok",
          service: "space-studio",
          runtime: "node-local",
          compilers: detectHostCompilers(),
          envConfigured: {
            anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
            openai: Boolean(process.env.OPENAI_API_KEY),
            gemini: Boolean(process.env.GEMINI_API_KEY),
            deepseek: Boolean(process.env.DEEPSEEK_API_KEY),
            onPremVllm: Boolean(process.env.SPACEBORN_VLLM_URL && process.env.SPACEBORN_VLLM_KEY),
          },
          fullStack: {
            supabaseConfigured: store.isCloudConfigured(),
            workerConfigured: Boolean(process.env.WORKER_URL?.trim()),
            a2aAgentCard: "/.well-known/agent.json",
            protocols: ["mcp", "a2a", "lsp"],
            websockets: ["/ws/lsp", "/ws/workers"],
          },
        },
        req
      );
    }

    if (req.method === "POST" && pathname === "/api/analyze/compile") {
      if (!(await isLegacyAuthorized(req))) {
        return sendJsonCors(res, 401, { error: "Unauthorized" }, req);
      }
      try {
        const body = await getJsonBody(req);
        const result = await runHostCompile(body.language, body.code, body.filename);
        return sendJsonCors(res, 200, result, req);
      } catch (err) {
        return sendJsonCors(
          res,
          resolveErrorStatusCode(err, 400),
          { error: err instanceof Error ? err.message : String(err) },
          req
        );
      }
    }

    if (req.method === "POST" && pathname === "/api/llm/complete") {
      if (!(await isLegacyAuthorized(req))) {
        return sendJsonCors(res, 401, { error: "Unauthorized" }, req);
      }
      try {
        const body = await getJsonBody(req);
        const result = await forwardToLiveLlm(body);
        return sendJsonCors(res, 200, result, req);
      } catch (err) {
        return sendJsonCors(
          res,
          resolveErrorStatusCode(err, 502),
          { error: err instanceof Error ? err.message : String(err) },
          req
        );
      }
    }

    if (req.method === "POST" && pathname === "/api/llm/compare") {
      if (!(await isLegacyAuthorized(req))) {
        return sendJsonCors(res, 401, { error: "Unauthorized" }, req);
      }
      try {
        const body = await getJsonBody(req);
        const result = await compareAcrossProviders(body);
        return sendJsonCors(res, 200, result, req);
      } catch (err) {
        return sendJsonCors(
          res,
          resolveErrorStatusCode(err, 500),
          { error: err instanceof Error ? err.message : String(err) },
          req
        );
      }
    }

    if (req.method === "GET" && pathname === "/download") {
      const zipPath = path.resolve(import.meta.dirname, "..", "..", "space-studio.zip");
      if (fs.existsSync(zipPath)) {
        res.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Disposition": 'attachment; filename="space-studio.zip"',
        });
        fs.createReadStream(zipPath).pipe(res);
        return;
      }
      return sendJsonCors(res, 404, { error: "Archive not found" }, req);
    }

    // Public A2A discovery endpoint
    if (req.method === "GET" && pathname === "/.well-known/agent.json") {
      const handled = await handleA2aRoute(req, res, pathname, url, null);
      if (handled) return;
    }

    // Mount M2 & M3 full-stack API routes
    if (pathname.startsWith("/api/")) {
      const authCtx = await authenticateRequest(req);
      const routeHandlers = [
        handleGitRoute,
        handleProjectsRoute,
        handleWorkerRoutes,
        handleAgentsRoute,
        handleOrgsRoute,
        handleExtensionsRoute,
        handleMcpRoute,
        handleA2aRoute,
        handleLspRoute,
        handleRtlEdaRoute,
        handlePcbRoute,
        handleRoboticsRoute,
      ];

      for (const handler of routeHandlers) {
        const handled = await handler(req, res, pathname, url, authCtx);
        if (handled) return;
      }

      return sendJsonCors(res, 404, { error: "Not found" }, req);
    }

    if (req.method === "GET" && fs.existsSync(DIST_DIR)) {
      const cleanUrl = pathname || "/";
      const relPath = cleanUrl === "/" ? "index.html" : cleanUrl.replace(/^\/+/, "");
      const resolved = path.resolve(DIST_DIR, relPath);
      const targetPath =
        resolved.startsWith(DIST_DIR) &&
        fs.existsSync(resolved) &&
        fs.statSync(resolved).isFile()
          ? resolved
          : path.join(DIST_DIR, "index.html");

      if (fs.existsSync(targetPath)) {
        const ext = path.extname(targetPath).toLowerCase();
        res.writeHead(200, {
          "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
        });
        fs.createReadStream(targetPath).pipe(res);
        return;
      }
    }

    return sendJsonCors(res, 404, { error: "Not found" }, req);
  } catch (err) {
    if (!res.headersSent) {
      return sendJsonCors(
        res,
        resolveErrorStatusCode(err, 500),
        { error: err instanceof Error ? err.message : "Internal server error" },
        req
      );
    }
    res.end();
  }
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    if (!res.headersSent) {
      sendJsonCors(
        res,
        resolveErrorStatusCode(err, 500),
        { error: err instanceof Error ? err.message : "Internal server error" },
        req
      );
    } else {
      res.end();
    }
  });
});

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url || "/", "http://localhost");
  } catch {
    socket.destroy();
    return;
  }

  if (url.pathname === "/ws/lsp") {
    attachLspWebSocket(wss, req, socket, head, url).catch(() => {
      socket.destroy();
    });
    return;
  }

  if (url.pathname === "/ws/workers") {
    attachWorkerWebSocket(wss, req, socket, head, url).catch(() => {
      socket.destroy();
    });
    return;
  }

  socket.destroy();
});

const isDirectEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntrypoint) {
  server.listen(PORT, HOST, () => {
    console.log(`SPACE (ANSA) running at http://${HOST}:${PORT}`);
  });
}

export { detectHostCompilers, handleRequest, server };
