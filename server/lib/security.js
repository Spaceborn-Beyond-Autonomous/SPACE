import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import path from "node:path";

const DEFAULT_DEV_USER = Object.freeze({
  id: "00000000-0000-4000-8000-000000000001",
  email: "local-dev@space.local",
  role: "owner",
});

const DEFAULT_ORG_ID = "00000000-0000-4000-8000-000000000010";

const WORKER_ALLOWED_TOOLS = new Set([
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

const WORKER_SAFE_FLAG_PATTERNS = [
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

const WORKER_FORBIDDEN_PATTERNS = [
  /^-wrapper/i,
  /^-Wl,/i,
  /^@/,
  /^-C$/,
  /^-C.+/,
  /[;|&$`><\r\n\0]/,
  /\.\./,
];

const STDIO_MCP_ALLOWED_BINS = new Set(["npx", "uvx", "node", "python3"]);

export function applyCorsHeaders(req, res) {
  const rawAllowed = process.env.ALLOWED_ORIGINS?.trim() || "";
  const reqOrigin = String(req?.headers?.origin || "").trim();
  let allowOrigin = "*";

  if (rawAllowed) {
    const allowedList = rawAllowed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (reqOrigin && allowedList.includes(reqOrigin)) {
      allowOrigin = reqOrigin;
    } else if (allowedList.length > 0) {
      allowOrigin = allowedList[0];
    }
  }

  const headers = {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Space-Token, X-Space-Org",
    Vary: "Origin",
  };

  if (res && typeof res.setHeader === "function") {
    for (const [k, v] of Object.entries(headers)) {
      res.setHeader(k, v);
    }
  }
  return headers;
}

function sanitizeCorsPayload(status, data) {
  if (!data || typeof data !== "object") return data;
  if (status >= 500 && typeof data.error === "string") {
    return {
      ...data,
      error: data.error.split(/\r?\n\s+at\s+/)[0].slice(0, 300),
    };
  }
  return data;
}

export function sendJsonCors(res, status, data, req) {
  const cors = applyCorsHeaders(req, res);
  const headers = {
    "Content-Type": "application/json",
    ...cors,
  };
  if (status === 413) {
    headers.Connection = "close";
  }
  res.writeHead(status, headers);
  res.end(status === 204 ? undefined : JSON.stringify(sanitizeCorsPayload(status, data)));
}

export function getJsonBody(req, maxBytes = 4_000_000) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  if (typeof req.body === "string") {
    if (Buffer.byteLength(req.body, "utf8") > maxBytes) {
      return Promise.reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
    }
    try {
      return Promise.resolve(req.body ? JSON.parse(req.body) : {});
    } catch (err) {
      return Promise.reject(err);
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

export function resolveSandboxPath(baseDir, untrustedRelPath) {
  if (typeof untrustedRelPath !== "string" || !untrustedRelPath.trim()) {
    throw new Error("Invalid sandbox path: path must be a non-empty string.");
  }
  if (untrustedRelPath.includes("\0")) {
    throw new Error("Invalid sandbox path: null byte rejected.");
  }
  const normalizedInput = untrustedRelPath.replace(/\\/g, "/");
  if (
    normalizedInput.startsWith("/") ||
    /^[A-Za-z]:/.test(normalizedInput) ||
    path.isAbsolute(untrustedRelPath)
  ) {
    throw new Error(`Absolute paths are not permitted inside sandbox: ${untrustedRelPath}`);
  }

  const inputSegments = normalizedInput.split("/").filter(Boolean);
  if (inputSegments.some((seg) => seg.toLowerCase() === ".git")) {
    throw new Error("Access to .git metadata is not permitted inside sandbox.");
  }

  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, normalizedInput);
  const rel = path.relative(resolvedBase, resolvedTarget);

  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path traversal rejected outside sandbox: ${untrustedRelPath}`);
  }

  if (!rel || rel === "." || resolvedTarget === resolvedBase) {
    throw new Error("Invalid sandbox path: cannot target sandbox root.");
  }

  const relSegments = rel.replace(/\\/g, "/").split("/").filter(Boolean);
  if (relSegments.some((seg) => seg.toLowerCase() === ".git")) {
    throw new Error("Access to .git metadata is not permitted inside sandbox.");
  }

  return resolvedTarget;
}

export function isBlockedIpAddress(ip) {
  const raw = String(ip || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!raw) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:7f00:1
  if (raw.startsWith("::ffff:")) {
    const tail = raw.slice(7);
    if (net.isIPv4(tail)) {
      return isBlockedIpAddress(tail);
    }
    return true;
  }

  if (net.isIPv4(raw)) {
    const parts = raw.split(".").map(Number);
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a >= 224) return true; // multicast/reserved
    return false;
  }

  if (net.isIPv6(raw)) {
    if (raw === "::" || raw === "::1") return true;
    const firstHextet = raw.split(":")[0] || "";
    if (/^(fc|fd)[0-9a-f]{0,2}$/.test(firstHextet)) return true; // fc00::/7 ULA
    if (/^fe[89ab][0-9a-f]$/.test(firstHextet)) return true; // fe80::/10 link-local
    if (firstHextet.startsWith("ff")) return true; // multicast
    return false;
  }

  return true;
}

export function validateExternalWebhookUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Invalid external URL.");
  }

  const allowLoopbackTest =
    process.env.SPACE_ALLOW_LOOPBACK_TEST_URLS === "1" &&
    process.env.NODE_ENV !== "production";

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isLoopbackHost = host === "127.0.0.1" || host === "localhost" || host === "::1";

  if (allowLoopbackTest && isLoopbackHost && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
    return parsed.toString();
  }

  if (parsed.protocol !== "https:") {
    throw new Error("External MCP/A2A endpoints must use HTTPS.");
  }

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::" ||
    /^\d+$/.test(host) ||
    /^0x[0-9a-f]+$/i.test(host)
  ) {
    throw new Error("External URL host is blocked by SSRF policy.");
  }

  if (net.isIP(host) && isBlockedIpAddress(host)) {
    throw new Error("External URL IP is blocked by SSRF policy.");
  }

  if (/^::ffff:/i.test(host) || /^(fc|fd)[0-9a-f]{2}:/i.test(host) || /^fe[89ab][0-9a-f]:/i.test(host)) {
    throw new Error("External URL IPv6 range is blocked by SSRF policy.");
  }

  return parsed.toString();
}

