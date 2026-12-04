import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectHostCompilers } from "../core.js";
import {
  applyCorsHeaders,
  authenticateRequest,
  authorizeProjectAccess,
  getJsonBody,
  requireOrgRole,
  resolveSandboxPath,
  sendJsonCors,
  validateWorkerArgs,
  validateWorkerEndpointUrl,
} from "../lib/security.js";
import defaultStore, { DEFAULT_ORG_ID } from "../lib/supabaseAdmin.js";
import { emitJobEvent, subscribeJobEvents } from "../lib/workerEvents.js";
import { resolveProjectByIdOrSlug } from "./projects.js";

const activeJobs = new Map();
const cancelledJobs = new Set();
const timedOutJobs = new Set();

function markJobCancelled(jobId) {
  cancelledJobs.add(jobId);
  if (cancelledJobs.size > 2000) {
    const oldest = cancelledJobs.values().next().value;
    if (oldest !== undefined) cancelledJobs.delete(oldest);
  }
}

function classifyStoreErrorStatus(err, fallback = 400) {
  if (err && typeof err.statusCode === "number" && err.statusCode >= 400 && err.statusCode < 600) {
    return err.statusCode;
  }
  const msg = err instanceof Error ? err.message : String(err || "");
  if (/\bnot found\b|PGRST116|failed \(404\)/i.test(msg)) {
    return 404;
  }
  if (/forbidden|unauthorized/i.test(msg)) {
    return 403;
  }
  return fallback;
}

async function resolveEffectiveOrgId(authCtx, explicitOrgId, store) {
  const clean = String(explicitOrgId || "").trim();
  if (clean) return clean;
  if (
    authCtx?.authMode === "supabase-jwt" &&
    authCtx?.user?.id &&
    typeof store?.listOrgs === "function"
  ) {
    const orgs = await store.listOrgs(authCtx.user.id);
    if (Array.isArray(orgs) && orgs.length > 0 && orgs[0]?.id) {
      return orgs[0].id;
    }
    return null;
  }
  return DEFAULT_ORG_ID;
}

async function canAccessJob(authCtx, job, allowedRoles, store, projectCache = null) {
  if (!job) {
    return { ok: false, status: 404, error: "Job not found" };
  }
  if (job.project_id) {
    let project = projectCache?.get(job.project_id);
    if (project === undefined) {
      project = await store.getProject(job.project_id);
      if (projectCache) projectCache.set(job.project_id, project);
    }
    if (project) {
      return authorizeProjectAccess(authCtx, project, allowedRoles, store);
    }
    if (
      authCtx.authMode === "local-dev" ||
      authCtx.authMode === "access-token" ||
      job.created_by === authCtx.user.id
    ) {
      return { ok: true, role: authCtx.user.role || "owner" };
    }
    return { ok: false, status: 403, error: "Forbidden: job belongs to another project" };
  }
  if (
    authCtx.authMode === "local-dev" ||
    authCtx.authMode === "access-token" ||
    job.created_by === authCtx.user.id
  ) {
    return { ok: true, role: authCtx.user.role || "owner" };
  }
  return { ok: false, status: 403, error: "Forbidden: scratch job belongs to another user" };
}

async function isJobCancelled(jobId, store) {
  if (cancelledJobs.has(jobId)) return true;
  const active = activeJobs.get(jobId);
  if (active?.cancelled) return true;
  if (store && typeof store.getJob === "function") {
    try {
      const stored = await store.getJob(jobId);
      if (stored?.status === "cancelled") {
        markJobCancelled(jobId);
        return true;
      }
    } catch {
      // ignore lookup errors during cancellation check
    }
  }
  return false;
}

function parseRouteArgs(req, pathnameOrCtx, urlArg, authCtxArg, storeArg) {
  if (pathnameOrCtx && typeof pathnameOrCtx === "object" && !(pathnameOrCtx instanceof URL)) {
    const ctx = pathnameOrCtx;
    const parsedUrl = ctx.url instanceof URL ? ctx.url : new URL(req.url || "/", "http://127.0.0.1");
    return {
      pathname: ctx.pathname || parsedUrl.pathname,
      url: parsedUrl,
      authCtx: ctx.authCtx ?? null,
      store: ctx.store || defaultStore,
    };
  }
  const parsedUrl = urlArg instanceof URL ? urlArg : new URL(req.url || "/", "http://127.0.0.1");
  return {
    pathname: typeof pathnameOrCtx === "string" ? pathnameOrCtx : parsedUrl.pathname,
    url: parsedUrl,
    authCtx: authCtxArg ?? null,
    store: storeArg || defaultStore,
  };
}

