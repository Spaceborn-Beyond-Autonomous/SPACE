import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveSandboxPath } from "./security.js";

export const DEFAULT_USER_ID = "00000000-0000-4000-8000-000000000001";
export const DEFAULT_ORG_ID = "00000000-0000-4000-8000-000000000010";
export const DEFAULT_PROJECT_ID = "00000000-0000-4000-8000-000000000100";

function canonicalManifestDigest(manifest) {
  return crypto.createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
}

function makeBuiltinExtension(id, name, version, category, description, permissions) {
  const manifest = {
    id,
    name,
    version,
    category,
    description,
    author: "Spaceborn ANSA",
    permissions,
    entrypoint: `builtin://${id}`,
  };
  return {
    id,
    name,
    version,
    category,
    description,
    author: "Spaceborn ANSA",
    permissions,
    sha256: canonicalManifestDigest(manifest),
    manifest,
    builtin: true,
    created_at: "2026-12-03T00:00:00.000Z",
  };
}

export const BUILTIN_EXTENSIONS = [
  makeBuiltinExtension("ext-misra", "MISRA-C / CERT-C", "1.0.0", "Systems", "Bounds & pointer static rules for bare-metal C", ["diagnostics:read", "editor:markers"]),
  makeBuiltinExtension("ext-cpp", "C++20 Core Tidy", "1.0.0", "Systems", "RAII & std::span static rules for modern C++", ["diagnostics:read", "editor:markers"]),
  makeBuiltinExtension("ext-rust", "Rust Soundness", "1.0.0", "Systems", "Clippy & // SAFETY static rules for Rust", ["diagnostics:read", "editor:markers"]),
  makeBuiltinExtension("ext-rtl", "RTL Pre-Synth Lint", "1.0.0", "Silicon", "Static lint + host Verilator/Icarus orchestration", ["eda:lint", "worker:execute"]),
  makeBuiltinExtension("ext-tokens", "Safe Context Compactor", "1.0.0", "AI Bridge", "Non-destructive comment trimming for prompt budgets", ["context:compact"]),
  makeBuiltinExtension("ext-vibe", "Cross-AI Vibe Bridge", "1.0.0", "AI Bridge", "Portable handoff capsule across AI tools", ["context:export"]),
  makeBuiltinExtension("ext-multi", "Multi-AI Compare", "1.0.0", "AI Bridge", "Parallel provider comparison API", ["llm:compare"]),
  makeBuiltinExtension("ext-fullstack", "Vercel Full-Stack", "1.0.0", "Full-Stack", "Frontend + Serverless /api deployment integration", ["deploy:vercel"]),
  makeBuiltinExtension("ext-mcp", "MCP Protocol Bridge", "1.0.0", "AI Bridge", "Model Context Protocol JSON-RPC tools & resources", ["mcp:rpc", "network:https"]),
  makeBuiltinExtension("ext-a2a", "A2A Agent Interop", "1.0.0", "AI Bridge", "Agent-to-Agent discovery & delegated task execution", ["a2a:tasks", "network:https"]),
  makeBuiltinExtension("ext-lsp", "LSP Language Intelligence", "1.0.0", "Systems", "Language Server Protocol diagnostics, hover, and symbols", ["lsp:bridge"]),
  makeBuiltinExtension("ext-eda-signoff", "Silicon EDA & Physical Signoff", "1.0.0", "Silicon", "Yosys synthesis, OpenLane/OpenROAD physical design & VCD waveforms", ["eda:simulate", "eda:physical"]),
  makeBuiltinExtension("ext-pcb-kicad", "KiCad PCB & SPICE Suite", "1.0.0", "Hardware", "KiCad ERC/DRC/BOM extraction and ngspice simulation", ["pcb:erc", "pcb:spice"]),
  makeBuiltinExtension("ext-robotics-ros2", "ROS 2 & URDF Kinematics", "1.0.0", "Robotics", "URDF kinematic tree validation, ROS 2 scaffold & Gazebo checks", ["robotics:urdf", "robotics:sim"]),
];

function createDefaultDbState() {
  const now = new Date().toISOString();
  return {
    profiles: [
      {
        id: DEFAULT_USER_ID,
        email: "local-dev@space.local",
        display_name: "Local Engineer",
        persona: "student",
        created_at: now,
      },
    ],
    organizations: [
      {
        id: DEFAULT_ORG_ID,
        slug: "personal-workspace",
        name: "Personal Workspace",
        owner_id: DEFAULT_USER_ID,
        deployment_policy: "frontier-cloud",
        created_at: now,
      },
    ],
    org_members: [
      {
        org_id: DEFAULT_ORG_ID,
        user_id: DEFAULT_USER_ID,
        role: "owner",
        email: "local-dev@space.local",
        display_name: "Local Engineer",
        created_at: now,
      },
    ],
    teams: [
      {
        id: "00000000-0000-4000-8000-000000000020",
        org_id: DEFAULT_ORG_ID,
        name: "Systems & Silicon Core",
        description: "Default workspace engineering team",
        members: [DEFAULT_USER_ID],
        created_at: now,
      },
    ],
    projects: [],
    project_files: [],
    project_snapshots: [],
    execution_jobs: [],
    agent_runs: [],
    mcp_servers: [],
    a2a_agents: [],
    a2a_tasks: [],
    eda_artifacts: [],
    extensions_registry: BUILTIN_EXTENSIONS.map((e) => ({ ...e })),
    installed_extensions: BUILTIN_EXTENSIONS.map((e) => ({
      org_id: DEFAULT_ORG_ID,
      extension_id: e.id,
      enabled: true,
      installed_by: DEFAULT_USER_ID,
      installed_at: now,
    })),
    audit_logs: [],
  };
}

