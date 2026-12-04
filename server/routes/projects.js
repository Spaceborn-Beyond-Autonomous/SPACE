import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  authenticateRequest,
  authorizeProjectAccess,
  getJsonBody,
  requireOrgRole,
  resolveSandboxPath,
  sendJsonCors,
} from "../lib/security.js";
import defaultStore, { DEFAULT_ORG_ID, DEFAULT_PROJECT_ID, DEFAULT_USER_ID } from "../lib/supabaseAdmin.js";

export const DEFAULT_WORKSPACE_SLUG = "default-workspace";

export const STARTER_FILES = [
  {
    id: "file-c-telemetry",
    name: "telemetry_ringbuf.c",
    path: "src/telemetry_ringbuf.c",
    language: "c",
    content: `#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

#define TELEM_MAX_TAG 32

typedef struct {
    uint32_t seq_id;
    float    thruster_temp_c;
    char     subsystem_tag[TELEM_MAX_TAG];
} SpacebornPacket;

SpacebornPacket* create_packet(uint32_t seq, const char* tag, const char* temp_str) {
    SpacebornPacket* pkt = (SpacebornPacket*)malloc(sizeof(SpacebornPacket));
    pkt->seq_id = seq;
    pkt->thruster_temp_c = (float)atoi(temp_str);
    strcpy(pkt->subsystem_tag, tag);
    return pkt;
}

int format_frame(char* out_buf, const SpacebornPacket* pkt) {
    return sprintf(out_buf, "SEQ=%u TAG=%s TEMP=%.2f",
                   pkt->seq_id, pkt->subsystem_tag, pkt->thruster_temp_c);
}
`,
  },
  {
    id: "file-cpp-flightbus",
    name: "flight_bus.hpp",
    path: "src/flight_bus.hpp",
    language: "cpp",
    content: `#pragma once
#include <cstdint>
#include <cstddef>
#include <cstring>

using namespace std;

namespace spaceborn::avionics {

struct TelemetryFrame {
    uint32_t magic;
    uint16_t channel_id;
    uint8_t  payload[64];
};

class BusDispatcher {
public:
    BusDispatcher() : scratch_(new uint8_t[256]) {}
    ~BusDispatcher() { delete[] scratch_; }

    bool dispatchRaw(const uint8_t* buffer, size_t len) {
        if (buffer == NULL || len < sizeof(TelemetryFrame)) {
            return false;
        }
        const uint32_t header = (uint32_t)buffer[0];
        if (header == 0x53U) {
            std::memcpy(scratch_, buffer, len > 256 ? 256 : len);
            return true;
        }
        return false;
    }

private:
    uint8_t* scratch_;
};

} // namespace spaceborn::avionics
`,
  },
  {
    id: "file-rust-kalman",
    name: "attitude_kf.rs",
    path: "src/attitude_kf.rs",
    language: "rust",
    content: `use core::slice;

#[repr(C)]
pub struct ImuSample {
    pub timestamp_us: u64,
    pub gyro_rad_s: [f32; 3],
}

pub struct AttitudeFilter {
    pub pitch_rad: f32,
    pub roll_rad: f32,
}

impl AttitudeFilter {
    pub fn integrate_from_c_ffi(&mut self, ptr: *const ImuSample, count: usize, dt_s: f32) -> Result<usize, &'static str> {
        if ptr.is_null() || count == 0 {
            return Err("empty IMU batch");
        }

        let samples = unsafe {
            slice::from_raw_parts(ptr, count)
        };

        let first = samples.first().unwrap();
        self.pitch_rad += first.gyro_rad_s[0] * dt_s;
        self.roll_rad += first.gyro_rad_s[1] * dt_s;
        Ok(samples.len())
    }
}
`,
  },
  {
    id: "file-fullstack-api",
    name: "space_endpoint.ts",
    path: "api/space_endpoint.ts",
    language: "fullstack",
    content: `// Unified Frontend + Backend Full-Stack Endpoint (Vercel Ready)
export interface TelemetryPayload {
  unitId: string;
  language: "c" | "cpp" | "rust" | "rtl";
  temperatureC: number;
}

export async function handleTelemetryPost(payload: TelemetryPayload): Promise<{ ok: boolean; status: string }> {
  if (!payload.unitId || Number.isNaN(payload.temperatureC)) {
    return { ok: false, status: "invalid-telemetry" };
  }
  return { ok: true, status: \`accepted:\${payload.unitId}:\${payload.language}\` };
}
`,
  },
  {
    id: "file-rtl-alu",
    name: "space_telemetry_alu.sv",
    path: "rtl/space_telemetry_alu.sv",
    language: "rtl",
    content: `// Space Silicon Track: SystemVerilog Telemetry Accelerator (RTL -> Sim -> GDSII)
module space_telemetry_alu (
    input  logic        clk,
    input  logic        rst_n,
    input  logic        valid_in,
    input  logic [15:0] sample_a,
    input  logic [15:0] sample_b,
    output logic [15:0] sum_out,
    output logic        valid_out
);

    always_ff @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            sum_out   = 16'h0000;
            valid_out <= 1'b0;
        end else if (valid_in) begin
            sum_out   <= sample_a + sample_b;
            valid_out <= 1'b1;
        end else begin
            valid_out <= 1'b0;
        end
    end

endmodule
`,
  },
];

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