export function sanitizeWorkerEnv(jobDir) {
  const env = {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: jobDir,
    TMPDIR: jobDir,
    TMP: jobDir,
    TEMP: jobDir,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
  };
  if (process.platform === "win32" && process.env.SystemRoot) {
    env.SystemRoot = process.env.SystemRoot;
  }
  return env;
}

export function detectDockerCli() {
  const pathDirs = (process.env.PATH || "").split(path.delimiter);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const dir of pathDirs) {
    if (!dir) continue;
    for (const ext of exts) {
      if (fs.existsSync(path.join(dir, `docker${ext}`))) {
        return true;
      }
    }
  }
  return false;
}

export function detectAllWorkerTools() {
  const base = detectHostCompilers();
  const extra = ["python3", "kicad-cli", "ngspice", "openlane", "openroad", "klayout", "ros2", "gz"];
  const pathDirs = (process.env.PATH || "").split(path.delimiter);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];

  const tools = { ...base };
  for (const bin of extra) {
    tools[bin] = false;
    for (const dir of pathDirs) {
      if (!dir) continue;
      for (const ext of exts) {
        if (fs.existsSync(path.join(dir, bin + ext))) {
          tools[bin] = true;
          break;
        }
      }
      if (tools[bin]) break;
    }
  }
  return tools;
}

export async function getWorkerCapabilities() {
  const workerUrl = process.env.WORKER_URL?.trim() || "";
  const dockerSandboxEnabled = process.env.SPACE_ENABLE_DOCKER_SANDBOX === "1" && detectDockerCli();

  let isolationMode = "isolated-subprocess";
  let tools = detectAllWorkerTools();
  const limits = {
    memoryMb: Number(process.env.MAX_MEMORY_MB || 512),
    cpus: Number(process.env.MAX_CPUS || 2),
    timeoutMs: Number(process.env.MAX_JOB_TIMEOUT_MS || 30000),
  };

  if (workerUrl) {
    isolationMode = "remote-docker-worker";
    try {
      const validated = validateWorkerEndpointUrl(workerUrl);
      const resp = await fetch(`${validated.replace(/\/+$/, "")}/health`, {
        signal: AbortSignal.timeout(2500),
      });
      if (resp.ok) {
        const remote = await resp.json();
        if (remote?.tools) tools = remote.tools;
        if (remote?.limits) {
          limits.memoryMb = remote.limits.maxMemoryMb || limits.memoryMb;
          limits.timeoutMs = remote.limits.maxTimeoutMs || limits.timeoutMs;
        }
      }
    } catch {
      // Keep local detected tool map if remote health ping is unreachable
    }
  } else if (dockerSandboxEnabled) {
    isolationMode = "docker-cli-sandbox";
  }

  return {
    isolationMode,
    tools,
    limits,
    workerUrlConfigured: Boolean(workerUrl),
  };
}

