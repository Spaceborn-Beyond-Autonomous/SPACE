import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const ALLOWED_TOOLS = new Set([
  "gcc",
  "g++",
  "clang",
  "clang++",
  "rustc",
  "cargo",
  "iverilog",
  "vvp",
  "verilator",
  "yosys",
  "python3",
  "kicad-cli",
  "ngspice",
  "openlane",
  "openroad",
  "klayout",
  "ros2",
  "gz",
]);

const SAFE_FLAG_PATTERNS = [
  /^-O[0-3s]$/,
  /^-W(all|extra|error|pedantic|no-[a-z0-9-]+)$/,
  /^-std=[a-zA-Z0-9:+_-]+$/,
  /^--edition=(2015|2018|2021|2024)$/,
  /^-g2012$/,
  /^-D[A-Za-z0-9_=]+$/,
  /^-fsyntax-only$/,
  /^--emit=(metadata|llvm-ir|asm|obj)$/,
  /^--lint-only$/,
  /^-tnull$/,
  /^-(c|S|E|v|g|o|b|p|q|s|n|f)$/,
  /^--(erc|drc|bom|gerber|headless|version|check)$/,
  /^(sch|pcb|erc|drc|export|check|urdf)$/,
];

const FORBIDDEN_ARG_PATTERNS = [
  /^-wrapper/i,
  /^-Wl,/i,
  /^@/,
  /^-C$/,
  /^-C.+/,
  /[;|&$`><\r\n\0]/,
  /\.\./,
];

export function validateWorkerArgs(tool, args = []) {
  if (!ALLOWED_TOOLS.has(tool)) {
    throw new Error(`Unsupported or disallowed worker tool: ${String(tool)}`);
  }
  if (!Array.isArray(args)) {
    throw new Error("Worker args must be an array of strings.");
  }
  if (args.length > 48) {
    throw new Error("Too many worker arguments.");
  }

  const sanitized = [];
  for (const raw of args) {
    const arg = String(raw);
    if (!arg || arg.length > 256) {
      throw new Error("Invalid worker argument length.");
    }
    for (const bad of FORBIDDEN_ARG_PATTERNS) {
      if (bad.test(arg)) {
        throw new Error(`Forbidden worker argument rejected: ${arg}`);
      }
    }
    if (arg.startsWith("-")) {
      const ok = SAFE_FLAG_PATTERNS.some((re) => re.test(arg));
      if (!ok) {
        throw new Error(`Worker flag not on allowlist: ${arg}`);
      }
    } else {
      if (path.isAbsolute(arg) || /^[A-Za-z]:/.test(arg) || !/^[A-Za-z0-9._/+-]+$/.test(arg)) {
        throw new Error(`Unsafe worker positional argument rejected: ${arg}`);
      }
    }
    sanitized.push(arg);
  }
  return sanitized;
}

export function sanitizeWorkerEnv(jobDir) {
  return {
    PATH: `/opt/space-tools/bin:${process.env.PATH || "/usr/local/bin:/usr/bin:/bin"}`,
    HOME: jobDir,
    TMPDIR: jobDir,
    TMP: jobDir,
    TEMP: jobDir,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
  };
}

export function detectWorkerTools() {
  const found = {};
  const pathDirs = (`/opt/space-tools/bin:${process.env.PATH || ""}`).split(path.delimiter);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const bin of ALLOWED_TOOLS) {
    found[bin] = false;
    for (const dir of pathDirs) {
      if (!dir) continue;
      for (const ext of exts) {
        if (fs.existsSync(path.join(dir, bin + ext))) {
          found[bin] = true;
          break;
        }
      }
      if (found[bin]) break;
    }
  }
  return found;
}

function resolveSafeJobFile(jobDir, relPath) {
  const clean = String(relPath || "").replace(/\\/g, "/");
  if (!clean || clean.includes("\0") || path.isAbsolute(clean) || /^[A-Za-z]:/.test(clean)) {
    throw new Error(`Unsafe job file path: ${relPath}`);
  }
  const resolved = path.resolve(jobDir, clean);
  const rel = path.relative(jobDir, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path traversal rejected: ${relPath}`);
  }
  return { resolved, rel: rel.replace(/\\/g, "/") };
}

