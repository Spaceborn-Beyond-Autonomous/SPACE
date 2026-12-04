import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { runHostCompile } from "../core.js";
import {
  authenticateRequest,
  authorizeProjectAccess,
  getJsonBody,
  requireOrgRole,
  resolveAndValidateExternalUrl,
  resolveSandboxPath,
  sendJsonCors,
  validateStdioMcpCommand,
} from "../lib/security.js";
import { DEFAULT_ORG_ID, DEFAULT_PROJECT_ID, store } from "../lib/supabaseAdmin.js";

const MCP_PROTOCOL_VERSION = "2024-11-05";

export const BUILTIN_MCP_TOOLS = [
  {
    name: "space.analyze_code",
    description:
      "Run deterministic static safety and standards analysis (MISRA-C, C++ Core Guidelines, Rust soundness, RTL lint, Full-Stack security).",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Source code to analyze" },
        language: {
          type: "string",
          enum: ["c", "cpp", "rust", "rtl", "fullstack"],
          description: "Target language track",
        },
      },
      required: ["code", "language"],
    },
  },
  {
    name: "space.rtl_static_review",
    description:
      "Run pre-synthesis Verilog/SystemVerilog static review (module structure, sequential non-blocking discipline, latch audit).",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Verilog/SystemVerilog RTL source" },
      },
      required: ["code"],
    },
  },
  {
    name: "space.compact_context",
    description:
      "Non-destructively compact code context while preserving string literals, preprocessor directives, and // SAFETY: comments.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string" },
        text: { type: "string" },
        prompt: { type: "string" },
        language: { type: "string", default: "c" },
        maxTokens: { type: "number" },
      },
      required: ["code"],
    },
  },
  {
    name: "space.read_project_file",
    description: "Safely read a file inside a sandboxed SPACE project workspace.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", default: "default-workspace" },
        path: { type: "string" },
      },
      required: ["path"],
    },
  },
  {
    name: "space.run_worker_compile",
    description:
      "Run host syntax/compile verification for C, C++, Rust, or RTL when host toolchain binaries are installed.",
    inputSchema: {
      type: "object",
      properties: {
        language: { type: "string", enum: ["c", "cpp", "rust", "rtl"] },
        code: { type: "string" },
        content: { type: "string" },
        filename: { type: "string" },
        entryFile: { type: "string" },
      },
      required: ["language", "code"],
    },
  },
];

