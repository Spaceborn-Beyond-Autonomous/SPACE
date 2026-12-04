import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  authenticateRequest,
  authorizeProjectAccess,
  getJsonBody,
  requireOrgRole,
  resolveSandboxPath,
  sendJsonCors,
} from "../lib/security.js";
import { DEFAULT_ORG_ID, DEFAULT_PROJECT_ID, store } from "../lib/supabaseAdmin.js";

export const MAX_LSP_PROCESSES = 4;
const LSP_IDLE_TTL_MS = 5 * 60 * 1000;

const LSP_BINARY_MAP = Object.freeze({
  c: { binary: "clangd", args: ["--log=error"] },
  cpp: { binary: "clangd", args: ["--log=error"] },
  rust: { binary: "rust-analyzer", args: [] },
  fullstack: { binary: "typescript-language-server", args: ["--stdio"] },
  typescript: { binary: "typescript-language-server", args: ["--stdio"] },
  javascript: { binary: "typescript-language-server", args: ["--stdio"] },
  rtl: { binary: "verible-verilog-ls", args: [] },
  verilog: { binary: "verible-verilog-ls", args: [] },
  systemverilog: { binary: "verible-verilog-ls", args: [] },
});

const DETECTED_BINARIES_LIST = [
  "clangd",
  "rust-analyzer",
  "typescript-language-server",
  "verible-verilog-ls",
];

// Active workspace-keyed LSP child processes
const lspProcesses = new Map();

function resolveLspExecutable(bin) {
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  if (process.platform === "win32") {
    for (const dir of pathDirs) {
      const exePath = path.join(dir, `${bin}.exe`);
      if (fs.existsSync(exePath) && fs.statSync(exePath).isFile()) {
        return { command: exePath, prefixArgs: [], isShim: false };
      }
    }
    for (const dir of pathDirs) {
      for (const ext of [".cmd", ".bat"]) {
        const shimPath = path.join(dir, bin + ext);
        if (fs.existsSync(shimPath) && fs.statSync(shimPath).isFile()) {
          return {
            command: process.env.ComSpec || "cmd.exe",
            prefixArgs: ["/d", "/c", shimPath],
            isShim: true,
          };
        }
      }
    }
    return null;
  }

  for (const dir of pathDirs) {
    const fullPath = path.join(dir, bin);
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      return { command: fullPath, prefixArgs: [], isShim: false };
    }
  }
  return null;
}

export function detectLspBinaries() {
  const found = {};
  for (const bin of DETECTED_BINARIES_LIST) {
    found[bin] = Boolean(resolveLspExecutable(bin));
  }
  return found;
}

function normalizeLanguage(lang) {
  const raw = String(lang || "c").toLowerCase().trim();
  if (raw === "c++" || raw === "cc") return "cpp";
  if (raw === "rs") return "rust";
  if (raw === "ts" || raw === "tsx" || raw === "js" || raw === "jsx") return "fullstack";
  if (raw === "sv" || raw === "systemverilog" || raw === "verilog") return "rtl";
  return raw;
}

function validateLspProjectId(projectId) {
  const safeProject = String(projectId ?? "").trim();
  if (
    !safeProject ||
    safeProject === "." ||
    safeProject === ".." ||
    safeProject.includes("..") ||
    safeProject.includes("/") ||
    safeProject.includes("\\") ||
    safeProject.includes("\0") ||
    /^[A-Za-z]:/.test(safeProject) ||
    !/^[A-Za-z0-9._-]+$/.test(safeProject)
  ) {
    throw new Error(`Invalid LSP projectId: ${projectId}`);
  }
  return safeProject;
}

function resolveWorkspaceDir(projectId) {
  const safeProject = validateLspProjectId(projectId ?? "default-workspace");
  return store.getProjectWorkspaceDir(safeProject);
}