export function validateWorkerEndpointUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Invalid worker endpoint URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Unsupported worker endpoint protocol (must be http: or https:).");
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) {
    throw new Error("Invalid worker endpoint hostname.");
  }

  if (
    host === "0.0.0.0" ||
    host === "::" ||
    /^\d+$/.test(host) ||
    /^0x[0-9a-f]+$/i.test(host)
  ) {
    throw new Error("Worker endpoint host is blocked by policy.");
  }

  if (host.startsWith("169.254.")) {
    throw new Error("Worker endpoint cloud metadata IP is blocked by policy.");
  }

  if (host.startsWith("::ffff:")) {
    const tail = host.slice(7);
    if (net.isIPv4(tail)) {
      if (tail.startsWith("169.254.") || tail === "0.0.0.0" || tail.startsWith("0.")) {
        throw new Error("Worker endpoint IP is blocked by policy.");
      }
    } else if (/^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(tail)) {
      const [hiHex, loHex] = tail.split(":");
      const hi = parseInt(hiHex, 16);
      const lo = parseInt(loHex, 16);
      const a = (hi >> 8) & 0xff;
      const b = hi & 0xff;
      if ((a === 169 && b === 254) || a === 0) {
        throw new Error("Worker endpoint IP is blocked by policy.");
      }
    }
  }

  if (/^fe[89ab][0-9a-f]:/i.test(host)) {
    throw new Error("Worker endpoint link-local IPv6 address is blocked by policy.");
  }

  return parsed.toString();
}