function getResolvedDataDir(overrideDir) {
  if (overrideDir) return path.resolve(overrideDir);
  if (process.env.SPACE_DATA_DIR?.trim()) return path.resolve(process.env.SPACE_DATA_DIR.trim());
  return path.resolve(import.meta.dirname, "..", "..", ".space-data");
}

function getResolvedWorkspaceRoot(overrideDir) {
  if (process.env.SPACE_WORKSPACE_ROOT?.trim()) {
    return path.resolve(process.env.SPACE_WORKSPACE_ROOT.trim());
  }
  return path.join(getResolvedDataDir(overrideDir), "projects");
}

function sha256Text(text) {
  return crypto.createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

export function createStore(options = {}) {
  const fixedDataDir = options.dataDir || null;

  function dbFilePath() {
    const dir = getResolvedDataDir(fixedDataDir);
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, "db.json");
  }

  function readLocalDb() {
    const fp = dbFilePath();
    if (!fs.existsSync(fp)) {
      const initial = createDefaultDbState();
      fs.writeFileSync(fp, JSON.stringify(initial, null, 2), "utf8");
      return initial;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
      const defaults = createDefaultDbState();
      for (const key of Object.keys(defaults)) {
        if (!Array.isArray(parsed[key])) {
          parsed[key] = defaults[key];
        }
      }
      // Ensure builtin extensions are always present
      const regIds = new Set(parsed.extensions_registry.map((e) => e.id));
      for (const ext of BUILTIN_EXTENSIONS) {
        if (!regIds.has(ext.id)) {
          parsed.extensions_registry.push({ ...ext });
        }
      }
      return parsed;
    } catch {
      const reset = createDefaultDbState();
      fs.writeFileSync(fp, JSON.stringify(reset, null, 2), "utf8");
      return reset;
    }
  }

  function writeLocalDb(db) {
    const fp = dbFilePath();
    fs.writeFileSync(fp, JSON.stringify(db, null, 2), "utf8");
  }

  function isCloudConfigured() {
    return Boolean(
      process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
    );
  }

  async function supabaseRest(table, method = "GET", { query = "", body = undefined, prefer = "" } = {}) {
    const base = process.env.SUPABASE_URL.replace(/\/+$/, "");
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY.trim();
    const url = `${base}/rest/v1/${table}${query ? `?${query}` : ""}`;
    const headers = {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    };
    if (prefer) headers.Prefer = prefer;
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Supabase REST ${method} ${table} failed (${res.status}): ${errText}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async function supabaseStorageUpload(bucket, objectPath, content) {
    if (!isCloudConfigured()) return null;
    const base = process.env.SUPABASE_URL.replace(/\/+$/, "");
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY.trim();
    const cleanPath = String(objectPath).replace(/^\/+/, "");
    const encodedPath = cleanPath
      .split("/")
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    const url = `${base}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "x-upsert": "true",
        "Content-Type": "application/octet-stream",
      },
      body: typeof content === "string" ? Buffer.from(content, "utf8") : content,
    });
    if (!res.ok) {
      return null;
    }
    return `${bucket}/${cleanPath}`;
  }

  async function verifySupabaseJwt(token) {
    if (!token) return null;
    const url = process.env.SUPABASE_URL?.trim();
    const anon = process.env.SUPABASE_ANON_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (url && anon) {
      try {
        const res = await fetch(`${url.replace(/\/+$/, "")}/auth/v1/user`, {
          headers: { apikey: anon, Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const user = await res.json();
          return user?.id ? user : null;
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  function getProjectWorkspaceDir(projectId) {
    const cleanId = String(projectId ?? "").trim();
    if (
      !cleanId ||
      cleanId === "." ||
      cleanId === ".." ||
      cleanId.includes("/") ||
      cleanId.includes("\\") ||
      cleanId.includes("\0") ||
      !/^[A-Za-z0-9._-]+$/.test(cleanId)
    ) {
      throw new Error("Invalid project identifier for workspace directory.");
    }
    const root = getResolvedWorkspaceRoot(fixedDataDir);
    const dir = resolveSandboxPath(root, cleanId);
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // --- Projects ---
  async function listProjects(userId) {
    if (isCloudConfigured()) {
      if (!userId) {
        return (await supabaseRest("projects", "GET", { query: "order=updated_at.desc" })) || [];
      }
      const [memberships, ownedOrgs] = await Promise.all([
        supabaseRest("org_members", "GET", {
          query: `user_id=eq.${encodeURIComponent(userId)}&select=org_id`,
        }),
        supabaseRest("organizations", "GET", {
          query: `owner_id=eq.${encodeURIComponent(userId)}&select=id`,
        }),
      ]);
      const orgIds = Array.from(
        new Set([
          ...(memberships || []).map((m) => m.org_id).filter(Boolean),
          ...(ownedOrgs || []).map((o) => o.id).filter(Boolean),
        ])
      );
      const clauses = [
        `owner_id.eq.${encodeURIComponent(userId)}`,
        "visibility.eq.public",
      ];
      if (orgIds.length > 0) {
        clauses.push(`org_id.in.(${orgIds.map((id) => encodeURIComponent(id)).join(",")})`);
      }
      return (
        (await supabaseRest("projects", "GET", {
          query: `or=(${clauses.join(",")})&order=updated_at.desc`,
        })) || []
      );
    }
    const db = readLocalDb();
    if (!userId) return db.projects;
    const memberOrgIds = new Set(
      db.org_members.filter((m) => m.user_id === userId).map((m) => m.org_id)
    );
    return db.projects.filter(
      (p) =>
        p.owner_id === userId ||
        (p.org_id && memberOrgIds.has(p.org_id)) ||
        p.visibility === "public"
    );
  }

  async function getProject(id) {
    if (isCloudConfigured()) {
      const rows = await supabaseRest("projects", "GET", {
        query: `id=eq.${encodeURIComponent(id)}&limit=1`,
      });
      return rows?.[0] || null;
    }
    const db = readLocalDb();
    return db.projects.find((p) => p.id === id) || null;
  }

  async function createProject(data) {
    const now = new Date().toISOString();
    const id = data.id || crypto.randomUUID();
    const resolvedOrgId =
      data.org_id !== undefined
        ? data.org_id
        : data.orgId !== undefined
        ? data.orgId
        : DEFAULT_ORG_ID;
    const project = {
      id,
      org_id: resolvedOrgId,
      owner_id: data.owner_id || data.ownerId || DEFAULT_USER_ID,
      name: String(data.name || "Untitled Workspace"),
      slug:
        data.slug ||
        String(data.name || "workspace")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, ""),
      track: data.track || "c",
      description: data.description || "",
      storage_prefix: `${resolvedOrgId || "private"}/${id}`,
      visibility: data.visibility || "private",
      created_at: now,
      updated_at: now,
    };

    getProjectWorkspaceDir(id);

    if (isCloudConfigured()) {
      const rows = await supabaseRest("projects", "POST", {
        body: project,
        prefer: "return=representation",
      });
      return rows?.[0] || project;
    }
    const db = readLocalDb();
    const idx = db.projects.findIndex((p) => p.id === id);
    if (idx >= 0) db.projects[idx] = project;
    else db.projects.unshift(project);
    writeLocalDb(db);
    return project;
  }

  async function deleteProject(id) {
    if (isCloudConfigured()) {
      await supabaseRest("projects", "DELETE", {
        query: `id=eq.${encodeURIComponent(id)}`,
      });
      return true;
    }
    const db = readLocalDb();
    const prevLen = db.projects.length;
    db.projects = db.projects.filter((p) => p.id !== id);
    db.project_files = db.project_files.filter((f) => f.project_id !== id);
    db.project_snapshots = db.project_snapshots.filter((s) => s.project_id !== id);
    writeLocalDb(db);
    try {
      const dir = resolveSandboxPath(getResolvedWorkspaceRoot(fixedDataDir), String(id));
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    return db.projects.length < prevLen;
  }

  // --- Project Files ---
  async function upsertProjectFile(projectId, fileMeta) {
    const cleanRel = String(fileMeta.path || fileMeta.name || "").replace(/\\/g, "/").replace(/^\/+/, "");
    const projectDir = getProjectWorkspaceDir(projectId);
    const fsPath = resolveSandboxPath(projectDir, cleanRel);
    const content = String(fileMeta.content ?? "");
    const sha256 = sha256Text(content);
    const sizeBytes = Buffer.byteLength(content, "utf8");
    const now = new Date().toISOString();

    fs.mkdirSync(path.dirname(fsPath), { recursive: true });
    fs.writeFileSync(fsPath, content, "utf8");

    let resolvedOrgId = fileMeta.orgId !== undefined ? fileMeta.orgId : fileMeta.org_id;
    if (!fileMeta.storage_key && resolvedOrgId === undefined) {
      const proj = await getProject(projectId);
      resolvedOrgId = proj?.org_id ?? null;
    }

    const record = {
      id: fileMeta.id || crypto.randomUUID(),
      project_id: projectId,
      path: cleanRel,
      language: fileMeta.language || "c",
      content,
      size_bytes: sizeBytes,
      sha256,
      storage_key: fileMeta.storage_key || `${resolvedOrgId || "private"}/${projectId}/${cleanRel}`,
      updated_by: fileMeta.updated_by || fileMeta.updatedBy || DEFAULT_USER_ID,
      updated_at: now,
    };

    if (isCloudConfigured()) {
      await supabaseStorageUpload("project-files", record.storage_key, content);
      const rows = await supabaseRest("project_files", "POST", {
        query: "on_conflict=project_id,path",
        body: record,
        prefer: "resolution=merge-duplicates,return=representation",
      });
      return rows?.[0] || record;
    }

    const db = readLocalDb();
    const idx = db.project_files.findIndex(
      (f) => f.project_id === projectId && f.path === cleanRel
    );
    if (idx >= 0) {
      record.id = db.project_files[idx].id;
      db.project_files[idx] = record;
    } else {
      db.project_files.push(record);
    }
    const proj = db.projects.find((p) => p.id === projectId);
    if (proj) proj.updated_at = now;
    writeLocalDb(db);
    return record;
  }

  async function deleteProjectFile(projectId, filePath) {
    const cleanRel = String(filePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
    const projectDir = getProjectWorkspaceDir(projectId);
    const fsPath = resolveSandboxPath(projectDir, cleanRel);
    if (fs.existsSync(fsPath)) {
      fs.rmSync(fsPath, { force: true });
    }

    if (isCloudConfigured()) {
      await supabaseRest("project_files", "DELETE", {
        query: `project_id=eq.${encodeURIComponent(projectId)}&path=eq.${encodeURIComponent(cleanRel)}`,
      });
      return true;
    }

    const db = readLocalDb();
    const prevLen = db.project_files.length;
    db.project_files = db.project_files.filter(
      (f) => !(f.project_id === projectId && f.path === cleanRel)
    );
    writeLocalDb(db);
    return db.project_files.length < prevLen;
  }

  async function listProjectFiles(projectId) {
    if (isCloudConfigured()) {
      return (
        (await supabaseRest("project_files", "GET", {
          query: `project_id=eq.${encodeURIComponent(projectId)}&order=path.asc`,
        })) || []
      );
    }
    const db = readLocalDb();
    return db.project_files
      .filter((f) => f.project_id === projectId)
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  // --- Snapshots ---
  async function createSnapshot(projectId, snap) {
    const files = await listProjectFiles(projectId);
    const manifest =
      snap.manifest ||
      files.map((f) => ({
        path: f.path,
        language: f.language,
        sha256: f.sha256 || sha256Text(f.content || ""),
        size_bytes: f.size_bytes ?? Buffer.byteLength(f.content || "", "utf8"),
        content: f.content ?? "",
      }));

    const record = {
      id: snap.id || crypto.randomUUID(),
      project_id: projectId,
      label: String(snap.label || `Snapshot ${new Date().toISOString()}`),
      git_commit: snap.git_commit || snap.gitCommit || null,
      file_count: manifest.length,
      manifest,
      created_by: snap.created_by || snap.createdBy || DEFAULT_USER_ID,
      created_at: new Date().toISOString(),
    };

    if (isCloudConfigured()) {
      const rows = await supabaseRest("project_snapshots", "POST", {
        body: record,
        prefer: "return=representation",
      });
      return rows?.[0] || record;
    }
    const db = readLocalDb();
    db.project_snapshots.unshift(record);
    writeLocalDb(db);
    return record;
  }

  async function listSnapshots(projectId) {
    if (isCloudConfigured()) {
      return (
        (await supabaseRest("project_snapshots", "GET", {
          query: `project_id=eq.${encodeURIComponent(projectId)}&order=created_at.desc`,
        })) || []
      );
    }
    const db = readLocalDb();
    return db.project_snapshots.filter((s) => s.project_id === projectId);
  }

  // --- Execution Jobs ---
  async function saveJob(job) {
    const now = new Date().toISOString();
    const record = {
      id: job.id || crypto.randomUUID(),
      project_id: job.project_id ?? job.projectId ?? null,
      created_by: job.created_by ?? job.createdBy ?? DEFAULT_USER_ID,
      kind: job.kind || "compile",
      language: job.language || null,
      status: job.status || "queued",
      isolation_mode: job.isolation_mode || job.isolationMode || "isolated-subprocess",
      command: job.command || null,
      exit_code: job.exit_code ?? job.exitCode ?? null,
      stdout: job.stdout ?? "",
      stderr: job.stderr ?? "",
      artifacts: job.artifacts || [],
      duration_ms: job.duration_ms ?? job.durationMs ?? null,
      created_at: job.created_at || now,
      finished_at: job.finished_at ?? null,
    };

    if (isCloudConfigured()) {
      const rows = await supabaseRest("execution_jobs", "POST", {
        query: "on_conflict=id",
        body: record,
        prefer: "resolution=merge-duplicates,return=representation",
      });
      return rows?.[0] || record;
    }

    const db = readLocalDb();
    const idx = db.execution_jobs.findIndex((j) => j.id === record.id);
    if (idx >= 0) db.execution_jobs[idx] = { ...db.execution_jobs[idx], ...record };
    else db.execution_jobs.unshift(record);
    writeLocalDb(db);
    return record;
  }

  async function getJob(id) {
    if (isCloudConfigured()) {
      const rows = await supabaseRest("execution_jobs", "GET", {
        query: `id=eq.${encodeURIComponent(id)}&limit=1`,
      });
      return rows?.[0] || null;
    }
    const db = readLocalDb();
    return db.execution_jobs.find((j) => j.id === id) || null;
  }

  async function listJobs(projectId) {
    if (isCloudConfigured()) {
      const q = projectId
        ? `project_id=eq.${encodeURIComponent(projectId)}&order=created_at.desc`
        : "order=created_at.desc&limit=50";
      return (await supabaseRest("execution_jobs", "GET", { query: q })) || [];
    }
    const db = readLocalDb();
    return projectId
      ? db.execution_jobs.filter((j) => j.project_id === projectId)
      : db.execution_jobs.slice(0, 50);
  }

  // --- Agent Runs ---
  async function saveAgentRun(run) {
    const now = new Date().toISOString();
    const record = {
      id: run.id || crypto.randomUUID(),
      project_id: run.project_id ?? run.projectId ?? null,
      created_by: run.created_by ?? run.createdBy ?? DEFAULT_USER_ID,
      goal: String(run.goal || ""),
      track: String(run.track || "c"),
      status: String(run.status || "completed"),
      stages: run.stages || [],
      verification_receipt: run.verification_receipt ?? run.verificationReceipt ?? null,
      created_at: run.created_at || now,
      finished_at: run.finished_at ?? now,
    };

    if (isCloudConfigured()) {
      const rows = await supabaseRest("agent_runs", "POST", {
        query: "on_conflict=id",
        body: record,
        prefer: "resolution=merge-duplicates,return=representation",
      });
      return rows?.[0] || record;
    }
    const db = readLocalDb();
    const idx = db.agent_runs.findIndex((r) => r.id === record.id);
    if (idx >= 0) db.agent_runs[idx] = { ...db.agent_runs[idx], ...record };
    else db.agent_runs.unshift(record);
    writeLocalDb(db);
    return record;
  }

  async function getAgentRun(id) {
    if (isCloudConfigured()) {
      const rows = await supabaseRest("agent_runs", "GET", {
        query: `id=eq.${encodeURIComponent(id)}&limit=1`,
      });
      return rows?.[0] || null;
    }
    const db = readLocalDb();
    return db.agent_runs.find((r) => r.id === id) || null;
  }

  async function listAgentRuns(projectId) {
    if (isCloudConfigured()) {
      const q = projectId
        ? `project_id=eq.${encodeURIComponent(projectId)}&order=created_at.desc`
        : "order=created_at.desc&limit=50";
      return (await supabaseRest("agent_runs", "GET", { query: q })) || [];
    }
    const db = readLocalDb();
    return projectId
      ? db.agent_runs.filter((r) => r.project_id === projectId)
      : db.agent_runs.slice(0, 50);
  }

  // --- MCP Servers ---
  async function listMcpServers(orgId = DEFAULT_ORG_ID) {
    if (isCloudConfigured()) {
      return (
        (await supabaseRest("mcp_servers", "GET", {
          query: `org_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc`,
        })) || []
      );
    }
    const db = readLocalDb();
    return db.mcp_servers.filter((s) => !orgId || s.org_id === orgId);
  }

  async function saveMcpServer(srv) {
    const record = {
      id: srv.id || crypto.randomUUID(),
      org_id: srv.org_id || srv.orgId || DEFAULT_ORG_ID,
      name: String(srv.name || "Unnamed MCP Server"),
      transport: srv.transport || "http-sse",
      endpoint: srv.endpoint || "",
      enabled: srv.enabled !== false,
      capabilities: srv.capabilities || {},
      created_at: srv.created_at || new Date().toISOString(),
    };
    if (isCloudConfigured()) {
      const rows = await supabaseRest("mcp_servers", "POST", {
        query: "on_conflict=id",
        body: record,
        prefer: "resolution=merge-duplicates,return=representation",
      });
      return rows?.[0] || record;
    }
    const db = readLocalDb();
    const idx = db.mcp_servers.findIndex((s) => s.id === record.id);
    if (idx >= 0) db.mcp_servers[idx] = record;
    else db.mcp_servers.unshift(record);
    writeLocalDb(db);
    return record;
  }

  async function deleteMcpServer(id) {
    if (isCloudConfigured()) {
      await supabaseRest("mcp_servers", "DELETE", { query: `id=eq.${encodeURIComponent(id)}` });
      return true;
    }
    const db = readLocalDb();
    const prev = db.mcp_servers.length;
    db.mcp_servers = db.mcp_servers.filter((s) => s.id !== id);
    writeLocalDb(db);
    return db.mcp_servers.length < prev;
  }

  // --- A2A Agents & Tasks ---
  async function listA2aAgents(orgId = DEFAULT_ORG_ID) {
    if (isCloudConfigured()) {
      return (
        (await supabaseRest("a2a_agents", "GET", {
          query: `org_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc`,
        })) || []
      );
    }
    const db = readLocalDb();
    return db.a2a_agents.filter((a) => !orgId || a.org_id === orgId);
  }

  async function saveA2aAgent(agent) {
    const record = {
      id: agent.id || crypto.randomUUID(),
      org_id: agent.org_id || agent.orgId || DEFAULT_ORG_ID,
      name: String(agent.name || "Remote Agent"),
      card_url: agent.card_url || agent.cardUrl || null,
      agent_card: agent.agent_card || agent.agentCard || {},
      enabled: agent.enabled !== false,
      created_at: agent.created_at || new Date().toISOString(),
    };
    if (isCloudConfigured()) {
      const rows = await supabaseRest("a2a_agents", "POST", {
        query: "on_conflict=id",
        body: record,
        prefer: "resolution=merge-duplicates,return=representation",
      });
      return rows?.[0] || record;
    }
    const db = readLocalDb();
    const idx = db.a2a_agents.findIndex((a) => a.id === record.id);
    if (idx >= 0) db.a2a_agents[idx] = record;
    else db.a2a_agents.unshift(record);
    writeLocalDb(db);
    return record;
  }

  async function saveA2aTask(task) {
    const now = new Date().toISOString();
    const record = {
      id: task.id || crypto.randomUUID(),
      agent_id: task.agent_id ?? task.agentId ?? null,
      project_id: task.project_id ?? task.projectId ?? null,
      status: task.status || "submitted",
      input: task.input || {},
      output: task.output ?? null,
      artifacts: task.artifacts || [],
      created_at: task.created_at || now,
      updated_at: now,
    };
    if (isCloudConfigured()) {
      const rows = await supabaseRest("a2a_tasks", "POST", {
        query: "on_conflict=id",
        body: record,
        prefer: "resolution=merge-duplicates,return=representation",
      });
      return rows?.[0] || record;
    }
    const db = readLocalDb();
    const idx = db.a2a_tasks.findIndex((t) => t.id === record.id);
    if (idx >= 0) db.a2a_tasks[idx] = { ...db.a2a_tasks[idx], ...record };
    else db.a2a_tasks.unshift(record);
    writeLocalDb(db);
    return record;
  }

  async function getA2aTask(id) {
    if (isCloudConfigured()) {
      const rows = await supabaseRest("a2a_tasks", "GET", {
        query: `id=eq.${encodeURIComponent(id)}&limit=1`,
      });
      return rows?.[0] || null;
    }
    const db = readLocalDb();
    return db.a2a_tasks.find((t) => t.id === id) || null;
  }

  // --- EDA Artifacts ---
  async function saveEdaArtifact(artifact) {
    const record = {
      id: artifact.id || crypto.randomUUID(),
      project_id: artifact.project_id ?? artifact.projectId ?? null,
      job_id: artifact.job_id ?? artifact.jobId ?? null,
      created_by: artifact.created_by ?? artifact.createdBy ?? null,
      artifact_type: artifact.artifact_type || artifact.artifactType || "report",
      filename: String(artifact.filename || "artifact.txt"),
      storage_path: String(artifact.storage_path || artifact.storagePath || `eda-artifacts/${Date.now()}`),
      sha256: artifact.sha256 || sha256Text(artifact.filename || ""),
      metadata: artifact.metadata || {},
      created_at: artifact.created_at || new Date().toISOString(),
    };
    if (isCloudConfigured()) {
      const rows = await supabaseRest("eda_artifacts", "POST", {
        body: record,
        prefer: "return=representation",
      });
      return rows?.[0] || record;
    }
    const db = readLocalDb();
    db.eda_artifacts.unshift(record);
    writeLocalDb(db);
    return record;
  }

  async function listEdaArtifacts(projectId) {
    if (isCloudConfigured()) {
      const q = projectId
        ? `project_id=eq.${encodeURIComponent(projectId)}&order=created_at.desc`
        : "order=created_at.desc&limit=50";
      return (await supabaseRest("eda_artifacts", "GET", { query: q })) || [];
    }
    const db = readLocalDb();
    return projectId
      ? db.eda_artifacts.filter((a) => a.project_id === projectId)
      : db.eda_artifacts.slice(0, 50);
  }

  // --- Organizations, Members, Teams ---
  async function listOrgs(userId) {
    if (isCloudConfigured()) {
      if (!userId) {
        return (await supabaseRest("organizations", "GET", { query: "order=created_at.asc" })) || [];
      }
      const memberships = await supabaseRest("org_members", "GET", {
        query: `user_id=eq.${encodeURIComponent(userId)}&select=org_id`,
      });
      const memberIds = Array.from(
        new Set((memberships || []).map((m) => m.org_id).filter(Boolean))
      );
      const query =
        memberIds.length > 0
          ? `or=(owner_id.eq.${encodeURIComponent(userId)},id.in.(${memberIds.map((id) => encodeURIComponent(id)).join(",")}))&order=created_at.asc`
          : `owner_id=eq.${encodeURIComponent(userId)}&order=created_at.asc`;
      return (await supabaseRest("organizations", "GET", { query })) || [];
    }
    const db = readLocalDb();
    if (!userId) return db.organizations;
    const memberOrgIds = new Set(
      db.org_members.filter((m) => m.user_id === userId).map((m) => m.org_id)
    );
    return db.organizations.filter(
      (o) => o.owner_id === userId || memberOrgIds.has(o.id)
    );
  }

  async function getOrg(orgId) {
    if (isCloudConfigured()) {
      const rows = await supabaseRest("organizations", "GET", {
        query: `id=eq.${encodeURIComponent(orgId)}&limit=1`,
      });
      return rows?.[0] || null;
    }
    const db = readLocalDb();
    return db.organizations.find((o) => o.id === orgId) || null;
  }

  async function createOrg(data) {
    const now = new Date().toISOString();
    const id = data.id || crypto.randomUUID();
    const ownerId = data.owner_id || data.ownerId || DEFAULT_USER_ID;
    const org = {
      id,
      slug:
        data.slug ||
        `${String(data.name || "org")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")}-${id.slice(0, 6)}`,
      name: String(data.name || "New Organization"),
      owner_id: ownerId,
      deployment_policy: data.deployment_policy || data.deploymentPolicy || "frontier-cloud",
      created_at: now,
    };

    if (isCloudConfigured()) {
      const rows = await supabaseRest("organizations", "POST", {
        body: org,
        prefer: "return=representation",
      });
      await supabaseRest("org_members", "POST", {
        body: { org_id: id, user_id: ownerId, role: "owner", invited_by: ownerId },
        prefer: "resolution=merge-duplicates",
      });
      return rows?.[0] || org;
    }

    const db = readLocalDb();
    db.organizations.push(org);
    db.org_members.push({
      org_id: id,
      user_id: ownerId,
      role: "owner",
      email: data.ownerEmail || "owner@space.local",
      created_at: now,
    });
    writeLocalDb(db);
    return org;
  }

  async function updateOrgPolicy(orgId, policy) {
    if (isCloudConfigured()) {
      const rows = await supabaseRest("organizations", "PATCH", {
        query: `id=eq.${encodeURIComponent(orgId)}`,
        body: { deployment_policy: policy },
        prefer: "return=representation",
      });
      return rows?.[0] || null;
    }
    const db = readLocalDb();
    const org = db.organizations.find((o) => o.id === orgId);
    if (!org) return null;
    org.deployment_policy = policy;
    writeLocalDb(db);
    return org;
  }

  async function listOrgMembers(orgId) {
    if (isCloudConfigured()) {
      return (
        (await supabaseRest("org_members", "GET", {
          query: `org_id=eq.${encodeURIComponent(orgId)}`,
        })) || []
      );
    }
    const db = readLocalDb();
    return db.org_members.filter((m) => m.org_id === orgId);
  }

  async function upsertOrgMember(orgId, member) {
    const record = {
      org_id: orgId,
      user_id: member.user_id || member.userId || crypto.randomUUID(),
      role: member.role || "engineer",
      invited_by: member.invited_by || member.invitedBy || DEFAULT_USER_ID,
      email: member.email || undefined,
      display_name: member.display_name || member.displayName || undefined,
      created_at: member.created_at || new Date().toISOString(),
    };
    if (isCloudConfigured()) {
      const dbRow = {
        org_id: record.org_id,
        user_id: record.user_id,
        role: record.role,
        invited_by: record.invited_by,
      };
      const rows = await supabaseRest("org_members", "POST", {
        query: "on_conflict=org_id,user_id",
        body: dbRow,
        prefer: "resolution=merge-duplicates,return=representation",
      });
      return rows?.[0] || record;
    }
    const db = readLocalDb();
    const idx = db.org_members.findIndex(
      (m) => m.org_id === orgId && m.user_id === record.user_id
    );
    if (idx >= 0) db.org_members[idx] = { ...db.org_members[idx], ...record };
    else db.org_members.push(record);
    writeLocalDb(db);
    return record;
  }

  async function removeOrgMember(orgId, userId) {
    if (isCloudConfigured()) {
      await supabaseRest("org_members", "DELETE", {
        query: `org_id=eq.${encodeURIComponent(orgId)}&user_id=eq.${encodeURIComponent(userId)}`,
      });
      return true;
    }
    const db = readLocalDb();
    const prev = db.org_members.length;
    db.org_members = db.org_members.filter(
      (m) => !(m.org_id === orgId && m.user_id === userId)
    );
    writeLocalDb(db);
    return db.org_members.length < prev;
  }

  async function listTeams(orgId) {
    if (isCloudConfigured()) {
      return (
        (await supabaseRest("teams", "GET", {
          query: `org_id=eq.${encodeURIComponent(orgId)}&order=created_at.asc`,
        })) || []
      );
    }
    const db = readLocalDb();
    return db.teams.filter((t) => t.org_id === orgId);
  }

  async function createTeam(orgId, team) {
    const record = {
      id: team.id || crypto.randomUUID(),
      org_id: orgId,
      name: String(team.name || "Engineering Team"),
      description: team.description || "",
      created_at: new Date().toISOString(),
    };
    if (isCloudConfigured()) {
      const rows = await supabaseRest("teams", "POST", {
        body: record,
        prefer: "return=representation",
      });
      return rows?.[0] || record;
    }
    const db = readLocalDb();
    db.teams.push({ ...record, members: team.members || [] });
    writeLocalDb(db);
    return record;
  }

  // --- Extensions Registry ---
  async function listRegistryExtensions() {
    if (isCloudConfigured()) {
      return (
        (await supabaseRest("extensions_registry", "GET", {
          query: "order=builtin.desc,name.asc",
        })) || []
      );
    }
    const db = readLocalDb();
    return db.extensions_registry;
  }

  async function publishRegistryExtension(manifest, options = {}) {
    const extId = String(manifest.id);
    const callerOrgId = options.orgId || options.org_id || manifest.orgId || manifest.org_id || null;

    if (BUILTIN_EXTENSIONS.some((b) => b.id === extId)) {
      throw Object.assign(
        new Error("Cannot overwrite built-in or another organization's extension"),
        { statusCode: 403 }
      );
    }

    const computedSha = canonicalManifestDigest(manifest);
    const providedSha = manifest.sha256 ? String(manifest.sha256).toLowerCase() : null;
    if (providedSha && !/^[a-f0-9]{64}$/.test(providedSha)) {
      throw new Error("Invalid SHA-256 checksum format.");
    }
    const record = {
      id: extId,
      name: String(manifest.name),
      version: String(manifest.version || "1.0.0"),
      category: String(manifest.category || "Systems"),
      description: String(manifest.description || ""),
      author: String(manifest.author || "Community"),
      permissions: Array.isArray(manifest.permissions) ? manifest.permissions : [],
      sha256: providedSha || computedSha,
      manifest,
      builtin: false,
      created_at: new Date().toISOString(),
    };
    if (isCloudConfigured()) {
      const existingRows = await supabaseRest("extensions_registry", "GET", {
        query: `id=eq.${encodeURIComponent(extId)}&limit=1`,
      });
      const existing = existingRows?.[0] || null;
      if (existing) {
        const existingOrgId =
          existing.publisher_org_id || existing.org_id || existing.manifest?.publisher_org_id || null;
        if (
          existing.builtin ||
          (existingOrgId && callerOrgId && existingOrgId !== callerOrgId)
        ) {
          throw Object.assign(
            new Error("Cannot overwrite built-in or another organization's extension"),
            { statusCode: 403 }
          );
        }
      }
      const rows = await supabaseRest("extensions_registry", "POST", {
        query: "on_conflict=id",
        body: record,
        prefer: "resolution=merge-duplicates,return=representation",
      });
      return rows?.[0] || record;
    }
    const db = readLocalDb();
    const idx = db.extensions_registry.findIndex((e) => e.id === record.id);
    if (idx >= 0) {
      const existing = db.extensions_registry[idx];
      const existingOrgId =
        existing.publisher_org_id || existing.org_id || existing.manifest?.publisher_org_id || null;
      if (
        existing.builtin ||
        (existingOrgId && callerOrgId && existingOrgId !== callerOrgId)
      ) {
        throw Object.assign(
          new Error("Cannot overwrite built-in or another organization's extension"),
          { statusCode: 403 }
        );
      }
    }
    const localRecord = callerOrgId ? { ...record, publisher_org_id: callerOrgId } : record;
    if (idx >= 0) db.extensions_registry[idx] = localRecord;
    else db.extensions_registry.push(localRecord);
    writeLocalDb(db);
    return localRecord;
  }

  async function listInstalledExtensions(orgId = DEFAULT_ORG_ID) {
    if (isCloudConfigured()) {
      return (
        (await supabaseRest("installed_extensions", "GET", {
          query: `org_id=eq.${encodeURIComponent(orgId)}`,
        })) || []
      );
    }
    const db = readLocalDb();
    return db.installed_extensions.filter((i) => i.org_id === orgId);
  }

  async function installExtension(orgId = DEFAULT_ORG_ID, extId, userId = DEFAULT_USER_ID) {
    const record = {
      org_id: orgId,
      extension_id: extId,
      enabled: true,
      installed_by: userId,
      installed_at: new Date().toISOString(),
    };
    if (isCloudConfigured()) {
      const rows = await supabaseRest("installed_extensions", "POST", {
        query: "on_conflict=org_id,extension_id",
        body: record,
        prefer: "resolution=merge-duplicates,return=representation",
      });
      return rows?.[0] || record;
    }
    const db = readLocalDb();
    const idx = db.installed_extensions.findIndex(
      (i) => i.org_id === orgId && i.extension_id === extId
    );
    if (idx >= 0) db.installed_extensions[idx] = record;
    else db.installed_extensions.push(record);
    writeLocalDb(db);
    return record;
  }

  async function toggleInstalledExtension(orgId = DEFAULT_ORG_ID, extId, enabled) {
    if (isCloudConfigured()) {
      const rows = await supabaseRest("installed_extensions", "PATCH", {
        query: `org_id=eq.${encodeURIComponent(orgId)}&extension_id=eq.${encodeURIComponent(extId)}`,
        body: { enabled: Boolean(enabled) },
        prefer: "return=representation",
      });
      return rows?.[0] || null;
    }
    const db = readLocalDb();
    const item = db.installed_extensions.find(
      (i) => i.org_id === orgId && i.extension_id === extId
    );
    if (!item) return null;
    item.enabled = Boolean(enabled);
    writeLocalDb(db);
    return item;
  }

  async function uninstallExtension(orgId = DEFAULT_ORG_ID, extId) {
    if (isCloudConfigured()) {
      await supabaseRest("installed_extensions", "DELETE", {
        query: `org_id=eq.${encodeURIComponent(orgId)}&extension_id=eq.${encodeURIComponent(extId)}`,
      });
      return true;
    }
    const db = readLocalDb();
    const prev = db.installed_extensions.length;
    db.installed_extensions = db.installed_extensions.filter(
      (i) => !(i.org_id === orgId && i.extension_id === extId)
    );
    writeLocalDb(db);
    return db.installed_extensions.length < prev;
  }

  // --- Audit Logs ---
  async function appendAuditLog(entry) {
    const record = {
      id: entry.id || crypto.randomUUID(),
      org_id: entry.org_id || entry.orgId || DEFAULT_ORG_ID,
      actor_id: entry.actor_id || entry.actorId || DEFAULT_USER_ID,
      action: String(entry.action || "unknown"),
      resource_type: String(entry.resource_type || entry.resourceType || "system"),
      resource_id: entry.resource_id ?? entry.resourceId ?? null,
      details: entry.details || {},
      created_at: new Date().toISOString(),
    };
    if (isCloudConfigured()) {
      const rows = await supabaseRest("audit_logs", "POST", {
        body: record,
        prefer: "return=representation",
      });
      return rows?.[0] || record;
    }
    const db = readLocalDb();
    db.audit_logs.unshift(record);
    if (db.audit_logs.length > 500) {
      db.audit_logs = db.audit_logs.slice(0, 500);
    }
    writeLocalDb(db);
    return record;
  }

  async function listAuditLogs(orgId = DEFAULT_ORG_ID, limit = 50) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
    if (isCloudConfigured()) {
      return (
        (await supabaseRest("audit_logs", "GET", {
          query: `org_id=eq.${encodeURIComponent(orgId)}&order=created_at.desc&limit=${safeLimit}`,
        })) || []
      );
    }
    const db = readLocalDb();
    return db.audit_logs
      .filter((l) => !orgId || l.org_id === orgId)
      .slice(0, safeLimit);
  }

  return {
    isCloudConfigured,
    verifySupabaseJwt,
    getProjectWorkspaceDir,
    listProjects,
    getProject,
    createProject,
    deleteProject,
    upsertProjectFile,
    deleteProjectFile,
    listProjectFiles,
    createSnapshot,
    listSnapshots,
    saveJob,
    getJob,
    listJobs,
    saveAgentRun,
    getAgentRun,
    listAgentRuns,
    listMcpServers,
    saveMcpServer,
    deleteMcpServer,
    listA2aAgents,
    saveA2aAgent,
    saveA2aTask,
    getA2aTask,
    saveEdaArtifact,
    listEdaArtifacts,
    listOrgs,
    getOrg,
    createOrg,
    updateOrgPolicy,
    listOrgMembers,
    upsertOrgMember,
    removeOrgMember,
    listTeams,
    createTeam,
    listRegistryExtensions,
    publishRegistryExtension,
    listInstalledExtensions,
    installExtension,
    toggleInstalledExtension,
    uninstallExtension,
    appendAuditLog,
    listAuditLogs,
  };
}

export const store = createStore();
export default store;