function resolveToolAndArgs({ language, tool, entryFile, args, isolationMode, tools }) {
  const safeEntry = String(entryFile || "").trim() || (
    language === "rust"
      ? "main.rs"
      : language === "rtl"
      ? "module.sv"
      : language === "cpp"
      ? "main.cpp"
      : "main.c"
  );

  let selectedTool = tool ? String(tool).trim() : "";
  let selectedArgs = Array.isArray(args) ? args.map(String) : null;

  if (!selectedTool) {
    if (language === "c") {
      selectedTool = tools.clang ? "clang" : tools.gcc ? "gcc" : "gcc";
      if (!selectedArgs) {
        selectedArgs = ["-fsyntax-only", "-Wall", "-Wextra", "-std=c11", safeEntry];
      }
    } else if (language === "cpp") {
      selectedTool = tools["clang++"] ? "clang++" : tools["g++"] ? "g++" : "g++";
      if (!selectedArgs) {
        selectedArgs = ["-fsyntax-only", "-Wall", "-Wextra", "-std=c++20", safeEntry];
      }
    } else if (language === "rust") {
      selectedTool = "rustc";
      if (!selectedArgs) {
        selectedArgs = ["--edition=2021", "--emit=metadata", safeEntry];
      }
    } else if (language === "rtl") {
      if (tools.verilator) {
        selectedTool = "verilator";
        if (!selectedArgs) selectedArgs = ["--lint-only", "-Wall", safeEntry];
      } else {
        selectedTool = "iverilog";
        if (!selectedArgs) selectedArgs = ["-g2012", "-tnull", safeEntry];
      }
    } else {
      return {
        tool: null,
        args: [],
        entryFile: safeEntry,
        requiresToolReason: `No native worker compiler mapped for language "${language || "unknown"}".`,
      };
    }
  }

  if (!selectedArgs) {
    selectedArgs = [safeEntry];
  }

  // Validate against strict allowlist
  const validatedArgs = validateWorkerArgs(selectedTool, selectedArgs);

  // Enforce syntax/lint/compile-only restriction in isolated-subprocess mode
  if (isolationMode === "isolated-subprocess") {
    if (["gcc", "g++", "clang", "clang++"].includes(selectedTool)) {
      const hasSafeCompileFlag = validatedArgs.some((a) =>
        ["-fsyntax-only", "-c", "-S", "-E", "--version"].includes(a)
      );
      if (!hasSafeCompileFlag) {
        validatedArgs.unshift("-fsyntax-only");
      }
    } else if (selectedTool === "rustc") {
      const hasMetaFlag = validatedArgs.some((a) => a.startsWith("--emit=") || a === "--version");
      if (!hasMetaFlag) {
        validatedArgs.unshift("--emit=metadata");
      }
    } else if (selectedTool === "verilator") {
      if (!validatedArgs.includes("--lint-only") && !validatedArgs.includes("--version")) {
        validatedArgs.unshift("--lint-only");
      }
    } else if (selectedTool === "iverilog") {
      if (!validatedArgs.includes("-tnull") && !validatedArgs.includes("-E")) {
        validatedArgs.unshift("-tnull");
      }
    } else if (["python3", "vvp", "ros2", "gz"].includes(selectedTool)) {
      if (!validatedArgs.includes("--version") && !validatedArgs.includes("--check")) {
        throw new Error(
          `Tool "${selectedTool}" requires Docker worker isolation (WORKER_URL) for execution beyond --version/--check.`
        );
      }
    } else if (
      ["cargo", "yosys", "ngspice", "kicad-cli", "openlane", "openroad", "klayout"].includes(selectedTool)
    ) {
      const allowedInfoFlags = new Set(["--version", "--help", "-V"]);
      if (
        validatedArgs.length === 0 ||
        !validatedArgs.every((a) => allowedInfoFlags.has(a))
      ) {
        throw new Error(
          `Tool "${selectedTool}" requires Docker worker isolation (WORKER_URL) for execution beyond --version/--help/-V.`
        );
      }
    }
  }

  return {
    tool: selectedTool,
    args: validatedArgs,
    entryFile: safeEntry,
    requiresToolReason: null,
  };
}