function verifyWorkerAuth(req) {
  const secret = process.env.WORKER_SHARED_SECRET?.trim() || "";
  if (process.env.NODE_ENV === "production" && !secret) {
    return { ok: false, status: 503, error: "WORKER_SHARED_SECRET is not configured in production" };
  }
  if (!secret) {
    return { ok: true };
  }
  const provided = String(req.headers?.["x-worker-secret"] || "").trim();
  if (!provided || provided.length !== secret.length) {
    return { ok: false, status: 401, error: "Unauthorized worker request" };
  }
  const match = crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(secret));
  return match ? { ok: true } : { ok: false, status: 401, error: "Unauthorized worker request" };
}

function readJsonBody(req, maxBytes = 4_000_000) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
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
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        chunks.length = 0;
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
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

const WORKER_TOOL_ALLOWLIST = Object.freeze({
  gcc: "gcc",
  "g++": "g++",
  clang: "clang",
  "clang++": "clang++",
  rustc: "rustc",
  cargo: "cargo",
  iverilog: "iverilog",
  verilator: "verilator",
  yosys: "yosys",
  python3: "python3",
  "kicad-cli": "kicad-cli",
  ngspice: "ngspice",
  openlane: "openlane",
  openroad: "openroad",
  klayout: "klayout",
  ros2: "ros2",
  gz: "gz",
});

function sanitizeResponsePayload(status, data) {
  if (!data || typeof data !== "object") return data;
  if (status >= 500 && typeof data.error === "string") {
    return {
      ...data,
      error: data.error.split(/\r?\n\s+at\s+/)[0].slice(0, 300),
    };
  }
  return data;
}

function sendJson(res, status, data) {
  const headers = { "Content-Type": "application/json" };
  if (status === 413) {
    headers.Connection = "close";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(sanitizeResponsePayload(status, data)));
}

const activeJobs = new Map();