function validateSafeProjectId(rawId) {
  const clean = String(rawId || "").trim();
  if (!clean || clean.includes("\0") || clean.includes("/") || clean.includes("\\") || clean.includes("..")) {
    throw new Error("Invalid project identifier.");
  }
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(clean)) {
    throw new Error("Project identifier must contain only alphanumeric, underscore, or hyphen characters.");
  }
  return clean;
}

export function inferLanguageFromPath(filePath) {
  const lower = String(filePath || "").toLowerCase();
  if (lower.endsWith(".c") || lower.endsWith(".h")) return "c";
  if (lower.endsWith(".cpp") || lower.endsWith(".hpp") || lower.endsWith(".cc") || lower.endsWith(".cxx")) return "cpp";
  if (lower.endsWith(".rs")) return "rust";
  if (lower.endsWith(".sv") || lower.endsWith(".v") || lower.endsWith(".vh")) return "rtl";
  if (lower.endsWith(".ts") || lower.endsWith(".tsx") || lower.endsWith(".js") || lower.endsWith(".jsx")) return "fullstack";
  if (lower.endsWith(".urdf") || lower.endsWith(".xacro") || lower.endsWith(".xml")) return "xml";
  if (lower.endsWith(".kicad_sch")) return "kicad_sch";
  if (lower.endsWith(".kicad_pcb")) return "kicad_pcb";
  if (lower.endsWith(".cir") || lower.endsWith(".sp") || lower.endsWith(".spice")) return "spice";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return "yaml";
  if (lower.endsWith(".md")) return "markdown";
  return "plaintext";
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

async function readBodyOrRespond(req, res) {
  try {
    return { ok: true, body: await getJsonBody(req) };
  } catch (err) {
    const status = err?.statusCode === 413 ? 413 : 400;
    const message =
      status === 413
        ? "Payload too large"
        : `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`;
    sendJsonCors(res, status, { error: message }, req);
    return { ok: false, body: null };
  }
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

export async function resolveProjectByIdOrSlug(store, rawId, authCtx = null, effectiveOrgId = null) {
  const clean = validateSafeProjectId(rawId);
  if (clean === DEFAULT_WORKSPACE_SLUG) {
    const userId = authCtx?.user?.id;
    const list = await store.listProjects(userId);
    let project =
      list.find(
        (p) =>
          p.slug === DEFAULT_WORKSPACE_SLUG &&
          (effectiveOrgId ? p.org_id === effectiveOrgId : userId ? p.owner_id === userId : false)
      ) || null;
    if (
      !project &&
      (effectiveOrgId === DEFAULT_ORG_ID || (!effectiveOrgId && userId === DEFAULT_USER_ID))
    ) {
      const candidate = await store.getProject(DEFAULT_PROJECT_ID);
      if (candidate && (!effectiveOrgId || candidate.org_id === effectiveOrgId)) {
        project = candidate;
      }
    }
    return project;
  }
  return await store.getProject(clean);
}

export async function ensureDefaultWorkspace(store, userId, options = {}) {
  const seedFiles = Array.isArray(options.files) && options.files.length > 0
    ? options.files
    : STARTER_FILES;

  const resolvedOrgId = options.orgId !== undefined ? options.orgId : DEFAULT_ORG_ID;
  const lookupAuth = options.authCtx || (userId ? { user: { id: userId } } : null);
  let project = await resolveProjectByIdOrSlug(
    store,
    options.projectId || DEFAULT_WORKSPACE_SLUG,
    lookupAuth,
    resolvedOrgId
  );
  if (!project) {
    let targetId;
    if (options.projectId && options.projectId !== DEFAULT_WORKSPACE_SLUG) {
      targetId = validateSafeProjectId(options.projectId);
    } else if (resolvedOrgId === DEFAULT_ORG_ID) {
      const existingDefault = await store.getProject(DEFAULT_PROJECT_ID);
      if (
        !existingDefault ||
        (existingDefault.org_id === DEFAULT_ORG_ID && existingDefault.owner_id === userId)
      ) {
        targetId = DEFAULT_PROJECT_ID;
      } else {
        targetId = crypto.randomUUID();
      }
    } else {
      targetId = crypto.randomUUID();
    }
    project = await store.createProject({
      id: targetId,
      org_id: resolvedOrgId,
      owner_id: userId,
      name: options.name || "Default Workspace",
      slug: options.projectId === DEFAULT_WORKSPACE_SLUG || !options.projectId ? DEFAULT_WORKSPACE_SLUG : undefined,
      track: options.track || "c",
      description: options.description || "SPACE multi-language systems, silicon & full-stack workspace",
      visibility: "private",
    });
  }

  const existingFiles = await store.listProjectFiles(project.id);
  const existingMap = new Map(existingFiles.map((f) => [f.path, f]));
  const projectDir = store.getProjectWorkspaceDir(project.id);
  const overwrite = Boolean(options.overwrite);
  const validatedSeeds = [];

  for (const f of seedFiles) {
    const relPath = String(f.path || f.name || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!relPath) continue;
    const resolved = resolveSandboxPath(projectDir, relPath);
    const cleanRel = path.relative(projectDir, resolved).replace(/\\/g, "/");
    if (!cleanRel) {
      throw new Error("File path must not resolve to workspace root.");
    }
    validatedSeeds.push({
      path: cleanRel,
      language: f.language || inferLanguageFromPath(cleanRel),
      content: String(f.content ?? ""),
    });
  }

  const savedFiles = [];
  for (const f of validatedSeeds) {
    if (!overwrite && existingMap.has(f.path)) {
      savedFiles.push(existingMap.get(f.path));
      continue;
    }
    const saved = await store.upsertProjectFile(project.id, {
      path: f.path,
      language: f.language,
      content: f.content,
      orgId: project.org_id,
      updated_by: userId,
    });
    savedFiles.push(saved);
  }

  const finalFiles = await store.listProjectFiles(project.id);
  return { project, files: finalFiles, seededCount: savedFiles.length };
}

function readFsFallbackFile(projectDir, relPath) {
  const fsPath = resolveSandboxPath(projectDir, relPath);
  if (!fs.existsSync(fsPath) || !fs.statSync(fsPath).isFile()) {
    return null;
  }
  const content = fs.readFileSync(fsPath, "utf8");
  const stat = fs.statSync(fsPath);
  return {
    path: relPath,
    language: inferLanguageFromPath(relPath),
    content,
    size_bytes: Buffer.byteLength(content, "utf8"),
    sha256: crypto.createHash("sha256").update(content, "utf8").digest("hex"),
    updated_at: stat.mtime.toISOString(),
  };
}

export async function handleProjectsRoute(req, res, pathnameOrCtx, urlArg, authCtxArg, storeArg) {
  const { pathname, url, authCtx: providedAuth, store } = parseRouteArgs(
    req,
    pathnameOrCtx,
    urlArg,
    authCtxArg,
    storeArg
  );

  if (!pathname.startsWith("/api/projects")) {
    return false;
  }

  const authCtx = providedAuth || (await authenticateRequest(req));
  if (!authCtx.authenticated || !authCtx.user) {
    sendJsonCors(res, 401, { error: authCtx.error || "Authentication required" }, req);
    return true;
  }

  const method = (req.method || "GET").toUpperCase();
  const rawHeaderOrgId = String(req.headers?.["x-space-org"] || "").trim();

  // POST /api/projects/hydrate
  if (method === "POST" && pathname === "/api/projects/hydrate") {
    const bodyRes = await readBodyOrRespond(req, res);
    if (!bodyRes.ok) return true;
    const body = bodyRes.body;

    const explicitBodyOrgId = body.orgId || body.org_id ? String(body.orgId || body.org_id).trim() : "";
    let orgId;
    try {
      orgId = await resolveEffectiveOrgId(authCtx, explicitBodyOrgId || rawHeaderOrgId, store);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin", "engineer"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    try {
      const targetProjectRef = body.projectId || body.project_id || DEFAULT_WORKSPACE_SLUG;
      validateSafeProjectId(targetProjectRef);
      const existing = await resolveProjectByIdOrSlug(store, targetProjectRef, authCtx, orgId);
      if (existing) {
        const access = await authorizeProjectAccess(authCtx, existing, ["owner", "admin", "engineer"], store);
        if (!access.ok) {
          sendJsonCors(res, access.status, { error: access.error }, req);
          return true;
        }
        const specifiedOrgId = explicitBodyOrgId || rawHeaderOrgId;
        if (specifiedOrgId && existing.org_id && existing.org_id !== specifiedOrgId) {
          sendJsonCors(res, 403, { error: "Forbidden: cannot hydrate a project belonging to another organization." }, req);
          return true;
        }
      }

      const result = await ensureDefaultWorkspace(store, authCtx.user.id, {
        projectId: body.projectId || body.project_id,
        orgId,
        authCtx,
        name: body.name,
        track: body.track,
        files: body.files,
        overwrite: Boolean(body.overwrite),
      });
      sendJsonCors(res, 200, { hydrated: true, ...result }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // GET /api/projects
  if (method === "GET" && pathname === "/api/projects") {
    try {
      const effectiveOrgId = await resolveEffectiveOrgId(authCtx, rawHeaderOrgId, store);
      let rbacRole = authCtx.user.role || "viewer";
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
        rbacRole = rbac.role;
      }

      let projects = await store.listProjects(authCtx.user.id);
      const hasOrgProjects = effectiveOrgId
        ? projects.some((p) => p.org_id === effectiveOrgId)
        : projects.length > 0;
      if (
        !hasOrgProjects &&
        url.searchParams.get("hydrate") === "1" &&
        ["owner", "admin", "engineer"].includes(rbacRole) &&
        effectiveOrgId
      ) {
        await ensureDefaultWorkspace(store, authCtx.user.id, { orgId: effectiveOrgId, authCtx });
        projects = await store.listProjects(authCtx.user.id);
      }
      sendJsonCors(res, 200, { projects }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // POST /api/projects
  if (method === "POST" && pathname === "/api/projects") {
    const bodyRes = await readBodyOrRespond(req, res);
    if (!bodyRes.ok) return true;
    const body = bodyRes.body;

    let orgId;
    try {
      orgId = await resolveEffectiveOrgId(authCtx, body.orgId || body.org_id || rawHeaderOrgId, store);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin", "engineer"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    const name = String(body.name || "").trim();
    if (!name) {
      sendJsonCors(res, 400, { error: "Project name is required." }, req);
      return true;
    }

    try {
      const id = body.id ? validateSafeProjectId(body.id) : undefined;
      const validatedFiles = [];
      if (Array.isArray(body.files)) {
        const scratchBase = os.tmpdir();
        for (const f of body.files) {
          const relPath = String(f.path || f.name || "").replace(/\\/g, "/").replace(/^\/+/, "");
          const resolved = resolveSandboxPath(scratchBase, relPath);
          const cleanRel = path.relative(scratchBase, resolved).replace(/\\/g, "/");
          if (!cleanRel) {
            throw new Error("File path must not resolve to workspace root.");
          }
          validatedFiles.push({
            path: cleanRel,
            language: f.language || inferLanguageFromPath(cleanRel),
            content: String(f.content ?? ""),
          });
        }
      }

      const project = await store.createProject({
        id,
        org_id: orgId,
        owner_id: authCtx.user.id,
        name,
        slug: body.slug,
        track: body.track || "c",
        description: body.description || "",
        visibility: body.visibility || "private",
      });

      const createdFiles = [];
      if (validatedFiles.length > 0) {
        for (const f of validatedFiles) {
          const saved = await store.upsertProjectFile(project.id, {
            path: f.path,
            language: f.language,
            content: f.content,
            orgId: project.org_id,
            updated_by: authCtx.user.id,
          });
          createdFiles.push(saved);
        }
      }

      sendJsonCors(res, 201, { project, files: createdFiles }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // Match /api/projects/:id...
  const match = pathname.match(/^\/api\/projects\/([^/]+)(\/.*)?$/);
  if (!match) {
    return false;
  }

  let rawProjectId;
  try {
    rawProjectId = decodeURIComponent(match[1]);
    validateSafeProjectId(rawProjectId);
  } catch (err) {
    sendJsonCors(res, 400, { error: err instanceof Error ? err.message : "Invalid project ID" }, req);
    return true;
  }

  const subPath = match[2] || "";
  // Let git routes handle /api/projects/:id/git/*
  if (subPath === "/git" || subPath.startsWith("/git/")) {
    return false;
  }

  let project = null;
  try {
    const effectiveOrgId = await resolveEffectiveOrgId(authCtx, rawHeaderOrgId, store);
    project = await resolveProjectByIdOrSlug(store, rawProjectId, authCtx, effectiveOrgId);
    if (!project && rawProjectId === DEFAULT_WORKSPACE_SLUG && method === "GET" && subPath === "") {
      if (effectiveOrgId) {
        const seedRbac = await requireOrgRole(authCtx, effectiveOrgId, ["owner", "admin", "engineer"], store);
        if (seedRbac.ok) {
          const seeded = await ensureDefaultWorkspace(store, authCtx.user.id, { orgId: effectiveOrgId, authCtx });
          project = seeded.project;
        }
      }
    }
  } catch (err) {
    sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    return true;
  }

  if (!project) {
    sendJsonCors(res, 404, { error: `Project not found: ${rawProjectId}` }, req);
    return true;
  }

  // GET /api/projects/:id
  if (method === "GET" && subPath === "") {
    const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer", "viewer"], store);
    if (!access.ok) {
      sendJsonCors(res, access.status, { error: access.error }, req);
      return true;
    }
    try {
      const files = await store.listProjectFiles(project.id);
      sendJsonCors(res, 200, { project, files }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // DELETE /api/projects/:id
  if (method === "DELETE" && subPath === "") {
    const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer"], store);
    if (!access.ok) {
      sendJsonCors(res, access.status, { error: access.error }, req);
      return true;
    }
    try {
      const deleted = await store.deleteProject(project.id);
      sendJsonCors(res, 200, { deleted, id: project.id }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // /api/projects/:id/files
  if (subPath === "/files") {
    let projectDir;
    try {
      projectDir = store.getProjectWorkspaceDir(project.id);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    if (method === "GET") {
      const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer", "viewer"], store);
      if (!access.ok) {
        sendJsonCors(res, access.status, { error: access.error }, req);
        return true;
      }
      const reqPath = url.searchParams.get("path");
      if (reqPath !== null) {
        let cleanRel;
        try {
          const resolved = resolveSandboxPath(projectDir, reqPath);
          cleanRel = path.relative(projectDir, resolved).replace(/\\/g, "/");
        } catch (err) {
          sendJsonCors(res, 400, { error: err instanceof Error ? err.message : String(err) }, req);
          return true;
        }
        try {
          const files = await store.listProjectFiles(project.id);
          let file = files.find((f) => f.path === cleanRel) || null;
          if (!file) {
            const fsFile = readFsFallbackFile(projectDir, cleanRel);
            if (fsFile) {
              file = { project_id: project.id, ...fsFile };
            }
          }
          if (!file) {
            sendJsonCors(res, 404, { error: `File not found: ${cleanRel}` }, req);
            return true;
          }
          sendJsonCors(res, 200, { file }, req);
        } catch (err) {
          sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
        }
        return true;
      }

      try {
        const files = await store.listProjectFiles(project.id);
        sendJsonCors(res, 200, { projectId: project.id, files }, req);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }

    if (method === "PUT") {
      const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer"], store);
      if (!access.ok) {
        sendJsonCors(res, access.status, { error: access.error }, req);
        return true;
      }

      const bodyRes = await readBodyOrRespond(req, res);
      if (!bodyRes.ok) return true;
      const body = bodyRes.body;

      const items = Array.isArray(body.files)
        ? body.files
        : [{ path: body.path || body.name, content: body.content, language: body.language }];

      if (items.length === 0 || !items[0]?.path) {
        sendJsonCors(res, 400, { error: "File path is required." }, req);
        return true;
      }

      try {
        const validatedItems = [];
        for (const item of items) {
          const rawPath = String(item.path || "");
          const resolved = resolveSandboxPath(projectDir, rawPath);
          const cleanRel = path.relative(projectDir, resolved).replace(/\\/g, "/");
          if (!cleanRel) {
            throw new Error("File path must not resolve to workspace root.");
          }
          validatedItems.push({
            path: cleanRel,
            language: item.language || inferLanguageFromPath(cleanRel),
            content: String(item.content ?? ""),
          });
        }

        const savedList = [];
        for (const item of validatedItems) {
          const saved = await store.upsertProjectFile(project.id, {
            path: item.path,
            language: item.language,
            content: item.content,
            orgId: project.org_id,
            updated_by: authCtx.user.id,
          });
          savedList.push(saved);
        }

        if (Array.isArray(body.files)) {
          sendJsonCors(res, 200, { files: savedList }, req);
        } else {
          sendJsonCors(res, 200, { file: savedList[0] }, req);
        }
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }

    if (method === "DELETE") {
      const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer"], store);
      if (!access.ok) {
        sendJsonCors(res, access.status, { error: access.error }, req);
        return true;
      }
      let targetPath = url.searchParams.get("path");
      if (!targetPath) {
        try {
          const body = await getJsonBody(req);
          targetPath = body.path || null;
        } catch (err) {
          if (err?.statusCode === 413) {
            sendJsonCors(res, 413, { error: "Payload too large" }, req);
            return true;
          }
          targetPath = null;
        }
      }
      if (!targetPath) {
        sendJsonCors(res, 400, { error: "File path query parameter is required." }, req);
        return true;
      }

      try {
        const resolved = resolveSandboxPath(projectDir, targetPath);
        const cleanRel = path.relative(projectDir, resolved).replace(/\\/g, "/");
        const deleted = await store.deleteProjectFile(project.id, cleanRel);
        if (!deleted) {
          sendJsonCors(res, 404, { error: `File not found: ${cleanRel}` }, req);
          return true;
        }
        sendJsonCors(res, 200, { deleted: true, path: cleanRel }, req);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }
  }

  // /api/projects/:id/snapshots
  if (subPath === "/snapshots") {
    if (method === "GET") {
      const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer", "viewer"], store);
      if (!access.ok) {
        sendJsonCors(res, access.status, { error: access.error }, req);
        return true;
      }
      try {
        const snapshots = await store.listSnapshots(project.id);
        sendJsonCors(res, 200, { projectId: project.id, snapshots }, req);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }

    if (method === "POST") {
      const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer"], store);
      if (!access.ok) {
        sendJsonCors(res, access.status, { error: access.error }, req);
        return true;
      }
      const bodyRes = await readBodyOrRespond(req, res);
      if (!bodyRes.ok) return true;
      const body = bodyRes.body;

      try {
        const snapshot = await store.createSnapshot(project.id, {
          label: body.label || `Snapshot ${new Date().toISOString()}`,
          git_commit: body.gitCommit || body.git_commit || null,
          created_by: authCtx.user.id,
        });
        sendJsonCors(res, 201, { snapshot }, req);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }
  }

  // POST /api/projects/:id/snapshots/:snapId/restore
  const snapRestoreMatch = subPath.match(/^\/snapshots\/([^/]+)\/restore$/);
  if (method === "POST" && snapRestoreMatch) {
    const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer"], store);
    if (!access.ok) {
      sendJsonCors(res, access.status, { error: access.error }, req);
      return true;
    }
    const snapId = decodeURIComponent(snapRestoreMatch[1]);
    let snapshot;
    try {
      const snapshots = await store.listSnapshots(project.id);
      snapshot = snapshots.find((s) => s.id === snapId);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }
    if (!snapshot) {
      sendJsonCors(res, 404, { error: `Snapshot not found: ${snapId}` }, req);
      return true;
    }

    let projectDir;
    try {
      projectDir = store.getProjectWorkspaceDir(project.id);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    const manifest = Array.isArray(snapshot.manifest) ? snapshot.manifest : [];
    const manifestPaths = new Set();
    const validatedEntries = [];

    try {
      for (const entry of manifest) {
        const rawEntryPath = String(entry?.path || "");
        const resolved = resolveSandboxPath(projectDir, rawEntryPath);
        const cleanRel = path.relative(projectDir, resolved).replace(/\\/g, "/");
        if (!cleanRel) {
          throw new Error("Snapshot manifest entry must not resolve to workspace root.");
        }
        manifestPaths.add(cleanRel);
        validatedEntries.push({
          path: cleanRel,
          language: entry.language || inferLanguageFromPath(cleanRel),
          content: String(entry.content ?? ""),
        });
      }

      // Upsert all manifest files first before deleting post-snapshot files
      const restoredFiles = [];
      for (const item of validatedEntries) {
        const saved = await store.upsertProjectFile(project.id, {
          path: item.path,
          language: item.language,
          content: item.content,
          orgId: project.org_id,
          updated_by: authCtx.user.id,
        });
        restoredFiles.push(saved);
      }

      // Remove files added after snapshot so restore matches snapshot state
      const currentFiles = await store.listProjectFiles(project.id);
      for (const cur of currentFiles) {
        if (!manifestPaths.has(cur.path)) {
          await store.deleteProjectFile(project.id, cur.path);
        }
      }

      sendJsonCors(
        res,
        200,
        {
          restored: true,
          snapshotId: snapshot.id,
          projectId: project.id,
          fileCount: restoredFiles.length,
          files: restoredFiles,
        },
        req
      );
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  return false;
}
