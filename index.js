import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {
  compareAcrossProviders,
  detectHostCompilers,
  forwardToLiveLlm,
  getJsonBody,
  isAuthorizedRequest,
  runHostCompile,
  sendJson,
} from "./core.js";

const portArg = process.argv.find((a) => a.startsWith("--port="));
const PORT = Number(
  portArg ? portArg.split("=")[1] : process.env.SPACEBORN_PORT || 4310
);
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

async function handleRequest(req, res) {
  if (req.method === "OPTIONS") {
    return sendJson(res, 204, {});
  }

  if (req.method === "GET" && req.url === "/api/health") {
    return sendJson(res, 200, {
      status: "ok",
      service: "space-studio",
      runtime: "node-local",
      compilers: detectHostCompilers(),
    });
  }

  if (req.method === "POST" && req.url === "/api/analyze/compile") {
    if (!isAuthorizedRequest(req)) {
      return sendJson(res, 401, { error: "Unauthorized" });
    }
    try {
      const body = await getJsonBody(req);
      const result = await runHostCompile(body.language, body.code, body.filename);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 400, { error: String(err) });
    }
  }

  if (req.method === "POST" && req.url === "/api/llm/complete") {
    if (!isAuthorizedRequest(req)) {
      return sendJson(res, 401, { error: "Unauthorized" });
    }
    try {
      const body = await getJsonBody(req);
      const result = await forwardToLiveLlm(body);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (req.method === "POST" && req.url === "/api/llm/compare") {
    if (!isAuthorizedRequest(req)) {
      return sendJson(res, 401, { error: "Unauthorized" });
    }
    try {
      const body = await getJsonBody(req);
      const result = await compareAcrossProviders(body);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (req.method === "GET" && req.url === "/download") {
    const zipPath = path.resolve(import.meta.dirname, "..", "..", "space-studio.zip");
    if (fs.existsSync(zipPath)) {
      res.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Disposition": 'attachment; filename="space-studio.zip"',
      });
      fs.createReadStream(zipPath).pipe(res);
      return;
    }
    return sendJson(res, 404, { error: "Archive not found" });
  }

  if (req.url && req.url.startsWith("/api/")) {
    return sendJson(res, 404, { error: "Not found" });
  }

  if (req.method === "GET" && fs.existsSync(DIST_DIR)) {
    const cleanUrl = (req.url || "/").split("?")[0];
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

  return sendJson(res, 404, { error: "Not found" });
}

const server = http.createServer(handleRequest);

if (process.argv[1] && process.argv[1].endsWith("index.js")) {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`SPACE (ANSA) running at http://localhost:${PORT}`);
  });
}

export { detectHostCompilers, handleRequest, server };