export async function handleWorkerRequest(req, res) {
  const url = (req.url || "/").split("?")[0];

  if (req.method === "GET" && url === "/health") {
    return sendJson(res, 200, {
      status: "ok",
      service: "space-worker",
      authConfigured: Boolean(process.env.WORKER_SHARED_SECRET?.trim()),
      tools: detectWorkerTools(),
      limits: {
        maxTimeoutMs: Number(process.env.MAX_JOB_TIMEOUT_MS || 60000),
        maxMemoryMb: Number(process.env.MAX_MEMORY_MB || 512),
      },
      activeJobs: activeJobs.size,
    });
  }

  const auth = verifyWorkerAuth(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { error: auth.error });
  }

  const cancelMatch = url.match(/^\/cancel\/([A-Za-z0-9_-]+)$/);
  if (req.method === "POST" && cancelMatch) {
    const jobId = cancelMatch[1];
    const entry = activeJobs.get(jobId);
    if (!entry) {
      return sendJson(res, 404, { error: "Active job not found", jobId });
    }
    entry.cancelled = true;
    try {
      entry.child.kill("SIGTERM");
      setTimeout(() => {
        try {
          if (!entry.exited) entry.child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 1000).unref();
    } catch {
      // ignore
    }
    return sendJson(res, 200, { cancelled: true, jobId });
  }

  if (req.method === "POST" && url === "/execute") {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err && typeof err === "object" && err.statusCode === 413) {
        return sendJson(res, 413, { error: "Payload too large" });
      }
      return sendJson(res, 400, { error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` });
    }

    const jobId = /^[A-Za-z0-9_-]{4,64}$/.test(String(body.jobId || ""))
      ? String(body.jobId)
      : crypto.randomUUID();
    if (activeJobs.has(jobId)) {
      return sendJson(res, 409, { error: `Job already active: ${jobId}`, jobId });
    }
    const rawTool = String(body.tool || "").trim();
    const maxTimeout = Math.max(1000, Math.min(Number(process.env.MAX_JOB_TIMEOUT_MS || 60000), 120000));
    const clampedTimeoutMs = Math.max(500, Math.min(Math.trunc(Number(body.timeoutMs) || maxTimeout), maxTimeout));

    let safeArgs;
    try {
      safeArgs = validateWorkerArgs(rawTool, body.args || []);
    } catch (err) {
      return sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid worker arguments" });
    }
    const safeTool = WORKER_TOOL_ALLOWLIST[rawTool];
    if (!safeTool) {
      return sendJson(res, 400, { error: "Disallowed worker tool" });
    }

    const uniqueRunId = `${jobId}-${crypto.randomUUID().slice(0, 8)}`;
    const jobDir = path.join(os.tmpdir(), `space-job-${uniqueRunId}`);
    fs.mkdirSync(jobDir, { recursive: true });

    try {
      const stagedFiles = [];
      if (Array.isArray(body.files) && body.files.length > 0) {
        for (const f of body.files.slice(0, 64)) {
          const { resolved, rel } = resolveSafeJobFile(jobDir, f.path);
          fs.mkdirSync(path.dirname(resolved), { recursive: true });
          fs.writeFileSync(resolved, String(f.content || ""), "utf8");
          stagedFiles.push(rel);
        }
      } else if (body.entryFile) {
        const { resolved, rel } = resolveSafeJobFile(jobDir, body.entryFile);
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        fs.writeFileSync(resolved, String(body.content || ""), "utf8");
        stagedFiles.push(rel);
      }

      const started = Date.now();
      const safeArgList = safeArgs.map((a) => String(a));
      const result = await new Promise((resolve) => {
        const child = spawn(safeTool, safeArgList, {
          cwd: jobDir,
          env: sanitizeWorkerEnv(jobDir),
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
        });

        const state = { child, cancelled: false, timedOut: false, exited: false };
        activeJobs.set(jobId, state);
        child.once("exit", () => {
          state.exited = true;
        });

        let stdout = "";
        let stderr = "";
        const MAX_OUTPUT = 512 * 1024;

        child.stdout.on("data", (chunk) => {
          if (stdout.length < MAX_OUTPUT) {
            stdout += chunk.toString("utf8").slice(0, MAX_OUTPUT - stdout.length);
          }
        });
        child.stderr.on("data", (chunk) => {
          if (stderr.length < MAX_OUTPUT) {
            stderr += chunk.toString("utf8").slice(0, MAX_OUTPUT - stderr.length);
          }
        });

        const timer = setTimeout(() => {
          state.timedOut = true;
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }, clampedTimeoutMs);

        child.on("error", (err) => {
          state.exited = true;
          clearTimeout(timer);
          activeJobs.delete(jobId);
          resolve({
            jobId,
            tool: safeTool,
            executed: false,
            status: err && err.code === "ENOENT" ? "requires_tool" : "failed",
            exitCode: 127,
            stdout,
            stderr: stderr || err.message,
            durationMs: Date.now() - started,
            stagedFiles,
          });
        });

        child.on("close", (code) => {
          clearTimeout(timer);
          activeJobs.delete(jobId);
          const status = state.cancelled
            ? "cancelled"
            : state.timedOut
            ? "failed"
            : code === 0
            ? "succeeded"
            : "failed";
          resolve({
            jobId,
            tool: safeTool,
            executed: true,
            status,
            exitCode: typeof code === "number" ? code : 1,
            stdout,
            stderr: state.timedOut ? `${stderr}\n[worker] Job exceeded timeout (${clampedTimeoutMs}ms)`.trim() : stderr,
            durationMs: Date.now() - started,
            stagedFiles,
          });
        });
      });

      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    } finally {
      try {
        fs.rmSync(jobDir, { recursive: true, force: true });
      } catch {
        // best effort cleanup
      }
    }
  }

  return sendJson(res, 404, { error: "Not found" });
}

export function createWorkerServer() {
  return http.createServer(handleWorkerRequest);
}

if (process.argv[1] && process.argv[1].endsWith("worker-server.mjs")) {
  const port = Number(process.env.WORKER_PORT || 4320);
  const srv = createWorkerServer();
  srv.listen(port, "0.0.0.0", () => {
    console.log(`SPACE worker listening on 0.0.0.0:${port}`);
  });
}