async function resolveAuthorizedLspProject(rawProjectId, authCtx, isWs) {
  let cleanId;
  try {
    cleanId = validateLspProjectId(rawProjectId);
  } catch (err) {
    return {
      ok: false,
      status: 400,
      error: err instanceof Error ? err.message : "Invalid projectId",
    };
  }

  let project = await store.getProject(cleanId);
  if (!project && cleanId === "default-workspace") {
    project = await store.getProject(DEFAULT_PROJECT_ID);
    if (!project) {
      const all = await store.listProjects();
      project = all.find((p) => p.slug === "default-workspace") || null;
    }
  }

  const allowedRoles = isWs
    ? ["owner", "admin", "engineer"]
    : ["viewer", "engineer", "admin", "owner"];

  if (project || cleanId !== "default-workspace") {
    const access = await authorizeProjectAccess(authCtx, project, allowedRoles, store);
    if (!access.ok) {
      return { ok: false, status: access.status, error: access.error };
    }
    return {
      ok: true,
      projectId: project.id,
      workspaceDir: store.getProjectWorkspaceDir(project.id),
    };
  }

  const orgCheck = await requireOrgRole(authCtx, DEFAULT_ORG_ID, allowedRoles, store);
  if (!orgCheck.ok) {
    return { ok: false, status: orgCheck.status, error: orgCheck.error };
  }

  return {
    ok: true,
    projectId: cleanId,
    workspaceDir: store.getProjectWorkspaceDir(cleanId),
  };
}

function sanitizeLspEnv(workspaceDir) {
  const env = {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: workspaceDir,
    TMPDIR: workspaceDir,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
  };
  if (process.platform === "win32") {
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    if (process.env.ComSpec) env.ComSpec = process.env.ComSpec;
  }
  return env;
}

function encodeContentLengthFrame(jsonObj) {
  const json = JSON.stringify(jsonObj);
  const byteLen = Buffer.byteLength(json, "utf8");
  return `Content-Length: ${byteLen}\r\n\r\n${json}`;
}

function createContentLengthParser(onMessage) {
  let buffer = Buffer.alloc(0);

  return (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    while (true) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) break;

      const headerStr = buffer.subarray(0, headerEnd).toString("ascii");
      const lenMatch = headerStr.match(/Content-Length:\s*(\d+)/i);
      if (!lenMatch) {
        // Skip malformed header chunk
        buffer = buffer.subarray(headerEnd + 4);
        continue;
      }

      const contentLength = Number(lenMatch[1]);
      const bodyStart = headerEnd + 4;
      if (buffer.length < bodyStart + contentLength) {
        break;
      }

      const bodyBuf = buffer.subarray(bodyStart, bodyStart + contentLength);
      buffer = buffer.subarray(bodyStart + contentLength);

      try {
        const msg = JSON.parse(bodyBuf.toString("utf8"));
        onMessage(msg);
      } catch {
        // ignore invalid JSON payload from LS
      }
    }
  };
}

// ============================================================================
// Deterministic Static LSP Fallback Engine
// ============================================================================