function analyzeCodeStatic(code, language = "c") {
  const source = String(code || "");
  const lines = source.split(/\r?\n/);
  const diagnostics = [];
  const lang = String(language || "c").toLowerCase();

  lines.forEach((rawLine, idx) => {
    const lineNum = idx + 1;
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*")) return;

    if (lang === "c") {
      if (/\bstrcpy\s*\(/.test(rawLine)) {
        diagnostics.push({
          line: lineNum,
          severity: "error",
          ruleId: "CERT-STR31-C",
          message: "Unbounded strcpy() risks buffer overflow.",
        });
      }
      if (/\bsprintf\s*\(/.test(rawLine)) {
        diagnostics.push({
          line: lineNum,
          severity: "error",
          ruleId: "CERT-STR31-C",
          message: "Unbounded sprintf() cannot guarantee destination bounds.",
        });
      }
      if (/\bgets\s*\(/.test(rawLine)) {
        diagnostics.push({
          line: lineNum,
          severity: "error",
          ruleId: "C11-REMOVED-GETS",
          message: "gets() is unsafe and removed in ISO C11.",
        });
      }
    } else if (lang === "cpp") {
      if (/\bnew\s+[A-Za-z_][\w:<>]*(\[|\()/.test(rawLine) && !/make_unique|make_shared/.test(rawLine)) {
        diagnostics.push({
          line: lineNum,
          severity: "error",
          ruleId: "CPP-R.11",
          message: "Avoid naked new; prefer std::make_unique<T>(...).",
        });
      }
      if (/\bNULL\b/.test(rawLine)) {
        diagnostics.push({
          line: lineNum,
          severity: "warning",
          ruleId: "CPP-ES.47",
          message: "Prefer nullptr over NULL.",
        });
      }
    } else if (lang === "rust") {
      if (/\bunsafe\s*\{/.test(rawLine)) {
        const prev = idx > 0 ? lines[idx - 1] : "";
        if (!/\/\/\s*SAFETY:/i.test(prev) && !/\/\/\s*SAFETY:/i.test(rawLine)) {
          diagnostics.push({
            line: lineNum,
            severity: "error",
            ruleId: "clippy::undocumented_unsafe_blocks",
            message: "unsafe block lacks '// SAFETY:' invariant comment.",
          });
        }
      }
      if (/\.unwrap\(\)/.test(rawLine)) {
        diagnostics.push({
          line: lineNum,
          severity: "warning",
          ruleId: "clippy::unwrap_used",
          message: ".unwrap() panics on Err/None.",
        });
      }
    } else if (lang === "rtl") {
      const insideSeq = lines
        .slice(Math.max(0, idx - 5), idx + 1)
        .some((l) => /\balways_ff\b|\balways\s*@\s*\(\s*posedge/.test(l));
      if (
        insideSeq &&
        /\b[A-Za-z_]\w*\s*(?<![!<>=])=(?!=)\s*[^;]+;/.test(rawLine) &&
        !/\b(for|int|localparam|parameter)\b/.test(rawLine)
      ) {
        diagnostics.push({
          line: lineNum,
          severity: "error",
          ruleId: "RTL-SEQ-BLOCKING",
          message: "Blocking '=' inside sequential block; use '<='.",
        });
      }
    } else if (lang === "fullstack") {
      if (/dangerouslySetInnerHTML/.test(rawLine)) {
        diagnostics.push({
          line: lineNum,
          severity: "warning",
          ruleId: "SEC-XSS-SINK",
          message: "dangerouslySetInnerHTML requires sanitized input.",
        });
      }
    }
  });

  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.filter((d) => d.severity === "warning").length;
  return {
    language: lang,
    diagnostics,
    errorCount,
    warningCount,
    safetyScore: Math.max(12, Math.min(100, 100 - errorCount * 16 - warningCount * 7)),
    engineSource: "built-in-static",
  };
}

function runRtlStaticReviewStatic(verilogCode) {
  const code = String(verilogCode || "");
  const modMatch = code.match(/\bmodule\s+([A-Za-z_]\w*)/);
  const endModMatch = /\bendmodule\b/.test(code);
  const moduleName = modMatch ? modMatch[1] : "unnamed_rtl_unit";
  const hasClock = /\bclk\b|\bclock\b/i.test(code);
  const hasReset = /\brst(_n)?\b|\breset(_n)?\b|areset/i.test(code);
  const hasAlwaysFf = /\balways_ff\b|\balways\s*@\s*\(\s*posedge/.test(code);
  const hasBlockingInSeq =
    hasAlwaysFf &&
    code
      .split(/\r?\n/)
      .some(
        (line) =>
          !line.trim().startsWith("//") &&
          /\b[A-Za-z_]\w*\s*(?<![!<>=])=(?!=)\s*[^;]+;/.test(line) &&
          !/\b(parameter|localparam|for|int)\b/.test(line)
      );
  const hasLatchRisk =
    /\balways_comb\b/.test(code) && /\bif\b/.test(code) && !/\belse\b/.test(code);
  const syntaxValid = Boolean(modMatch && endModMatch);

  const stages = [
    {
      stage: "1. Module Structure",
      tool: "Static SV/Verilog Check",
      status: syntaxValid ? "STATIC_PASS" : "STATIC_FAIL",
      detail: syntaxValid
        ? `Found module '${moduleName}' with matching endmodule.`
        : "Missing top-level 'module <name>' or 'endmodule'.",
    },
    {
      stage: "2. Sequential Hygiene",
      tool: "Static Lint",
      status: hasBlockingInSeq ? "STATIC_WARN" : "STATIC_PASS",
      detail: hasBlockingInSeq
        ? "Blocking '=' found in sequential block; replace with '<='."
        : "No blocking '=' assignment pattern detected in always_ff.",
    },
    {
      stage: "3. Reset & Latch Audit",
      tool: "Static Lint",
      status: hasLatchRisk
        ? "STATIC_WARN"
        : hasReset || !hasAlwaysFf
        ? "STATIC_PASS"
        : "STATIC_WARN",
      detail: hasLatchRisk
        ? "Incomplete if/else in always_comb may infer an unintended latch."
        : hasReset || !hasAlwaysFf
        ? hasClock
          ? "Clock and reset identifiers present in module."
          : "Combinational structure reviewed."
        : "Sequential block detected without explicit rst/reset signal.",
    },
    {
      stage: "4. Simulation & Synthesis",
      tool: "Verilator / Icarus / Yosys",
      status: "REQUIRES_EDA_TOOL",
      detail: "Invoke /api/eda/simulate or /api/eda/synthesize to run host EDA binaries.",
    },
    {
      stage: "5. P&R / DRC / GDSII",
      tool: "OpenLane / KLayout",
      status: "REQUIRES_EDA_TOOL",
      detail: "Requires external foundry PDK & OpenLane/KLayout signoff.",
    },
  ];

  return {
    moduleName,
    stages,
    staticLintClean: stages.slice(0, 3).every((s) => s.status === "STATIC_PASS"),
    verificationScope: "static-pattern-review-only",
  };
}

function compactContextStatic(code, prompt = "", language = "c") {
  const src = String(code || "");
  const q = String(prompt || "");
  const rawEstTokens = src || q ? Math.max(1, Math.ceil(`${q}\n\n${src}`.length / 4)) : 0;
  const keptLines = [];
  let inBlockComment = false;
  let strippedLines = 0;

  for (const rawLine of src.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      strippedLines += 1;
      continue;
    }
    if (inBlockComment) {
      if (trimmed.includes("*/")) inBlockComment = false;
      strippedLines += 1;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) inBlockComment = true;
      strippedLines += 1;
      continue;
    }
    const isSafetyOrDoc =
      /\/\/\s*SAFETY:/i.test(trimmed) ||
      trimmed.startsWith("//!") ||
      trimmed.startsWith("///");
    if (trimmed.startsWith("//") && !isSafetyOrDoc) {
      strippedLines += 1;
      continue;
    }
    keptLines.push(rawLine.trimEnd());
  }

  const header =
    strippedLines > 0
      ? `[lang=${language} trimmed=${strippedLines}lines]`
      : `[lang=${language}]`;
  const compactedPayload = `${header}\nQ:${q.trim()}\n${keptLines.join("\n")}`;
  const compactedEstTokens = Math.min(
    rawEstTokens || 1,
    Math.max(1, Math.ceil(compactedPayload.length / 4))
  );
  const savedPercent =
    rawEstTokens > 0
      ? Math.max(0, Math.round(((rawEstTokens - compactedEstTokens) / rawEstTokens) * 100))
      : 0;

  return {
    rawEstTokens,
    compactedEstTokens,
    savedPercent,
    compactedPayload,
    isApproximate: true,
  };
}

function isValidProjectIdentifier(pid) {
  return (
    Boolean(pid) &&
    pid !== "." &&
    pid !== ".." &&
    !pid.includes("..") &&
    !pid.includes("/") &&
    !pid.includes("\\") &&
    !pid.includes("\0") &&
    !/^[A-Za-z]:/.test(pid) &&
    /^[A-Za-z0-9._-]+$/.test(pid)
  );
}

async function resolveAuthorizedProjectId(rawProjectId, authCtx, orgId) {
  const pid = String(rawProjectId || "default-workspace").trim() || "default-workspace";
  if (!isValidProjectIdentifier(pid)) {
    throw Object.assign(new Error(`Invalid projectId: ${pid}`), { statusCode: 400 });
  }

  let project = await store.getProject(pid);
  if (!project && pid === "default-workspace") {
    project = await store.getProject(DEFAULT_PROJECT_ID);
    if (!project) {
      const all = await store.listProjects();
      project = all.find((p) => p.slug === "default-workspace") || null;
    }
  }

  if (project) {
    const access = await authorizeProjectAccess(
      authCtx,
      project,
      ["viewer", "engineer", "admin", "owner"],
      store
    );
    if (!access.ok) {
      throw Object.assign(new Error(access.error || "Forbidden"), { statusCode: access.status });
    }
    return { pid: project.id, requestedPid: pid, project };
  }

  const orgCheck = await requireOrgRole(
    authCtx,
    orgId || DEFAULT_ORG_ID,
    ["viewer", "engineer", "admin", "owner"],
    store
  );
  if (!orgCheck.ok) {
    throw Object.assign(new Error(orgCheck.error || "Forbidden"), { statusCode: orgCheck.status });
  }

  if (pid !== "default-workspace") {
    throw Object.assign(new Error(`Project not found: ${pid}`), { statusCode: 404 });
  }

  return { pid, requestedPid: pid, project: null };
}

async function readProjectFileSafe(projectId, relPath, authCtx, orgId) {
  const { pid, project } = await resolveAuthorizedProjectId(projectId, authCtx, orgId);
  const cleanRel = String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");

  if (project) {
    const wsDir = store.getProjectWorkspaceDir(pid);
    const target = resolveSandboxPath(wsDir, cleanRel);
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      return {
        projectId: pid,
        path: cleanRel,
        content: fs.readFileSync(target, "utf8"),
        source: "filesystem",
      };
    }
  }

  const files = await store.listProjectFiles(pid);
  const found = files.find((f) => f.path === cleanRel);
  if (!found) {
    throw new Error(`Project file not found: ${cleanRel}`);
  }
  return {
    projectId: pid,
    path: found.path,
    content: found.content ?? "",
    language: found.language,
    source: "store",
  };
}

function rpcOk(id, result) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcErr(id, code, message, data) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: data !== undefined ? { code, message, data } : { code, message },
  };
}

async function handleBuiltinRpc(rpcReq, authCtx, orgId) {
  if (!rpcReq || typeof rpcReq !== "object" || rpcReq.jsonrpc !== "2.0" || !rpcReq.method) {
    return rpcErr(rpcReq?.id ?? null, -32600, "Invalid JSON-RPC 2.0 Request");
  }

  const { id, method, params = {} } = rpcReq;
  const isNotification = id === undefined || id === null;

  if (method === "initialize") {
    if (isNotification) return null;
    return rpcOk(id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: {
        name: "space-ansa-mcp",
        version: "1.0.0",
      },
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      },
    });
  }

  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return isNotification ? null : rpcOk(id, {});
  }

  if (method === "ping") {
    return isNotification ? null : rpcOk(id, {});
  }

  if (method === "tools/list") {
    return isNotification ? null : rpcOk(id, { tools: BUILTIN_MCP_TOOLS });
  }

  if (method === "tools/call") {
    const toolName = String(params?.name || "");
    const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};

    try {
      if (toolName === "space.analyze_code") {
        if (typeof args.code !== "string") {
          return rpcErr(id, -32602, "Invalid params: 'code' string is required");
        }
        const out = analyzeCodeStatic(args.code, args.language || "c");
        return rpcOk(id, {
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
          structuredContent: out,
          isError: false,
        });
      }

      if (toolName === "space.rtl_static_review") {
        if (typeof args.code !== "string") {
          return rpcErr(id, -32602, "Invalid params: 'code' string is required");
        }
        const out = runRtlStaticReviewStatic(args.code);
        return rpcOk(id, {
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
          structuredContent: out,
          isError: false,
        });
      }

      if (toolName === "space.compact_context") {
        const codeArg = args.code ?? args.text ?? args.prompt;
        if (typeof codeArg !== "string") {
          return rpcErr(id, -32602, "Invalid params: 'code' string is required");
        }
        const promptArg =
          args.code !== undefined || args.text !== undefined ? String(args.prompt || "") : "";
        const out = compactContextStatic(codeArg, promptArg, args.language || "c");
        return rpcOk(id, {
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
          structuredContent: out,
          isError: false,
        });
      }

      if (toolName === "space.read_project_file") {
        const out = await readProjectFileSafe(
          args.projectId || "default-workspace",
          args.path,
          authCtx,
          orgId
        );
        return rpcOk(id, {
          content: [{ type: "text", text: out.content }],
          structuredContent: out,
          isError: false,
        });
      }

      if (toolName === "space.run_worker_compile") {
        const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin", "engineer"], store);
        if (!rbac.ok) {
          return rpcErr(id, -32001, rbac.error);
        }
        const codeArg = args.code ?? args.content;
        const filenameArg = args.filename ?? args.entryFile;
        if (typeof codeArg !== "string" || typeof args.language !== "string") {
          return rpcErr(id, -32602, "Invalid params: 'language' and 'code' are required");
        }
        const out = await runHostCompile(args.language, codeArg, filenameArg);
        return rpcOk(id, {
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
          structuredContent: out,
          isError: false,
        });
      }

      return rpcErr(id, -32601, `Unknown MCP tool: ${toolName}`);
    } catch (err) {
      if (err && (err.statusCode === 401 || err.statusCode === 403)) {
        return rpcErr(id, -32001, err instanceof Error ? err.message : String(err));
      }
      return rpcOk(id, {
        content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        isError: true,
      });
    }
  }

  if (method === "resources/list") {
    const projects = await store.listProjects(authCtx?.user?.id);
    const resources = [
      {
        uri: "space://projects",
        name: "SPACE Projects Index",
        mimeType: "application/json",
      },
    ];
    for (const p of projects.slice(0, 10)) {
      const files = await store.listProjectFiles(p.id);
      for (const f of files.slice(0, 20)) {
        resources.push({
          uri: `space://project/${p.id}/${f.path}`,
          name: `${p.name}/${f.path}`,
          mimeType: "text/plain",
        });
      }
    }
    return rpcOk(id, { resources });
  }

  if (method === "resources/read") {
    const uri = String(params?.uri || "");
    if (uri === "space://projects") {
      const projects = await store.listProjects(authCtx?.user?.id);
      return rpcOk(id, {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(projects, null, 2),
          },
        ],
      });
    }

    const m = uri.match(/^space:\/\/project\/([^/]+)\/(.+)$/);
    if (!m) {
      return rpcErr(id, -32602, `Invalid or unsupported resource URI: ${uri}`);
    }
    try {
      const fileData = await readProjectFileSafe(m[1], m[2], authCtx, orgId);
      return rpcOk(id, {
        contents: [
          {
            uri,
            mimeType: "text/plain",
            text: fileData.content,
          },
        ],
      });
    } catch (err) {
      if (err && (err.statusCode === 401 || err.statusCode === 403)) {
        return rpcErr(id, -32001, err instanceof Error ? err.message : String(err));
      }
      return rpcErr(id, -32602, err instanceof Error ? err.message : String(err));
    }
  }

  return rpcErr(id, -32601, `Method not found: ${method}`);
}