async function executeViaRemoteWorker(workerUrl, payload, jobId, timeoutMs, meta = {}) {
  const endpoint = validateWorkerEndpointUrl(workerUrl).replace(/\/+$/, "");
  const secret = process.env.WORKER_SHARED_SECRET?.trim() || "";
  const headers = { "Content-Type": "application/json" };
  if (secret) {
    headers["X-Worker-Secret"] = secret;
  }

  const controller = new AbortController();
  const state = {
    type: "remote",
    workerUrl: endpoint,
    controller,
    cancelled: false,
    projectId: meta.projectId || null,
    createdBy: meta.createdBy || null,
  };
  activeJobs.set(jobId, state);

  const clampedRemoteTimeoutMs = Math.max(1000, Math.min(Math.trunc(Number(timeoutMs) || 10000), 120000));
  const timer = setTimeout(() => {
    if (!state.cancelled && !cancelledJobs.has(jobId)) {
      timedOutJobs.add(jobId);
    }
    controller.abort();
  }, clampedRemoteTimeoutMs + 2000);
  try {
    const resp = await fetch(`${endpoint}/execute`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jobId,
        tool: payload.tool,
        args: payload.args,
        entryFile: payload.entryFile,
        content: payload.content,
        files: payload.files,
        timeoutMs,
      }),
      signal: controller.signal,
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data?.error || `Remote worker returned ${resp.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
    activeJobs.delete(jobId);
  }
}

const SUBPROCESS_EXECUTABLE_ALLOWLIST = Object.freeze({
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

async function executeInSubprocess({ jobId, tool, args, jobDir, timeoutMs, useDockerCli, projectId, createdBy }) {
  const started = Date.now();
  const safeTool = SUBPROCESS_EXECUTABLE_ALLOWLIST[String(tool || "").trim()];
  if (!safeTool) {
    throw new Error(`Disallowed worker tool: ${String(tool || "")}`);
  }
  const safeArgs = Array.isArray(args) ? args.map((a) => String(a)) : [];
  const cmd = useDockerCli ? "docker" : safeTool;
  const cmdArgs = useDockerCli
    ? [
        "run",
        "--rm",
        "--network=none",
        `--memory=${Number(process.env.MAX_MEMORY_MB || 512)}m`,
        `--cpus=${Number(process.env.MAX_CPUS || 2)}`,
        "-v",
        `${jobDir}:/workspace`,
        "-w",
        "/workspace",
        process.env.SPACE_DOCKER_WORKER_IMAGE || "space-worker:latest",
        safeTool,
        ...safeArgs,
      ]
    : safeArgs;

  const clampedSubprocessTimeoutMs = Math.max(500, Math.min(Math.trunc(Number(timeoutMs) || 10000), 120000));

  return new Promise((resolve) => {
    const child = spawn(cmd, cmdArgs, {
      cwd: jobDir,
      env: sanitizeWorkerEnv(jobDir),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const state = {
      type: "subprocess",
      child,
      cancelled: false,
      timedOut: false,
      projectId: projectId || null,
      createdBy: createdBy || null,
    };
    activeJobs.set(jobId, state);

    let stdout = "";
    let stderr = "";
    const MAX_OUT = 256 * 1024;

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      if (stdout.length < MAX_OUT) {
        stdout += text.slice(0, MAX_OUT - stdout.length);
      }
      emitJobEvent(jobId, { type: "stdout", data: text });
    });

    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      if (stderr.length < MAX_OUT) {
        stderr += text.slice(0, MAX_OUT - stderr.length);
      }
      emitJobEvent(jobId, { type: "stderr", data: text });
    });

    const timer = setTimeout(() => {
      state.timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, clampedSubprocessTimeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      activeJobs.delete(jobId);
      const isMissing = err && err.code === "ENOENT";
      resolve({
        executed: false,
        status: isMissing ? "requires_tool" : "failed",
        exitCode: isMissing ? null : 127,
        stdout,
        stderr: stderr || err.message,
        durationMs: Date.now() - started,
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
        executed: true,
        status,
        exitCode: typeof code === "number" ? code : 1,
        stdout,
        stderr: state.timedOut ? `${stderr}\n[worker] Timed out after ${timeoutMs}ms`.trim() : stderr,
        durationMs: Date.now() - started,
      });
    });
  });
}

export async function runIsolatedJob(options = {}, store = defaultStore) {
  const jobId = options.jobId || crypto.randomUUID();
  const projectId = options.projectId || options.project_id || null;
  const createdBy = options.createdBy || options.created_by || null;
  const kind = String(options.kind || "compile");
  const language = options.language ? String(options.language).toLowerCase() : null;
  const maxTimeout = Math.max(1000, Math.min(Number(process.env.MAX_JOB_TIMEOUT_MS || 30000), 60000));
  const timeoutMs = Math.max(500, Math.min(Number(options.timeoutMs) || maxTimeout, maxTimeout));

  const caps = await getWorkerCapabilities();
  const isolationMode = caps.isolationMode;

  const { tool, args, entryFile, requiresToolReason } = resolveToolAndArgs({
    language,
    tool: options.tool,
    entryFile: options.entryFile,
    args: options.args,
    isolationMode,
    tools: caps.tools,
  });

  const commandStr = tool ? `${tool} ${args.join(" ")}`.trim() : null;

  if (await isJobCancelled(jobId, store)) {
    const cancelledRecord = await store.saveJob({
      id: jobId,
      project_id: projectId,
      created_by: createdBy,
      kind,
      language,
      status: "cancelled",
      isolation_mode: isolationMode,
      command: commandStr,
      stdout: "",
      stderr: "",
      artifacts: [],
      finished_at: new Date().toISOString(),
    });
    emitJobEvent(jobId, { type: "done", data: cancelledRecord });
    cancelledJobs.delete(jobId);
    timedOutJobs.delete(jobId);
    return { ...cancelledRecord, executed: false };
  }

  let record = await store.saveJob({
    id: jobId,
    project_id: projectId,
    created_by: createdBy,
    kind,
    language,
    status: "running",
    isolation_mode: isolationMode,
    command: commandStr,
    stdout: "",
    stderr: "",
    artifacts: [],
  });
  emitJobEvent(jobId, { type: "status", data: { status: "running", isolationMode, command: commandStr } });

  if (!tool || requiresToolReason) {
    record = await store.saveJob({
      ...record,
      status: "requires_tool",
      exit_code: null,
      stderr: requiresToolReason || "No native compiler/EDA binary available for this language.",
      duration_ms: 0,
      finished_at: new Date().toISOString(),
    });
    emitJobEvent(jobId, { type: "done", data: record });
    cancelledJobs.delete(jobId);
    timedOutJobs.delete(jobId);
    return { ...record, executed: false };
  }

  // In local subprocess mode, if the binary itself is not installed on host, return requires_tool honestly
  if (isolationMode === "isolated-subprocess" && !caps.tools[tool]) {
    record = await store.saveJob({
      ...record,
      status: "requires_tool",
      exit_code: null,
      stderr: `Tool "${tool}" is not installed on this host (${isolationMode}).`,
      duration_ms: 0,
      finished_at: new Date().toISOString(),
    });
    emitJobEvent(jobId, { type: "done", data: record });
    cancelledJobs.delete(jobId);
    timedOutJobs.delete(jobId);
    return { ...record, executed: false };
  }

  // Stage files in isolated temp dir
  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), "space-job-"));
  try {
    const stagedFiles = [];
    if (Array.isArray(options.files) && options.files.length > 0) {
      for (const f of options.files.slice(0, 64)) {
        const resolved = resolveSandboxPath(jobDir, String(f.path || ""));
        const rel = path.relative(jobDir, resolved).replace(/\\/g, "/");
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        fs.writeFileSync(resolved, String(f.content ?? ""), "utf8");
        stagedFiles.push({ path: rel, content: String(f.content ?? "") });
      }
    } else if (options.content !== undefined) {
      const resolved = resolveSandboxPath(jobDir, entryFile);
      const rel = path.relative(jobDir, resolved).replace(/\\/g, "/");
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, String(options.content ?? ""), "utf8");
      stagedFiles.push({ path: rel, content: String(options.content ?? "") });
    } else if (projectId) {
      const projectFiles = await store.listProjectFiles(projectId);
      for (const pf of projectFiles.slice(0, 64)) {
        const resolved = resolveSandboxPath(jobDir, pf.path);
        const rel = path.relative(jobDir, resolved).replace(/\\/g, "/");
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        fs.writeFileSync(resolved, String(pf.content ?? ""), "utf8");
        stagedFiles.push({ path: rel, content: String(pf.content ?? "") });
      }
    }

    if (await isJobCancelled(jobId, store)) {
      record = await store.saveJob({
        ...record,
        status: "cancelled",
        finished_at: new Date().toISOString(),
      });
      emitJobEvent(jobId, { type: "done", data: record });
      return { ...record, executed: false };
    }

    let execResult;
    if (isolationMode === "remote-docker-worker") {
      execResult = await executeViaRemoteWorker(
        process.env.WORKER_URL.trim(),
        {
          tool,
          args,
          entryFile,
          content: options.content,
          files: stagedFiles,
        },
        jobId,
        timeoutMs,
        { projectId, createdBy }
      );
      if (execResult.stdout) emitJobEvent(jobId, { type: "stdout", data: execResult.stdout });
      if (execResult.stderr) emitJobEvent(jobId, { type: "stderr", data: execResult.stderr });
    } else {
      execResult = await executeInSubprocess({
        jobId,
        tool,
        args,
        jobDir,
        timeoutMs,
        useDockerCli: isolationMode === "docker-cli-sandbox",
        projectId,
        createdBy,
      });
    }

    if (await isJobCancelled(jobId, store)) {
      record = await store.saveJob({
        ...record,
        status: "cancelled",
        exit_code: execResult?.exitCode ?? null,
        stdout: execResult?.stdout || "",
        stderr: execResult?.stderr || "",
        duration_ms: execResult?.durationMs ?? null,
        finished_at: new Date().toISOString(),
      });
      emitJobEvent(jobId, { type: "done", data: record });
      return { ...record, executed: false };
    }

    record = await store.saveJob({
      ...record,
      status: execResult.status || (execResult.exitCode === 0 ? "succeeded" : "failed"),
      exit_code: execResult.exitCode ?? null,
      stdout: execResult.stdout || "",
      stderr: execResult.stderr || "",
      duration_ms: execResult.durationMs ?? null,
      finished_at: new Date().toISOString(),
    });
    emitJobEvent(jobId, { type: "done", data: record });
    return { ...record, executed: execResult.executed !== false };
  } catch (err) {
    const cancelled =
      (await isJobCancelled(jobId, store)) ||
      (err?.name === "AbortError" && !timedOutJobs.has(jobId));
    if (cancelled) {
      record = await store.saveJob({
        ...record,
        status: "cancelled",
        finished_at: record?.finished_at || new Date().toISOString(),
      });
      emitJobEvent(jobId, { type: "done", data: record });
      return { ...record, executed: false };
    }
    record = await store.saveJob({
      ...record,
      status: "failed",
      exit_code: 1,
      stderr: err instanceof Error ? err.message : String(err),
      finished_at: new Date().toISOString(),
    });
    emitJobEvent(jobId, { type: "done", data: record });
    return { ...record, executed: false };
  } finally {
    cancelledJobs.delete(jobId);
    timedOutJobs.delete(jobId);
    try {
      fs.rmSync(jobDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}

export async function handleWorkerRoutes(req, res, pathnameOrCtx, urlArg, authCtxArg, storeArg) {
  const { pathname, url, authCtx: providedAuth, store } = parseRouteArgs(
    req,
    pathnameOrCtx,
    urlArg,
    authCtxArg,
    storeArg
  );

  if (!pathname.startsWith("/api/workers")) {
    return false;
  }

  const authCtx = providedAuth || (await authenticateRequest(req));
  if (!authCtx.authenticated || !authCtx.user) {
    sendJsonCors(res, 401, { error: authCtx.error || "Authentication required" }, req);
    return true;
  }

  const method = (req.method || "GET").toUpperCase();
  const rawHeaderOrgId = String(req.headers?.["x-space-org"] || "").trim();

  // GET /api/workers/capabilities
  if (method === "GET" && pathname === "/api/workers/capabilities") {
    try {
      const effectiveOrgId = await resolveEffectiveOrgId(authCtx, rawHeaderOrgId, store);
      if (effectiveOrgId || rawHeaderOrgId) {
        const rbac = await requireOrgRole(
          authCtx,
          effectiveOrgId || rawHeaderOrgId,
          ["owner", "admin", "engineer", "viewer"],
          store
        );
        if (!rbac.ok) {
          sendJsonCors(res, rbac.status, { error: rbac.error }, req);
          return true;
        }
      }
      const capabilities = await getWorkerCapabilities();
      sendJsonCors(res, 200, capabilities, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // POST /api/workers/jobs
  if (method === "POST" && pathname === "/api/workers/jobs") {
    let body = {};
    try {
      body = await getJsonBody(req);
    } catch (err) {
      const status = err?.statusCode === 413 ? 413 : 400;
      sendJsonCors(
        res,
        status,
        { error: status === 413 ? "Payload too large" : `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` },
        req
      );
      return true;
    }

    const rawProjectId = body.projectId || body.project_id || null;
    let resolvedProjectId = null;

    if (rawProjectId) {
      let project;
      try {
        project = await resolveProjectByIdOrSlug(store, String(rawProjectId));
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
        return true;
      }
      if (!project) {
        sendJsonCors(res, 404, { error: `Project not found: ${rawProjectId}` }, req);
        return true;
      }
      const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer"], store);
      if (!access.ok) {
        sendJsonCors(res, access.status, { error: access.error }, req);
        return true;
      }
      resolvedProjectId = project.id;
    } else {
      let effectiveOrgId;
      try {
        effectiveOrgId = await resolveEffectiveOrgId(authCtx, rawHeaderOrgId, store);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
        return true;
      }
      const rbac = await requireOrgRole(authCtx, effectiveOrgId, ["owner", "admin", "engineer"], store);
      if (!rbac.ok) {
        sendJsonCors(res, rbac.status, { error: rbac.error }, req);
        return true;
      }
    }

    // Validate entryFile, files paths, and worker args before queuing
    let caps;
    try {
      const dummyRoot = os.tmpdir();
      if (body.entryFile) resolveSandboxPath(dummyRoot, String(body.entryFile));
      if (Array.isArray(body.files)) {
        for (const f of body.files) {
          resolveSandboxPath(dummyRoot, String(f?.path || ""));
        }
      }
      caps = await getWorkerCapabilities();
      if (body.tool || body.args) {
        resolveToolAndArgs({
          language: body.language ? String(body.language).toLowerCase() : null,
          tool: body.tool,
          entryFile: body.entryFile,
          args: body.args,
          isolationMode: caps.isolationMode,
          tools: caps.tools,
        });
      }
    } catch (err) {
      sendJsonCors(res, 400, { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    const jobId = crypto.randomUUID();

    if (body.async === true) {
      try {
        const queued = await store.saveJob({
          id: jobId,
          project_id: resolvedProjectId,
          created_by: authCtx.user.id,
          kind: body.kind || "compile",
          language: body.language || null,
          status: "queued",
          isolation_mode: caps.isolationMode,
        });
        emitJobEvent(jobId, { type: "status", data: { status: "queued" } });
        runIsolatedJob(
          {
            jobId,
            projectId: resolvedProjectId,
            createdBy: authCtx.user.id,
            kind: body.kind || "compile",
            language: body.language,
            tool: body.tool,
            entryFile: body.entryFile,
            content: body.content,
            files: body.files,
            args: body.args,
            timeoutMs: body.timeoutMs,
          },
          store
        ).catch(() => {});
        sendJsonCors(res, 202, { job: queued }, req);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }

    try {
      const job = await runIsolatedJob(
        {
          jobId,
          projectId: resolvedProjectId,
          createdBy: authCtx.user.id,
          kind: body.kind || "compile",
          language: body.language,
          tool: body.tool,
          entryFile: body.entryFile,
          content: body.content,
          files: body.files,
          args: body.args,
          timeoutMs: body.timeoutMs,
        },
        store
      );
      sendJsonCors(res, 200, { job }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // GET /api/workers/jobs
  if (method === "GET" && pathname === "/api/workers/jobs") {
    const rawProjectId = url.searchParams.get("projectId") || undefined;
    try {
      if (rawProjectId) {
        const project = await resolveProjectByIdOrSlug(store, rawProjectId);
        if (!project) {
          sendJsonCors(res, 404, { error: `Project not found: ${rawProjectId}` }, req);
          return true;
        }
        const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer", "viewer"], store);
        if (!access.ok) {
          sendJsonCors(res, access.status, { error: access.error }, req);
          return true;
        }
        const jobs = await store.listJobs(project.id);
        sendJsonCors(res, 200, { jobs }, req);
        return true;
      }

      const effectiveOrgId = await resolveEffectiveOrgId(authCtx, rawHeaderOrgId, store);
      if (effectiveOrgId || rawHeaderOrgId) {
        const rbac = await requireOrgRole(
          authCtx,
          effectiveOrgId || rawHeaderOrgId,
          ["owner", "admin", "engineer", "viewer"],
          store
        );
        if (!rbac.ok) {
          sendJsonCors(res, rbac.status, { error: rbac.error }, req);
          return true;
        }
      }

      const allJobs = await store.listJobs();
      if (authCtx.authMode === "local-dev" || authCtx.authMode === "access-token") {
        sendJsonCors(res, 200, { jobs: allJobs }, req);
        return true;
      }

      const projectCache = new Map();
      const visibleJobs = [];
      for (const job of allJobs) {
        const access = await canAccessJob(
          authCtx,
          job,
          ["owner", "admin", "engineer", "viewer"],
          store,
          projectCache
        );
        if (access.ok) visibleJobs.push(job);
      }
      sendJsonCors(res, 200, { jobs: visibleJobs }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // GET /api/workers/jobs/:id/stream (SSE)
  const streamMatch = pathname.match(/^\/api\/workers\/jobs\/([^/]+)\/stream$/);
  if (method === "GET" && streamMatch) {
    const jobId = decodeURIComponent(streamMatch[1]);
    let existing = null;
    try {
      existing = await store.getJob(jobId);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    const active = activeJobs.get(jobId);
    if (!existing && !active) {
      sendJsonCors(res, 404, { error: `Job not found: ${jobId}` }, req);
      return true;
    }

    const jobForAuth = existing || {
      id: jobId,
      project_id: active?.projectId || null,
      created_by: active?.createdBy || null,
    };
    const access = await canAccessJob(authCtx, jobForAuth, ["owner", "admin", "engineer", "viewer"], store);
    if (!access.ok) {
      sendJsonCors(res, access.status, { error: access.error }, req);
      return true;
    }

    const cors = applyCorsHeaders(req, res);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      ...cors,
    });

    const sendSse = (payload) => {
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        // ignore closed socket
      }
    };

    if (existing) {
      sendSse({
        type: "status",
        jobId,
        data: existing,
        timestamp: new Date().toISOString(),
      });
      if (["succeeded", "failed", "cancelled", "requires_tool"].includes(existing.status)) {
        if (existing.stdout) {
          sendSse({ type: "stdout", jobId, data: existing.stdout, timestamp: new Date().toISOString() });
        }
        if (existing.stderr) {
          sendSse({ type: "stderr", jobId, data: existing.stderr, timestamp: new Date().toISOString() });
        }
        sendSse({ type: "done", jobId, data: existing, timestamp: new Date().toISOString() });
        res.end();
        return true;
      }
    }

    const unsubscribe = subscribeJobEvents(jobId, (event) => {
      sendSse(event);
      if (event.type === "done") {
        unsubscribe();
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    });

    req.on("close", () => {
      unsubscribe();
    });
    return true;
  }

  // POST /api/workers/jobs/:id/cancel
  const cancelMatch = pathname.match(/^\/api\/workers\/jobs\/([^/]+)\/cancel$/);
  if (method === "POST" && cancelMatch) {
    const jobId = decodeURIComponent(cancelMatch[1]);
    let existing = null;
    try {
      existing = await store.getJob(jobId);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    const active = activeJobs.get(jobId);
    if (!existing && !active) {
      sendJsonCors(res, 404, { error: `Job not found: ${jobId}` }, req);
      return true;
    }

    const jobForAuth = existing || {
      id: jobId,
      project_id: active?.projectId || null,
      created_by: active?.createdBy || null,
    };
    const access = await canAccessJob(authCtx, jobForAuth, ["owner", "admin", "engineer"], store);
    if (!access.ok) {
      sendJsonCors(res, access.status, { error: access.error }, req);
      return true;
    }

    markJobCancelled(jobId);

    if (active) {
      active.cancelled = true;
      if (active.type === "subprocess" && active.child) {
        try {
          active.child.kill("SIGTERM");
        } catch {
          // ignore
        }
      } else if (active.type === "remote") {
        try {
          active.controller?.abort();
          const secret = process.env.WORKER_SHARED_SECRET?.trim() || "";
          await fetch(`${active.workerUrl}/cancel/${encodeURIComponent(jobId)}`, {
            method: "POST",
            headers: secret ? { "X-Worker-Secret": secret } : {},
          });
        } catch {
          // ignore
        }
      }
    }

    try {
      const updated = await store.saveJob({
        ...(existing || { id: jobId }),
        status: "cancelled",
        finished_at: new Date().toISOString(),
      });
      emitJobEvent(jobId, { type: "done", data: updated });
      sendJsonCors(res, 200, { cancelled: true, job: updated }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // GET /api/workers/jobs/:id
  const getMatch = pathname.match(/^\/api\/workers\/jobs\/([^/]+)$/);
  if (method === "GET" && getMatch) {
    const jobId = decodeURIComponent(getMatch[1]);
    let job = null;
    try {
      job = await store.getJob(jobId);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }
    if (!job) {
      sendJsonCors(res, 404, { error: `Job not found: ${jobId}` }, req);
      return true;
    }
    const access = await canAccessJob(authCtx, job, ["owner", "admin", "engineer", "viewer"], store);
    if (!access.ok) {
      sendJsonCors(res, access.status, { error: access.error }, req);
      return true;
    }
    sendJsonCors(res, 200, { job }, req);
    return true;
  }

  return false;
}

export const handleWorkersRoute = handleWorkerRoutes;