function computeStaticDiagnostics(code, language = "c") {
  const lang = normalizeLanguage(language);
  const lines = String(code || "").split(/\r?\n/);
  const diagnostics = [];

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*")) return;

    const add = (col, len, severity, codeId, message) => {
      diagnostics.push({
        range: {
          start: { line: idx, character: Math.max(0, col) },
          end: { line: idx, character: Math.max(0, col + len) },
        },
        severity, // LSP: 1=Error, 2=Warning, 3=Information
        code: codeId,
        source: "space-static-lsp",
        message,
      });
    };

    if (lang === "c") {
      if (/\bstrcpy\s*\(/.test(rawLine)) {
        add(rawLine.indexOf("strcpy"), 6, 1, "CERT-STR31-C", "Unbounded strcpy(); use snprintf() instead.");
      }
      if (/\bsprintf\s*\(/.test(rawLine)) {
        add(rawLine.indexOf("sprintf"), 7, 1, "CERT-STR31-C", "Unbounded sprintf(); use snprintf() instead.");
      }
      if (/\bgets\s*\(/.test(rawLine)) {
        add(rawLine.indexOf("gets"), 4, 1, "C11-REMOVED-GETS", "gets() removed in C11; use fgets().");
      }
    } else if (lang === "cpp") {
      if (/\bnew\s+[A-Za-z_][\w:<>]*(\[|\()/.test(rawLine) && !/make_unique|make_shared/.test(rawLine)) {
        add(rawLine.indexOf("new"), 3, 1, "CPP-R.11", "Avoid naked new; use std::make_unique<T>(...).");
      }
      if (/\bNULL\b/.test(rawLine)) {
        add(rawLine.indexOf("NULL"), 4, 2, "CPP-ES.47", "Use nullptr instead of NULL.");
      }
    } else if (lang === "rust") {
      if (/\bunsafe\s*\{/.test(rawLine)) {
        const prev = idx > 0 ? lines[idx - 1] : "";
        if (!/\/\/\s*SAFETY:/i.test(prev) && !/\/\/\s*SAFETY:/i.test(rawLine)) {
          add(rawLine.indexOf("unsafe"), 6, 1, "clippy::undocumented_unsafe_blocks", "unsafe block requires '// SAFETY:' comment.");
        }
      }
      if (/\.unwrap\(\)/.test(rawLine)) {
        add(rawLine.indexOf(".unwrap()"), 9, 2, "clippy::unwrap_used", ".unwrap() may panic; propagate with '?'.");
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
        add(0, rawLine.length, 1, "RTL-SEQ-BLOCKING", "Use non-blocking '<=' inside sequential always_ff.");
      }
    } else if (lang === "fullstack" || lang === "typescript" || lang === "javascript") {
      if (/dangerouslySetInnerHTML/.test(rawLine)) {
        add(rawLine.indexOf("dangerouslySetInnerHTML"), 23, 2, "SEC-XSS-SINK", "Sanitize HTML before dangerouslySetInnerHTML.");
      }
      if (/:\s*any\b/.test(rawLine)) {
        add(rawLine.indexOf("any"), 3, 3, "TS-NO-ANY", "Prefer explicit interface or unknown over 'any'.");
      }
    }
  });

  return diagnostics;
}

function extractDocumentSymbols(code, language = "c") {
  const lang = normalizeLanguage(language);
  const lines = String(code || "").split(/\r?\n/);
  const symbols = [];

  lines.forEach((line, idx) => {
    let match = null;
    let kind = "Function";

    if (lang === "rtl") {
      match = line.match(/^\s*module\s+([A-Za-z_]\w*)/);
      kind = "Module";
    } else if (lang === "rust") {
      if ((match = line.match(/^\s*(?:pub\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/))) {
        kind = "Function";
      } else if ((match = line.match(/^\s*(?:pub\s+)?struct\s+([A-Za-z_]\w*)/))) {
        kind = "Struct";
      } else if ((match = line.match(/^\s*(?:pub\s+)?enum\s+([A-Za-z_]\w*)/))) {
        kind = "Enum";
      }
    } else if (lang === "fullstack" || lang === "typescript" || lang === "javascript") {
      if ((match = line.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_]\w*)/))) {
        kind = "Function";
      } else if ((match = line.match(/^\s*(?:export\s+)?interface\s+([A-Za-z_]\w*)/))) {
        kind = "Interface";
      } else if ((match = line.match(/^\s*(?:export\s+)?class\s+([A-Za-z_]\w*)/))) {
        kind = "Class";
      } else if ((match = line.match(/^\s*(?:export\s+)?type\s+([A-Za-z_]\w*)\s*=/))) {
        kind = "TypeParameter";
      }
    } else {
      if ((match = line.match(/^\s*(?:class|struct)\s+([A-Za-z_]\w*)/))) {
        kind = "Struct";
      } else if (
        (match = line.match(
          /^\s*(?:static\s+|inline\s+|const\s+|virtual\s+|unsigned\s+|void|int|uint\d+_t|size_t|bool|char|double|float|auto|[A-Za-z_]\w*(?:::\w+)?)\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?\{?/
        ))
      ) {
        if (!["if", "for", "while", "switch", "return"].includes(match[1])) {
          kind = "Function";
        } else {
          match = null;
        }
      }
    }

    if (match && match[1]) {
      const col = Math.max(0, line.indexOf(match[1]));
      symbols.push({
        name: match[1],
        kind,
        range: {
          start: { line: idx, character: col },
          end: { line: idx, character: col + match[1].length },
        },
      });
    }
  });

  return symbols;
}

const HOVER_DOCS = Object.freeze({
  snprintf: "**snprintf**(char *s, size_t n, const char *fmt, ...) — Bounded C11 formatted output.",
  fgets: "**fgets**(char *s, int size, FILE *stream) — Safe bounded line input.",
  make_unique: "**std::make_unique<T>(args...)** — Allocates and constructs T wrapped in std::unique_ptr.",
  unique_ptr: "**std::unique_ptr<T>** — Exclusive RAII smart pointer (C++ Core Guidelines R.11).",
  nullptr: "**nullptr** — Type-safe null pointer literal (preferred over NULL).",
  unsafe: "**unsafe { ... }** — Rust unsafe block; document invariants with a `// SAFETY:` comment.",
  unwrap: "**.unwrap()** — Panics on None/Err. Prefer `?` or pattern matching in flight/systems code.",
  always_ff: "**always_ff @(posedge clk)** — SystemVerilog sequential block; use non-blocking `<=`.",
  always_comb: "**always_comb** — SystemVerilog combinational block; assign defaults to avoid latches.",
});

function computeStaticHover(code, position, language = "c") {
  const lines = String(code || "").split(/\r?\n/);
  const lineIdx = Math.max(0, Math.min(Number(position?.line) || 0, Math.max(0, lines.length - 1)));
  const line = lines[lineIdx] || "";
  const charIdx = Math.max(0, Math.min(Number(position?.character) || 0, line.length));

  let start = charIdx;
  let end = charIdx;
  while (start > 0 && /[A-Za-z0-9_]/.test(line[start - 1])) start -= 1;
  while (end < line.length && /[A-Za-z0-9_]/.test(line[end])) end += 1;
  const word = line.slice(start, end);

  if (!word) {
    return null;
  }

  const doc =
    HOVER_DOCS[word] ||
    `\`${word}\` (${normalizeLanguage(language)} symbol at line ${lineIdx + 1}:${start + 1})`;

  return {
    contents: {
      kind: "markdown",
      value: doc,
    },
    range: {
      start: { line: lineIdx, character: start },
      end: { line: lineIdx, character: end },
    },
  };
}

function computeStaticCompletions(code, language = "c") {
  const lang = normalizeLanguage(language);
  const byLang = {
    c: ["snprintf", "fgets", "strnlen", "memcpy", "size_t", "uint32_t", "NULL"],
    cpp: ["std::make_unique", "std::span", "std::vector", "nullptr", "constexpr", "noexcept"],
    rust: ["Result", "Option", "Vec", "Arc", "try_into", "// SAFETY:", "#![forbid(unsafe_code)]"],
    rtl: ["module", "endmodule", "always_ff", "always_comb", "logic", "posedge", "localparam"],
    fullstack: ["interface", "async", "await", "Promise", "Response", "Record", "unknown"],
  };
  const symbols = extractDocumentSymbols(code, lang).map((s) => s.name);
  const candidates = [...new Set([...(byLang[lang] || byLang.c), ...symbols])];
  return candidates.map((label) => ({
    label,
    kind: symbols.includes(label) ? 6 : 14,
    detail: symbols.includes(label) ? "workspace symbol" : `${lang} snippet`,
  }));
}

function inferLanguageFromUri(uri, explicitLang) {
  if (explicitLang) return normalizeLanguage(explicitLang);
  const u = String(uri || "").toLowerCase();
  if (u.endsWith(".rs")) return "rust";
  if (u.endsWith(".cpp") || u.endsWith(".hpp") || u.endsWith(".cc")) return "cpp";
  if (u.endsWith(".sv") || u.endsWith(".v")) return "rtl";
  if (u.endsWith(".ts") || u.endsWith(".tsx") || u.endsWith(".js") || u.endsWith(".jsx")) return "fullstack";
  return "c";
}

function handleStaticLspMessage(msg, defaultLang = "c", docStore = new Map()) {
  const method = String(msg?.method || "");
  const params = msg?.params || {};
  const uri = params?.textDocument?.uri || params?.uri || "file:///workspace/main.c";
  const lang = inferLanguageFromUri(uri, params?.language || defaultLang);

  if (params?.textDocument?.text !== undefined) {
    docStore.set(uri, String(params.textDocument.text));
  } else if (Array.isArray(params?.contentChanges) && params.contentChanges[0]?.text !== undefined) {
    docStore.set(uri, String(params.contentChanges[0].text));
  } else if (typeof params?.code === "string") {
    docStore.set(uri, params.code);
  }

  const text = docStore.get(uri) ?? String(params?.code || "");

  if (method === "initialize") {
    return {
      result: {
        capabilities: {
          textDocumentSync: 1,
          hoverProvider: true,
          completionProvider: { triggerCharacters: [".", ":", ">"] },
          documentSymbolProvider: true,
        },
        serverInfo: {
          name: "space-static-lsp-fallback",
          version: "1.0.0",
        },
      },
      notifications: [],
    };
  }

  if (method === "shutdown") {
    return { result: null, notifications: [] };
  }

  if (method === "textDocument/didOpen" || method === "textDocument/didChange") {
    const diagnostics = computeStaticDiagnostics(text, lang);
    return {
      result: null,
      notifications: [
        {
          jsonrpc: "2.0",
          method: "textDocument/publishDiagnostics",
          params: { uri, diagnostics },
        },
      ],
    };
  }

  if (method === "textDocument/publishDiagnostics") {
    const diagnostics = computeStaticDiagnostics(text, lang);
    return {
      result: { uri, diagnostics },
      notifications: [],
    };
  }

  if (method === "textDocument/hover") {
    return {
      result: computeStaticHover(text, params?.position, lang),
      notifications: [],
    };
  }

  if (method === "textDocument/completion") {
    return {
      result: {
        isIncomplete: false,
        items: computeStaticCompletions(text, lang),
      },
      notifications: [],
    };
  }

  if (method === "textDocument/documentSymbol") {
    return {
      result: extractDocumentSymbols(text, lang),
      notifications: [],
    };
  }

  return {
    result: null,
    notifications: [],
  };
}

// ============================================================================
// Native LSP Process Pool (Per-Workspace Reuse, 5-Min TTL, MAX_LSP_PROCESSES=4)
// ============================================================================

function disposeLspEntry(key) {
  const entry = lspProcesses.get(key);
  if (!entry) return;
  clearTimeout(entry.idleTimer);
  lspProcesses.delete(key);
  try {
    entry.child.kill("SIGTERM");
  } catch {
    // ignore
  }
}

function resetLspIdleTimer(entry) {
  clearTimeout(entry.idleTimer);
  entry.lastActiveAt = Date.now();
  entry.idleTimer = setTimeout(() => {
    if (entry.clients.size === 0) {
      disposeLspEntry(entry.key);
    } else {
      resetLspIdleTimer(entry);
    }
  }, LSP_IDLE_TTL_MS);
  if (typeof entry.idleTimer.unref === "function") {
    entry.idleTimer.unref();
  }
}

function evictOldestIdleProcess() {
  let oldest = null;
  for (const entry of lspProcesses.values()) {
    if (entry.clients.size === 0) {
      if (!oldest || entry.lastActiveAt < oldest.lastActiveAt) {
        oldest = entry;
      }
    }
  }
  if (oldest) {
    disposeLspEntry(oldest.key);
    return true;
  }
  return false;
}

function getOrSpawnNativeLsp(language, projectId, workspaceDir) {
  const normLang = normalizeLanguage(language);
  const spec = LSP_BINARY_MAP[normLang];
  if (!spec) return null;

  const resolvedExec = resolveLspExecutable(spec.binary);
  if (!resolvedExec) return null;

  const key = `${normLang}:${projectId}`;
  const existing = lspProcesses.get(key);
  if (existing && !existing.child.killed && !existing.dead) {
    resetLspIdleTimer(existing);
    return existing;
  }

  if (lspProcesses.size >= MAX_LSP_PROCESSES) {
    const freed = evictOldestIdleProcess();
    if (!freed) {
      return null;
    }
  }

  try {
    const child = spawn(resolvedExec.command, [...resolvedExec.prefixArgs, ...spec.args], {
      cwd: workspaceDir,
      env: sanitizeLspEnv(workspaceDir),
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const entry = {
      key,
      binary: spec.binary,
      workspaceDir,
      child,
      dead: false,
      clients: new Set(),
      pendingRequests: new Map(),
      nextInternalId: 1,
      initResult: null,
      initInFlight: false,
      initWaiters: [],
      initializedSent: false,
      lastActiveAt: Date.now(),
      idleTimer: null,
    };

    const sendWsJson = (ws, payload) => {
      if (ws && ws.readyState === 1) {
        try {
          ws.send(JSON.stringify(payload));
        } catch {
          // ignore closed socket
        }
      }
    };

    const parseChunk = createContentLengthParser((rpcMsg) => {
      const hasId = rpcMsg && rpcMsg.id !== undefined && rpcMsg.id !== null;
      const isResponse = hasId && rpcMsg.method === undefined;

      if (isResponse) {
        const pending = entry.pendingRequests.get(rpcMsg.id);
        entry.pendingRequests.delete(rpcMsg.id);
        if (!pending) {
          return;
        }
        if (pending.method === "initialize") {
          if (rpcMsg.result !== undefined) {
            entry.initResult = rpcMsg.result;
          }
          entry.initInFlight = false;
          const waiters = entry.initWaiters.splice(0);
          for (const waiter of waiters) {
            sendWsJson(waiter.ws, {
              ...rpcMsg,
              id: waiter.clientId,
            });
          }
          return;
        }
        sendWsJson(pending.ws, {
          ...rpcMsg,
          id: pending.clientId,
        });
        return;
      }

      const serialized = JSON.stringify(rpcMsg);
      for (const client of entry.clients) {
        if (client.readyState === 1) {
          try {
            client.send(serialized);
          } catch {
            // ignore closed socket
          }
        }
      }
    });

    if (child.stderr) {
      child.stderr.on("data", () => {});
    }
    child.stdout.on("data", parseChunk);
    child.on("error", () => {
      entry.dead = true;
      disposeLspEntry(key);
    });
    child.on("close", () => {
      entry.dead = true;
      disposeLspEntry(key);
    });

    resetLspIdleTimer(entry);
    lspProcesses.set(key, entry);
    return entry;
  } catch {
    return null;
  }
}

// ============================================================================
// HTTP Routes (`GET /api/lsp/status`, `POST /api/lsp/request`)
// ============================================================================

export async function handleLspRoute(req, res, pathname, url, authCtx) {
  const parsedUrl = url instanceof URL ? url : new URL(req.url || pathname || "/", "http://localhost");
  const cleanPath = pathname || parsedUrl.pathname;

  if (!cleanPath.startsWith("/api/lsp")) {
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

  // GET /api/lsp/status
  if (req.method === "GET" && cleanPath === "/api/lsp/status") {
    const binaries = detectLspBinaries();
    const reqLang = parsedUrl.searchParams.get("language");
    const languages = ["c", "cpp", "rust", "fullstack", "rtl"].map((lang) => {
      const bin = LSP_BINARY_MAP[lang].binary;
      const available = Boolean(binaries[bin]);
      return {
        language: lang,
        provider: available ? "native-lsp" : "space-static-lsp-fallback",
        binary: available ? bin : null,
        expectedBinary: bin,
        activeProcesses: lspProcesses.size,
        maxProcesses: MAX_LSP_PROCESSES,
      };
    });

    const anyAvailable = Object.values(binaries).some(Boolean);
    const selected = reqLang
      ? languages.find((l) => l.language === normalizeLanguage(reqLang))
      : null;

    sendJsonCors(
      res,
      200,
      {
        provider: selected
          ? selected.provider
          : anyAvailable
          ? "native-lsp"
          : "space-static-lsp-fallback",
        binaries,
        languages,
        activeProcesses: lspProcesses.size,
        maxProcesses: MAX_LSP_PROCESSES,
        idleTtlMs: LSP_IDLE_TTL_MS,
      },
      req
    );
    return true;
  }

  // POST /api/lsp/request
  if (req.method === "POST" && cleanPath === "/api/lsp/request") {
    let body;
    try {
      body = await getJsonBody(req);
    } catch {
      sendJsonCors(res, 400, { error: "Invalid JSON body" }, req);
      return true;
    }

    const method = String(body.method || "textDocument/publishDiagnostics");
    const params = body.params && typeof body.params === "object" ? { ...body.params } : {};
    const language = normalizeLanguage(
      body.language || params.language || inferLanguageFromUri(body.uri || params?.textDocument?.uri)
    );
    let code = typeof body.code === "string" ? body.code : params?.textDocument?.text;
    let authorizedWorkspaceDir = null;

    if (body.projectId !== undefined && body.projectId !== null) {
      const projAuth = await resolveAuthorizedLspProject(body.projectId, auth, false);
      if (!projAuth.ok) {
        sendJsonCors(res, projAuth.status, { error: projAuth.error }, req);
        return true;
      }
      authorizedWorkspaceDir = projAuth.workspaceDir;
    }

    // Optional project file load inside sandbox
    if (code === undefined && body.projectId && body.path) {
      try {
        const wsDir = authorizedWorkspaceDir || resolveWorkspaceDir(body.projectId);
        const safeFile = resolveSandboxPath(wsDir, String(body.path).replace(/^\/+/, ""));
        if (fs.existsSync(safeFile) && fs.statSync(safeFile).isFile()) {
          code = fs.readFileSync(safeFile, "utf8");
        }
      } catch (err) {
        sendJsonCors(res, 400, { error: err instanceof Error ? err.message : String(err) }, req);
        return true;
      }
    }

    const docUri = body.uri || params?.textDocument?.uri || `file:///workspace/unit.${language === "rust" ? "rs" : language === "rtl" ? "sv" : language === "fullstack" ? "ts" : language}`;
    const docStore = new Map([[docUri, String(code || "")]]);
    const staticOut = handleStaticLspMessage(
      {
        jsonrpc: "2.0",
        id: body.id || 1,
        method,
        params: {
          ...params,
          language,
          position: body.position || params.position,
          textDocument: {
            ...(params.textDocument || {}),
            uri: docUri,
            text: String(code || ""),
          },
        },
      },
      language,
      docStore
    );

    const expectedBin = LSP_BINARY_MAP[language]?.binary || null;
    const binaries = detectLspBinaries();
    const nativeAvailable = expectedBin ? Boolean(binaries[expectedBin]) : false;

    sendJsonCors(
      res,
      200,
      {
        jsonrpc: "2.0",
        id: body.id ?? 1,
        method,
        language,
        provider: "space-static-lsp-fallback",
        nativeAvailable,
        nativeBinary: nativeAvailable ? expectedBin : null,
        result: staticOut.result,
        diagnostics:
          method === "textDocument/publishDiagnostics"
            ? staticOut.result?.diagnostics || []
            : undefined,
        symbols:
          method === "textDocument/documentSymbol" ? staticOut.result || [] : undefined,
      },
      req
    );
    return true;
  }

  return false;
}

// ============================================================================
// WebSocket Bridge (`/ws/lsp?language=<lang>&projectId=<id>`)
// ============================================================================

function rejectUpgrade(socket, statusCode, message) {
  try {
    socket.write(
      `HTTP/1.1 ${statusCode} ${message}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${message}`
    );
  } catch {
    // ignore
  }
  socket.destroy();
}

export async function attachLspWebSocket(wss, req, socket, head, url) {
  const auth = await authenticateRequest(req);
  if (!auth.authenticated) {
    rejectUpgrade(socket, 401, "Unauthorized");
    return;
  }

  const parsedUrl = url instanceof URL ? url : new URL(req.url || "/ws/lsp", "http://localhost");
  const language = normalizeLanguage(parsedUrl.searchParams.get("language") || "c");
  const rawProjectId = parsedUrl.searchParams.has("projectId")
    ? parsedUrl.searchParams.get("projectId")
    : "default-workspace";

  const projAuth = await resolveAuthorizedLspProject(rawProjectId, auth, true);
  if (!projAuth.ok) {
    rejectUpgrade(socket, projAuth.status, projAuth.error || "Forbidden");
    return;
  }

  const projectId = projAuth.projectId;
  const workspaceDir = projAuth.workspaceDir;

  wss.handleUpgrade(req, socket, head, (ws) => {
    const docStore = new Map();
    const nativeEntry = getOrSpawnNativeLsp(language, projectId, workspaceDir);
    if (nativeEntry) {
      nativeEntry.clients.add(ws);
    }

    const sendJsonWs = (payload) => {
      if (ws.readyState === 1) {
        try {
          ws.send(JSON.stringify(payload));
        } catch {
          // ignore
        }
      }
    };

    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        sendJsonWs({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
        return;
      }

      if (
        nativeEntry &&
        !nativeEntry.dead &&
        !nativeEntry.child.killed &&
        nativeEntry.child.stdin?.writable
      ) {
        resetLspIdleTimer(nativeEntry);
        try {
          const hasId = msg.id !== undefined && msg.id !== null;
          if (msg.method === "initialize") {
            if (nativeEntry.initResult !== null) {
              if (hasId) {
                sendJsonWs({ jsonrpc: "2.0", id: msg.id, result: nativeEntry.initResult });
              }
              return;
            }
            if (nativeEntry.initInFlight) {
              if (hasId) {
                nativeEntry.initWaiters.push({ ws, clientId: msg.id });
              }
              return;
            }
            nativeEntry.initInFlight = true;
            const internalId = nativeEntry.nextInternalId++;
            if (hasId) {
              nativeEntry.initWaiters.push({ ws, clientId: msg.id });
            }
            nativeEntry.pendingRequests.set(internalId, {
              ws,
              clientId: msg.id ?? null,
              method: "initialize",
            });
            nativeEntry.child.stdin.write(encodeContentLengthFrame({ ...msg, id: internalId }));
            return;
          }

          if (msg.method === "notifications/initialized" || msg.method === "initialized") {
            if (nativeEntry.initializedSent) {
              return;
            }
            nativeEntry.initializedSent = true;
            nativeEntry.child.stdin.write(encodeContentLengthFrame(msg));
            return;
          }

          if (msg.method === "shutdown" && nativeEntry.clients.size > 1) {
            if (hasId) {
              sendJsonWs({ jsonrpc: "2.0", id: msg.id, result: null });
            }
            return;
          }

          if (hasId) {
            const internalId = nativeEntry.nextInternalId++;
            nativeEntry.pendingRequests.set(internalId, {
              ws,
              clientId: msg.id,
              method: String(msg.method || ""),
            });
            nativeEntry.child.stdin.write(encodeContentLengthFrame({ ...msg, id: internalId }));
            return;
          }

          nativeEntry.child.stdin.write(encodeContentLengthFrame(msg));
          return;
        } catch {
          // fall through to static fallback if native write fails
        }
      }

      const out = handleStaticLspMessage(msg, language, docStore);
      if (msg.id !== undefined) {
        sendJsonWs({
          jsonrpc: "2.0",
          id: msg.id,
          result: out.result,
        });
      }
      for (const notif of out.notifications) {
        sendJsonWs(notif);
      }
    });

    const cleanup = () => {
      if (nativeEntry) {
        nativeEntry.clients.delete(ws);
        for (const [reqId, pending] of nativeEntry.pendingRequests.entries()) {
          if (pending.ws === ws) {
            nativeEntry.pendingRequests.delete(reqId);
          }
        }
        nativeEntry.initWaiters = nativeEntry.initWaiters.filter((w) => w.ws !== ws);
        resetLspIdleTimer(nativeEntry);
      }
    };

    ws.on("close", cleanup);
    ws.on("error", cleanup);
  });
}