async function callRemoteHttpSseMcp(endpoint, rpcPayload) {
  const validatedUrl = await resolveAndValidateExternalUrl(endpoint);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);

  try {
    const resp = await fetch(validatedUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(rpcPayload),
      redirect: "error",
      signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`Remote MCP server returned HTTP ${resp.status}: ${text.slice(0, 300)}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      // Handle SSE-formatted response body (`data: {...}`)
      const dataLines = text
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .filter(Boolean);
      if (dataLines.length > 0) {
        return JSON.parse(dataLines[dataLines.length - 1]);
      }
      throw new Error("Remote MCP server returned non-JSON response");
    }
  } finally {
    clearTimeout(timer);
  }
}

function parseStdioCommandEndpoint(endpoint) {
  if (endpoint && typeof endpoint === "object") {
    return { command: endpoint.command, args: endpoint.args || [] };
  }
  const raw = String(endpoint || "").trim();
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.command) {
      return { command: parsed.command, args: Array.isArray(parsed.args) ? parsed.args : [] };
    }
  } catch {
    // fallback whitespace split
  }
  const parts = raw.split(/\s+/).filter(Boolean);
  return { command: parts[0] || "", args: parts.slice(1) };
}

function callStdioMcp(serverRecord, rpcPayload, authCtx) {
  const parsed = parseStdioCommandEndpoint(
    serverRecord.capabilities?.stdio || serverRecord.endpoint
  );
  const { command, args } = validateStdioMcpCommand(parsed.command, parsed.args, authCtx);

  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        timeout: 10_000,
        env: {
          PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
          LANG: "C.UTF-8",
        },
      },
      (err, stdout, stderr) => {
        if (err && !stdout) {
          return reject(new Error(stderr || err.message));
        }
        const lines = String(stdout || "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        for (let i = lines.length - 1; i >= 0; i -= 1) {
          try {
            return resolve(JSON.parse(lines[i]));
          } catch {
            // continue searching valid JSON-RPC line
          }
        }
        reject(new Error(`No JSON-RPC response from stdio MCP server: ${stderr || stdout}`));
      }
    );
    if (child.stdin) {
      child.stdin.write(`${JSON.stringify(rpcPayload)}\n`);
      child.stdin.end();
    }
  });
}

export async function handleMcpRoute(req, res, pathname, url, authCtx) {
  const parsedUrl = url instanceof URL ? url : new URL(req.url || pathname || "/", "http://localhost");
  const cleanPath = pathname || parsedUrl.pathname;

  if (!cleanPath.startsWith("/api/mcp")) {
    return false;
  }

  const auth = authCtx || (await authenticateRequest(req));
  if (!auth.authenticated) {
    sendJsonCors(res, 401, { error: auth.error || "Unauthorized" }, req);
    return true;
  }

  const orgId = String(
    req.headers?.["x-space-org"] || parsedUrl.searchParams.get("orgId") || DEFAULT_ORG_ID
  );

  // POST /api/mcp/rpc
  if (req.method === "POST" && cleanPath === "/api/mcp/rpc") {
    const rbac = await requireOrgRole(
      auth,
      orgId,
      ["owner", "admin", "engineer", "viewer"],
      store
    );
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    let body;
    try {
      body = await getJsonBody(req);
    } catch {
      sendJsonCors(res, 400, rpcErr(null, -32700, "Parse error: invalid JSON"), req);
      return true;
    }

    const rpcResponse = await handleBuiltinRpc(body, auth, orgId);
    if (rpcResponse === null) {
      sendJsonCors(res, 204, null, req);
      return true;
    }
    sendJsonCors(res, 200, rpcResponse, req);
    return true;
  }

  // GET /api/mcp/servers
  if (req.method === "GET" && cleanPath === "/api/mcp/servers") {
    const rbac = await requireOrgRole(
      auth,
      orgId,
      ["owner", "admin", "engineer", "viewer"],
      store
    );
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }
    const stored = await store.listMcpServers(orgId);
    const builtinServer = {
      id: "builtin-space-mcp",
      org_id: orgId,
      name: "SPACE Built-in MCP Server",
      transport: "builtin",
      endpoint: "/api/mcp/rpc",
      enabled: true,
      capabilities: { tools: BUILTIN_MCP_TOOLS.map((t) => t.name) },
      created_at: "2026-12-03T00:00:00.000Z",
    };
    sendJsonCors(res, 200, { servers: [builtinServer, ...stored] }, req);
    return true;
  }

  // POST /api/mcp/servers
  if (req.method === "POST" && cleanPath === "/api/mcp/servers") {
    let body;
    try {
      body = await getJsonBody(req);
    } catch {
      sendJsonCors(res, 400, { error: "Invalid JSON body" }, req);
      return true;
    }

    const targetOrgId = String(body.org_id || body.orgId || orgId);
    const transport = String(body.transport || "http-sse");
    if (!["builtin", "http-sse", "stdio"].includes(transport)) {
      sendJsonCors(res, 400, { error: "transport must be one of builtin, http-sse, stdio" }, req);
      return true;
    }

    const requiredRoles = transport === "stdio" ? ["owner", "admin"] : ["owner", "admin", "engineer"];
    const rbac = await requireOrgRole(auth, targetOrgId, requiredRoles, store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    let endpoint = String(body.endpoint || "").trim();
    const capabilities = body.capabilities && typeof body.capabilities === "object" ? { ...body.capabilities } : {};

    try {
      if (transport === "http-sse") {
        endpoint = await resolveAndValidateExternalUrl(endpoint);
      } else if (transport === "stdio") {
        const command = body.command || parseStdioCommandEndpoint(endpoint).command;
        const args = Array.isArray(body.args) ? body.args : parseStdioCommandEndpoint(endpoint).args;
        const validated = validateStdioMcpCommand(command, args, {
          ...auth,
          user: { ...auth.user, role: rbac.role },
        });
        endpoint = JSON.stringify(validated);
        capabilities.stdio = validated;
      }
    } catch (err) {
      sendJsonCors(res, 400, { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    const saved = await store.saveMcpServer({
      org_id: targetOrgId,
      name: String(body.name || "External MCP Server"),
      transport,
      endpoint,
      enabled: body.enabled !== false,
      capabilities,
    });

    await store.appendAuditLog({
      org_id: targetOrgId,
      actor_id: auth.user.id,
      action: "mcp.server.registered",
      resource_type: "mcp_server",
      resource_id: saved.id,
      details: { name: saved.name, transport },
    });

    sendJsonCors(res, 201, { server: saved }, req);
    return true;
  }

  // DELETE /api/mcp/servers/:id
  const deleteMatch = cleanPath.match(/^\/api\/mcp\/servers\/([^/]+)$/);
  if (req.method === "DELETE" && deleteMatch) {
    const serverId = decodeURIComponent(deleteMatch[1]);
    if (serverId === "builtin-space-mcp") {
      sendJsonCors(res, 400, { error: "Built-in SPACE MCP server cannot be deleted" }, req);
      return true;
    }
    const rbac = await requireOrgRole(auth, orgId, ["owner", "admin", "engineer"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }
    const orgServers = await store.listMcpServers(orgId);
    if (!orgServers.some((s) => s.id === serverId)) {
      sendJsonCors(res, 404, { error: "MCP server not found" }, req);
      return true;
    }
    const deleted = await store.deleteMcpServer(serverId);
    if (!deleted) {
      sendJsonCors(res, 404, { error: "MCP server not found" }, req);
      return true;
    }
    await store.appendAuditLog({
      org_id: orgId,
      actor_id: auth.user.id,
      action: "mcp.server.deleted",
      resource_type: "mcp_server",
      resource_id: serverId,
    });
    sendJsonCors(res, 200, { deleted: true, id: serverId }, req);
    return true;
  }

  // POST /api/mcp/servers/:id/tools or /api/mcp/servers/:id/call
  const actionMatch = cleanPath.match(/^\/api\/mcp\/servers\/([^/]+)\/(tools|call)$/);
  if (req.method === "POST" && actionMatch) {
    const serverId = decodeURIComponent(actionMatch[1]);
    const action = actionMatch[2];

    let body = {};
    try {
      body = await getJsonBody(req);
    } catch {
      sendJsonCors(res, 400, { error: "Invalid JSON body" }, req);
      return true;
    }

    const rbacRoles = action === "call" ? ["owner", "admin", "engineer"] : ["owner", "admin", "engineer", "viewer"];
    const rbac = await requireOrgRole(auth, orgId, rbacRoles, store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    const rpcPayload =
      action === "tools"
        ? { jsonrpc: "2.0", id: body.id || Date.now(), method: "tools/list", params: {} }
        : {
            jsonrpc: "2.0",
            id: body.id || Date.now(),
            method: "tools/call",
            params: {
              name: body.name || body.tool,
              arguments: body.arguments || body.args || {},
            },
          };

    if (serverId === "builtin-space-mcp") {
      const result = await handleBuiltinRpc(rpcPayload, auth, orgId);
      sendJsonCors(res, 200, result, req);
      return true;
    }

    const servers = await store.listMcpServers(orgId);
    const srv = servers.find((s) => s.id === serverId);
    if (!srv) {
      sendJsonCors(res, 404, { error: "MCP server not found" }, req);
      return true;
    }
    if (!srv.enabled) {
      sendJsonCors(res, 409, { error: "MCP server is disabled" }, req);
      return true;
    }

    try {
      if (srv.transport === "builtin") {
        const result = await handleBuiltinRpc(rpcPayload, auth, orgId);
        sendJsonCors(res, 200, result, req);
        return true;
      }
      if (srv.transport === "http-sse") {
        const result = await callRemoteHttpSseMcp(srv.endpoint, rpcPayload);
        sendJsonCors(res, 200, result, req);
        return true;
      }
      if (srv.transport === "stdio") {
        const stdioRbac = await requireOrgRole(auth, orgId, ["owner", "admin"], store);
        if (!stdioRbac.ok) {
          sendJsonCors(res, stdioRbac.status, { error: stdioRbac.error }, req);
          return true;
        }
        const result = await callStdioMcp(srv, rpcPayload, {
          ...auth,
          user: { ...auth.user, role: stdioRbac.role },
        });
        sendJsonCors(res, 200, result, req);
        return true;
      }
      sendJsonCors(res, 400, { error: `Unsupported MCP transport: ${srv.transport}` }, req);
      return true;
    } catch (err) {
      sendJsonCors(res, 502, { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }
  }

  return false;
}