export async function resolveAndValidateExternalUrl(rawUrl) {
  const validated = validateExternalWebhookUrl(rawUrl);
  const parsed = new URL(validated);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  const allowLoopbackTest =
    process.env.SPACE_ALLOW_LOOPBACK_TEST_URLS === "1" &&
    process.env.NODE_ENV !== "production";

  if (allowLoopbackTest && (host === "127.0.0.1" || host === "localhost" || host === "::1")) {
    return validated;
  }

  if (net.isIP(host)) {
    if (isBlockedIpAddress(host)) {
      throw new Error("Resolved IP address is blocked by SSRF policy.");
    }
    return validated;
  }

  let records;
  try {
    records = await dns.lookup(host, { all: true });
  } catch (err) {
    throw new Error(`DNS lookup failed for external endpoint: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!records || records.length === 0) {
    throw new Error("External endpoint did not resolve to any IP address.");
  }

  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      throw new Error(`Resolved external endpoint IP (${rec.address}) is blocked by SSRF policy.`);
    }
  }

  return validated;
}

function verifyHs256Jwt(token, secret) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url");

  if (sigB64.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sigB64), Buffer.from(expectedSig))) {
    return null;
  }

  try {
    const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    if (header.alg && header.alg !== "HS256") return null;
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    if (payload.exp && Date.now() >= Number(payload.exp) * 1000) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export async function authenticateRequest(req) {
  const isProd = process.env.NODE_ENV === "production";
  const authHeader = String(req?.headers?.authorization || "").trim();
  const headerBearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const spaceToken = String(req?.headers?.["x-space-token"] || "").trim();

  let queryToken = "";
  if (!headerBearer && !spaceToken) {
    const rawUrl = String(req?.url || "");
    const pathname = rawUrl.split("?")[0];
    const isWsOrSse =
      String(req?.headers?.upgrade || "").toLowerCase() === "websocket" ||
      pathname.startsWith("/ws/") ||
      /\/api\/workers\/jobs\/[^/]+\/stream$/.test(pathname);
    if (isWsOrSse) {
      try {
        const parsedUrl = new URL(rawUrl || "/", "http://localhost");
        queryToken = String(
          parsedUrl.searchParams.get("token") || parsedUrl.searchParams.get("access_token") || ""
        ).trim();
      } catch {
        queryToken = "";
      }
    }
  }

  const bearer = headerBearer || queryToken;
  const provided = headerBearer || spaceToken || queryToken;

  const accessToken = process.env.SPACEBORN_ACCESS_TOKEN?.trim() || "";
  const testSecret = !isProd ? process.env.SPACE_TEST_JWT_SECRET?.trim() || "" : "";
  const supabaseJwtSecret = process.env.SUPABASE_JWT_SECRET?.trim() || "";
  const supabaseConfigured = Boolean(
    process.env.SUPABASE_URL?.trim() &&
      (process.env.SUPABASE_ANON_KEY?.trim() || supabaseJwtSecret)
  );

  // Fail-closed in production if neither Supabase nor SPACEBORN_ACCESS_TOKEN is configured
  if (isProd && !supabaseConfigured && !accessToken) {
    return {
      authenticated: false,
      user: null,
      authMode: "none",
      error: "Server authentication is not configured",
    };
  }

  if (provided) {
    // 1. Non-production signed test token
    if (!isProd && testSecret && bearer) {
      const payload = verifyHs256Jwt(bearer, testSecret);
      if (payload) {
        return {
          authenticated: true,
          user: {
            id: String(payload.sub || payload.id || "test-user"),
            email: String(payload.email || "test@space.local"),
            role: String(payload.role || "engineer"),
          },
          authMode: "test-token",
        };
      }
    }

    // 2. Supabase JWT (local HS256 secret or Supabase Auth user endpoint)
    if (bearer && supabaseJwtSecret) {
      const payload = verifyHs256Jwt(bearer, supabaseJwtSecret);
      if (payload && payload.sub) {
        return {
          authenticated: true,
          user: {
            id: String(payload.sub),
            email: String(payload.email || ""),
            role: String(payload.app_metadata?.role || "engineer"),
          },
          authMode: "supabase-jwt",
        };
      }
    }

    if (bearer && process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_ANON_KEY?.trim()) {
      try {
        const resp = await fetch(`${process.env.SUPABASE_URL.replace(/\/+$/, "")}/auth/v1/user`, {
          headers: {
            apikey: process.env.SUPABASE_ANON_KEY.trim(),
            Authorization: `Bearer ${bearer}`,
          },
        });
        if (resp.ok) {
          const userData = await resp.json();
          if (userData?.id) {
            return {
              authenticated: true,
              user: {
                id: String(userData.id),
                email: String(userData.email || ""),
                role: String(userData.app_metadata?.role || "engineer"),
              },
              authMode: "supabase-jwt",
            };
          }
        }
      } catch {
        // Fall through to access token check / failure
      }
    }

    // 3. Shared SPACEBORN_ACCESS_TOKEN
    if (accessToken && provided.length === accessToken.length) {
      if (crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(accessToken))) {
        return {
          authenticated: true,
          user: { ...DEFAULT_DEV_USER, email: "token@space.local" },
          authMode: "access-token",
        };
      }
    }

    return {
      authenticated: false,
      user: null,
      authMode: "none",
      error: "Invalid authentication credentials",
    };
  }

  // No token provided
  if (isProd) {
    return {
      authenticated: false,
      user: null,
      authMode: "none",
      error: "Authentication required",
    };
  }

  if (process.env.SPACE_ALLOW_LOCAL_DEV_AUTH !== "0") {
    return {
      authenticated: true,
      user: { ...DEFAULT_DEV_USER },
      authMode: "local-dev",
    };
  }

  return {
    authenticated: false,
    user: null,
    authMode: "none",
    error: "Authentication required",
  };
}

export async function requireOrgRole(authCtx, orgId, allowedRoles, store) {
  if (!authCtx?.authenticated || !authCtx.user) {
    return {
      ok: false,
      status: 401,
      error: authCtx?.error || "Authentication required",
    };
  }

  const allowed = Array.isArray(allowedRoles) && allowedRoles.length > 0
    ? allowedRoles
    : ["owner", "admin", "engineer", "viewer"];

  const targetOrgId = orgId || DEFAULT_ORG_ID;
  let effectiveRole = null;

  if (store && typeof store.listOrgMembers === "function") {
    try {
      const members = await store.listOrgMembers(targetOrgId);
      const found = members.find(
        (m) => m.user_id === authCtx.user.id || m.userId === authCtx.user.id
      );
      if (found) {
        effectiveRole = found.role;
      } else if (typeof store.getOrg === "function") {
        const org = await store.getOrg(targetOrgId);
        if (org && (org.owner_id === authCtx.user.id || org.ownerId === authCtx.user.id)) {
          effectiveRole = "owner";
        }
      }
    } catch {
      // ignore lookup failure, fall through
    }
  }

  if (!effectiveRole) {
    if (
      authCtx.authMode === "local-dev" ||
      authCtx.authMode === "access-token" ||
      (authCtx.authMode === "test-token" && targetOrgId === DEFAULT_ORG_ID)
    ) {
      effectiveRole = authCtx.user.role || "viewer";
    }
  }

  if (!effectiveRole || !allowed.includes(effectiveRole)) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: requires role [${allowed.join(", ")}] (current: ${effectiveRole || "none"})`,
    };
  }

  return { ok: true, role: effectiveRole };
}

export async function authorizeProjectAccess(authCtx, project, allowedRoles, store) {
  if (!authCtx?.authenticated || !authCtx.user) {
    return {
      ok: false,
      status: 401,
      error: authCtx?.error || "Authentication required",
    };
  }

  if (!project) {
    return {
      ok: false,
      status: 404,
      error: "Project not found",
    };
  }

  const allowed = Array.isArray(allowedRoles) && allowedRoles.length > 0
    ? allowedRoles
    : ["owner", "admin", "engineer", "viewer"];

  if (project.owner_id === authCtx.user.id || project.ownerId === authCtx.user.id) {
    return { ok: true, role: "owner" };
  }

  if (allowed.includes("viewer") && project.visibility === "public") {
    return { ok: true, role: "viewer" };
  }

  if (project.org_id) {
    return requireOrgRole(authCtx, project.org_id, allowed, store);
  }

  return {
    ok: false,
    status: 403,
    error: "Forbidden: private project belongs to another user",
  };
}

export function validateWorkerArgs(tool, args = []) {
  if (!WORKER_ALLOWED_TOOLS.has(tool)) {
    throw new Error(`Unsupported or disallowed worker tool: ${String(tool)}`);
  }
  if (!Array.isArray(args)) {
    throw new Error("Worker args must be an array.");
  }
  if (args.length > 48) {
    throw new Error("Too many worker arguments.");
  }

  const sanitized = [];
  for (const raw of args) {
    const arg = String(raw);
    if (!arg || arg.length > 256) {
      throw new Error("Invalid worker argument.");
    }
    for (const bad of WORKER_FORBIDDEN_PATTERNS) {
      if (bad.test(arg)) {
        throw new Error(`Forbidden worker argument rejected: ${arg}`);
      }
    }
    if (arg.startsWith("-")) {
      const ok = WORKER_SAFE_FLAG_PATTERNS.some((re) => re.test(arg));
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

export function validateStdioMcpCommand(command, args = [], authCtx = null) {
  if (process.env.SPACE_ALLOW_LOCAL_STDIO_MCP !== "1") {
    throw new Error("Local stdio MCP servers are disabled (SPACE_ALLOW_LOCAL_STDIO_MCP=1 required).");
  }
  if (authCtx && !["owner", "admin"].includes(authCtx.user?.role)) {
    throw new Error("Local stdio MCP commands require admin or owner role.");
  }

  const bin = String(command || "").trim();
  if (!STDIO_MCP_ALLOWED_BINS.has(bin)) {
    throw new Error(`Disallowed stdio MCP command "${bin}". Allowed: npx, uvx, node, python3.`);
  }

  if (!Array.isArray(args)) {
    throw new Error("Stdio MCP args must be an array.");
  }

  const blockedFlags = new Set(["-e", "--eval", "-c", "-i", "--interactive", "-p", "--print"]);
  const sanitized = [];
  for (const raw of args) {
    const arg = String(raw);
    if (!arg || arg.length > 256) {
      throw new Error("Invalid stdio MCP argument.");
    }
    if (blockedFlags.has(arg) || /[;|&$`><\r\n\0]/.test(arg)) {
      throw new Error(`Forbidden stdio MCP argument rejected: ${arg}`);
    }
    sanitized.push(arg);
  }

  return { command: bin, args: sanitized };
}
