import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test, { after, before } from "node:test";
import { WebSocket } from "ws";

import healthHandler from "../api/health.js";
import compileHandler from "../api/analyze/compile.js";
import completeHandler from "../api/llm/complete.js";
import compareHandler from "../api/llm/compare.js";
import agentCardHandler, { buildAnsaAgentCard } from "../api/a2a/agent-card.js";
import proxyHandler from "../api/proxy/[...path].js";
import { handleRequest, server } from "../server/index.js";
import {
  authenticateRequest,
  resolveAndValidateExternalUrl,
  resolveSandboxPath,
  validateExternalWebhookUrl,
  validateWorkerArgs,
  validateWorkerEndpointUrl,
} from "../server/lib/security.js";
import { store } from "../server/lib/supabaseAdmin.js";
import { computeManifestSha256 } from "../server/routes/extensions.js";
import { sanitizeWorkerEnv } from "../server/routes/workers.js";
import { validateGitArgs } from "../server/routes/git.js";
import {
  handleWorkerRequest,
  sanitizeWorkerEnv as sanitizeDockerWorkerEnv,
  validateWorkerArgs as validateDockerWorkerArgs,
} from "../docker/worker-server.mjs";

import { parseVcd } from "../.tmp-test/vcdParser.js";
import { generateBomCsv, parseKicadSchematic } from "../.tmp-test/kicadParser.js";
import { parseAndValidateUrdf } from "../.tmp-test/urdfParser.js";

const ROOT_DIR = path.resolve(import.meta.dirname, "..");
const DEFAULT_ORG_ID = "00000000-0000-4000-8000-000000000010";

let tempDataDir = "";
let emptyPathDir = "";
const prevSpaceDataDir = process.env.SPACE_DATA_DIR;
const prevWorkspaceRoot = process.env.SPACE_WORKSPACE_ROOT;

before(() => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "space-fullstack-test-"));
  emptyPathDir = path.join(tempDataDir, "empty-bin");
  fs.mkdirSync(emptyPathDir, { recursive: true });
  process.env.SPACE_DATA_DIR = tempDataDir;
  delete process.env.SPACE_WORKSPACE_ROOT;
});

after(() => {
  if (prevSpaceDataDir === undefined) delete process.env.SPACE_DATA_DIR;
  else process.env.SPACE_DATA_DIR = prevSpaceDataDir;

  if (prevWorkspaceRoot === undefined) delete process.env.SPACE_WORKSPACE_ROOT;
  else process.env.SPACE_WORKSPACE_ROOT = prevWorkspaceRoot;

  if (tempDataDir) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

function invokeNodeHandler(fn, method, url, jsonBody, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = jsonBody !== undefined ? JSON.stringify(jsonBody) : "";
    const req = Readable.from(payload ? [Buffer.from(payload)] : []);
    req.method = method;
    req.url = url;
    req.headers = { ...headers };
    if (jsonBody !== undefined) req.body = jsonBody;

    let statusCode = 200;
    const resHeaders = {};
    const chunks = [];

    const res = {
      headersSent: false,
      setHeader(k, v) {
        resHeaders[String(k).toLowerCase()] = v;
      },
      writeHead(code, hdrs = {}) {
        statusCode = code;
        for (const [k, v] of Object.entries(hdrs)) {
          resHeaders[String(k).toLowerCase()] = v;
        }
        res.headersSent = true;
      },
      write(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        return true;
      },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        const raw = Buffer.concat(chunks).toString("utf8");
        let body = null;
        if (raw) {
          try {
            body = JSON.parse(raw);
          } catch {
            body = raw;
          }
        }
        resolve({ statusCode, headers: resHeaders, body, raw });
      },
    };

    Promise.resolve(fn(req, res)).catch(reject);
  });
}

function signHs256Jwt(payload, secret) {
  const headerB64 = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sigB64 = crypto
    .createHmac("sha256", secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url");
  return `${headerB64}.${payloadB64}.${sigB64}`;
}

function withEnv(overrides, fn) {
  const saved = {};
  for (const key of Object.keys(overrides)) {
    saved[key] = process.env[key];
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }
  const restore = () => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === "function") {
      return out.finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

// ============================================================================
// 1. Deployment & DB Configs
// ============================================================================

test("Deployment & DB configs: vercel.json, render.yaml, docker-compose, Dockerfiles, .env.example, and Supabase SQL", () => {
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "vercel.json"), "utf8"));
  assert.equal(vercel.framework, "vite");
  assert.equal(vercel.buildCommand, "npm run build");
  assert.equal(vercel.outputDirectory, "dist");
  assert.ok(
    vercel.rewrites.some(
      (r) => r.source === "/.well-known/agent.json" && r.destination === "/api/a2a/agent-card"
    )
  );
  assert.ok(
    vercel.rewrites.some((r) => r.destination === "/index.html")
  );
  const globalHeaders = vercel.headers.find((h) => h.source === "/(.*)")?.headers || [];
  assert.ok(globalHeaders.some((h) => h.key === "X-Content-Type-Options" && h.value === "nosniff"));
  assert.ok(globalHeaders.some((h) => h.key === "X-Frame-Options" && h.value === "SAMEORIGIN"));

  const renderYaml = fs.readFileSync(path.join(ROOT_DIR, "render.yaml"), "utf8");
  assert.match(renderYaml, /name:\s*space-api/);
  assert.match(renderYaml, /dockerfilePath:\s*\.\/docker\/Dockerfile\.backend/);
  assert.match(renderYaml, /healthCheckPath:\s*\/api\/health/);
  assert.match(renderYaml, /name:\s*space-worker/);
  assert.match(renderYaml, /dockerfilePath:\s*\.\/docker\/Dockerfile\.worker/);

  const compose = fs.readFileSync(path.join(ROOT_DIR, "docker-compose.yml"), "utf8");
  assert.match(compose, /space-worker:/);
  assert.match(compose, /space-api:/);
  assert.match(compose, /space-frontend:/);
  assert.match(compose, /space-internal:/);
  assert.match(compose, /mem_limit:/);
  assert.match(compose, /nosuid/);

  const dfBackend = fs.readFileSync(path.join(ROOT_DIR, "docker/Dockerfile.backend"), "utf8");
  assert.match(dfBackend, /AS builder/);
  assert.match(dfBackend, /COPY --from=builder \/app\/dist \.\/dist/);
  assert.match(dfBackend, /USER node/);
  assert.match(dfBackend, /EXPOSE 4310/);

  const dfWorker = fs.readFileSync(path.join(ROOT_DIR, "docker/Dockerfile.worker"), "utf8");
  assert.match(dfWorker, /USER spaceworker/);
  assert.match(dfWorker, /\/opt\/space-tools\/openlane/);
  assert.match(dfWorker, /EXPOSE 4320/);
  assert.match(dfWorker, /ENTRYPOINT/);

  const envExample = fs.readFileSync(path.join(ROOT_DIR, ".env.example"), "utf8");
  for (const key of [
    "PORT=",
    "NODE_ENV=",
    "SPACEBORN_ACCESS_TOKEN=",
    "SPACE_TEST_JWT_SECRET=",
    "SUPABASE_URL=",
    "SUPABASE_ANON_KEY=",
    "SUPABASE_SERVICE_ROLE_KEY=",
    "SUPABASE_JWT_SECRET=",
    "RENDER_BACKEND_URL=",
    "WORKER_URL=",
    "WORKER_SHARED_SECRET=",
    "MAX_LSP_PROCESSES=",
    "A2A_PUBLIC_URL=",
  ]) {
    assert.ok(envExample.includes(key), `.env.example missing ${key}`);
  }

  // Supabase migrations
  const migDir = path.join(ROOT_DIR, "supabase/migrations");
  const sqlFiles = fs.readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort();
  assert.ok(sqlFiles.length >= 2);
  const fullSql = sqlFiles.map((f) => fs.readFileSync(path.join(migDir, f), "utf8")).join("\n");

  const expectedTables = [
    "profiles",
    "organizations",
    "org_members",
    "teams",
    "team_members",
    "projects",
    "project_files",
    "project_snapshots",
    "execution_jobs",
    "agent_runs",
    "mcp_servers",
    "a2a_agents",
    "a2a_tasks",
    "eda_artifacts",
    "extensions_registry",
    "installed_extensions",
    "audit_logs",
  ];
  assert.equal(expectedTables.length, 17);
  for (const tbl of expectedTables) {
    assert.match(fullSql, new RegExp(`create table if not exists public\\.${tbl}\\b`, "i"));
    assert.match(fullSql, new RegExp(`alter table public\\.${tbl} enable row level security`, "i"));
  }

  assert.match(fullSql, /create or replace function public\.handle_new_user\(\)/i);
  assert.match(fullSql, /create trigger on_auth_user_created/i);
  assert.match(fullSql, /create or replace function public\.is_org_member\(/i);
  assert.match(fullSql, /create or replace function public\.has_org_role\(/i);

  for (const bucket of ["project-files", "eda-artifacts", "extension-bundles"]) {
    assert.match(fullSql, new RegExp(`\\('${bucket}',\\s*'${bucket}',\\s*false\\)`, "i"));
  }
});

// ============================================================================
// 2. Vercel Serverless Handlers & Worker Server
// ============================================================================

test("Vercel handlers: /api/health, /api/a2a/agent-card, and /api/proxy/[...path] SSRF/503", async () => {
  const health = await invokeNodeHandler(healthHandler, "GET", "/api/health");
  assert.equal(health.statusCode, 200);
  assert.equal(health.body.runtime, "vercel-serverless");
  assert.equal(health.body.service, "space-studio");

  const cardRes = await invokeNodeHandler(agentCardHandler, "GET", "/api/a2a/agent-card", undefined, {
    host: "space.example.com",
    "x-forwarded-proto": "https",
  });
  assert.equal(cardRes.statusCode, 200);
  assert.equal(cardRes.body.name, "ANSA");
  assert.equal(cardRes.body.url, "https://space.example.com/api/a2a");
  assert.equal(cardRes.body.skills.length, 4);
  assert.equal(buildAnsaAgentCard("https://ansa.dev").url, "https://ansa.dev/api/a2a");

  await withEnv({ RENDER_BACKEND_URL: undefined }, async () => {
    const unconfigured = await invokeNodeHandler(proxyHandler, "GET", "/api/proxy/projects");
    assert.equal(unconfigured.statusCode, 503);
    assert.match(unconfigured.body.error, /RENDER_BACKEND_URL/);
  });

  for (const badBackend of [
    "http://127.0.0.1:4310",
    "https://10.0.0.5:4310",
    "https://169.254.169.254",
  ]) {
    await withEnv({ RENDER_BACKEND_URL: badBackend }, async () => {
      const ssrf = await invokeNodeHandler(proxyHandler, "GET", "/api/proxy/projects");
      assert.equal(ssrf.statusCode, 500);
      assert.match(ssrf.body.error, /Invalid RENDER_BACKEND_URL/);
    });
  }
});

test("Docker worker server: /health, validateWorkerArgs, env scrubbing, and production auth", async () => {
  const health = await invokeNodeHandler(handleWorkerRequest, "GET", "/health");
  assert.equal(health.statusCode, 200);
  assert.equal(health.body.service, "space-worker");
  assert.equal(typeof health.body.tools, "object");

  assert.throws(() => validateDockerWorkerArgs("gcc", ["-wrapper,/bin/sh", "main.c"]), /Forbidden/);
  assert.throws(() => validateDockerWorkerArgs("gcc", ["-Wl,-rpath,/tmp", "main.c"]), /Forbidden/);
  assert.throws(() => validateDockerWorkerArgs("gcc", ["@evil.args", "main.c"]), /Forbidden/);
  assert.throws(() => validateDockerWorkerArgs("bash", ["-c", "id"]), /disallowed worker tool/i);

  const badExec = await invokeNodeHandler(handleWorkerRequest, "POST", "/execute", {
    tool: "gcc",
    args: ["-wrapper", "main.c"],
    entryFile: "main.c",
    content: "int main(){return 0;}",
  });
  assert.equal(badExec.statusCode, 400);

  await withEnv(
    {
      SUPABASE_SERVICE_ROLE_KEY: "super-secret-role-key",
      ANTHROPIC_API_KEY: "sk-ant-secret",
    },
    () => {
      const workerEnv = sanitizeDockerWorkerEnv("/tmp/job-1");
      assert.equal(workerEnv.SUPABASE_SERVICE_ROLE_KEY, undefined);
      assert.equal(workerEnv.ANTHROPIC_API_KEY, undefined);
      assert.equal(workerEnv.HOME, "/tmp/job-1");
    }
  );

  await withEnv({ NODE_ENV: "production", WORKER_SHARED_SECRET: undefined }, async () => {
    const failClosed = await invokeNodeHandler(handleWorkerRequest, "POST", "/execute", {
      tool: "gcc",
      args: ["-fsyntax-only", "main.c"],
    });
    assert.equal(failClosed.statusCode, 503);
  });
});

// ============================================================================
// 3. Security & Isolation (Path Traversal, SSRF, Auth, RBAC, Worker Arg/Env)
// ============================================================================

test("Security: sandbox path traversal, SSRF blocking, fail-closed auth, RBAC JWTs, worker args, and env scrubbing", async () => {
  // Path traversal
  const base = path.join(tempDataDir, "sandbox-check");
  fs.mkdirSync(base, { recursive: true });
  assert.throws(() => resolveSandboxPath(base, "../../etc/passwd"), /traversal/i);
  assert.throws(() => resolveSandboxPath(base, "C:\\Windows\\System32\\cmd.exe"), /Absolute/);
  assert.throws(() => resolveSandboxPath(base, "/etc/passwd"), /Absolute/);
  assert.throws(() => resolveSandboxPath(base, "src/\0bad.c"), /null byte/i);
  assert.equal(
    resolveSandboxPath(base, "src/main.c"),
    path.resolve(base, "src/main.c")
  );

  // SSRF URL validation
  for (const blocked of [
    "https://127.0.0.1/mcp",
    "https://10.0.0.1/mcp",
    "https://169.254.169.254/latest/meta-data",
    "https://100.64.0.1/internal",
    "https://[::ffff:127.0.0.1]/mcp",
    "http://example.com/mcp",
  ]) {
    assert.throws(() => validateExternalWebhookUrl(blocked), /HTTPS|SSRF/i, `Expected rejection for ${blocked}`);
    await assert.rejects(() => resolveAndValidateExternalUrl(blocked), /HTTPS|SSRF/i);
  }

  // Fail-closed in NODE_ENV=production without auth config
  await withEnv(
    {
      NODE_ENV: "production",
      SUPABASE_URL: undefined,
      SUPABASE_ANON_KEY: undefined,
      SUPABASE_JWT_SECRET: undefined,
      SPACEBORN_ACCESS_TOKEN: undefined,
    },
    async () => {
      const auth = await authenticateRequest({ headers: { "x-user-role": "owner" } });
      assert.equal(auth.authenticated, false);
      assert.equal(auth.authMode, "none");

      const res = await invokeNodeHandler(handleRequest, "GET", "/api/projects", undefined, {
        "x-user-role": "owner",
      });
      assert.equal(res.statusCode, 401);
    }
  );

  // Signed SPACE_TEST_JWT_SECRET RBAC & header spoofing rejection
  const jwtSecret = "test-jwt-secret-m6";
  await withEnv(
    {
      NODE_ENV: "test",
      SPACE_TEST_JWT_SECRET: jwtSecret,
      SPACE_ALLOW_LOCAL_DEV_AUTH: "0",
    },
    async () => {
      const viewerJwt = signHs256Jwt(
        { sub: "user-viewer-1", email: "viewer@space.local", role: "viewer" },
        jwtSecret
      );
      const engineerJwt = signHs256Jwt(
        { sub: "user-eng-1", email: "eng@space.local", role: "engineer" },
        jwtSecret
      );
      const ownerJwt = signHs256Jwt(
        { sub: "user-owner-1", email: "owner@space.local", role: "owner" },
        jwtSecret
      );

      // Raw x-user-role without token must be rejected when local dev auth is disabled
      const unauthSpoof = await invokeNodeHandler(handleRequest, "GET", "/api/projects", undefined, {
        "x-user-role": "owner",
      });
      assert.equal(unauthSpoof.statusCode, 401);

      // Viewer + spoofed x-user-role: owner -> x-user-role ignored, write & exec denied!
      const viewerRead = await invokeNodeHandler(handleRequest, "GET", "/api/projects", undefined, {
        authorization: `Bearer ${viewerJwt}`,
        "x-user-role": "owner",
      });
      assert.equal(viewerRead.statusCode, 200);

      const viewerWrite = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/projects",
        { name: "Blocked Project" },
        { authorization: `Bearer ${viewerJwt}`, "x-user-role": "owner" }
      );
      assert.equal(viewerWrite.statusCode, 403);

      const viewerExec = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/workers/jobs",
        { language: "c", entryFile: "main.c", content: "int main(void){return 0;}" },
        { authorization: `Bearer ${viewerJwt}`, "x-user-role": "owner" }
      );
      assert.equal(viewerExec.statusCode, 403);

      // Engineer: allowed write & exec, denied org policy & member admin
      const engWrite = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/projects",
        { name: "Engineer Project", track: "c" },
        { authorization: `Bearer ${engineerJwt}` }
      );
      assert.equal(engWrite.statusCode, 201);

      const engExec = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/workers/jobs",
        { language: "c", entryFile: "main.c", content: "int main(void){return 0;}" },
        { authorization: `Bearer ${engineerJwt}` }
      );
      assert.equal(engExec.statusCode, 200);

      const engPolicy = await invokeNodeHandler(
        handleRequest,
        "PATCH",
        `/api/orgs/${DEFAULT_ORG_ID}/policy`,
        { deploymentPolicy: "air-gapped-onprem" },
        { authorization: `Bearer ${engineerJwt}` }
      );
      assert.equal(engPolicy.statusCode, 403);

      const engMember = await invokeNodeHandler(
        handleRequest,
        "POST",
        `/api/orgs/${DEFAULT_ORG_ID}/members`,
        { email: "new@space.local", role: "viewer" },
        { authorization: `Bearer ${engineerJwt}` }
      );
      assert.equal(engMember.statusCode, 403);

      // Owner: allowed org policy & member admin
      const ownerPolicy = await invokeNodeHandler(
        handleRequest,
        "PATCH",
        `/api/orgs/${DEFAULT_ORG_ID}/policy`,
        { deploymentPolicy: "air-gapped-onprem" },
        { authorization: `Bearer ${ownerJwt}` }
      );
      assert.equal(ownerPolicy.statusCode, 200);
      assert.equal(ownerPolicy.body.org.deployment_policy, "air-gapped-onprem");

      const ownerMember = await invokeNodeHandler(
        handleRequest,
        "POST",
        `/api/orgs/${DEFAULT_ORG_ID}/members`,
        { userId: "00000000-0000-4000-8000-000000000099", email: "new@space.local", role: "engineer" },
        { authorization: `Bearer ${ownerJwt}` }
      );
      assert.equal(ownerMember.statusCode, 201);
      assert.equal(ownerMember.body.member.role, "engineer");
    }
  );

  // Worker arg validation & secret env scrubbing
  assert.throws(() => validateWorkerArgs("gcc", ["-wrapper,/bin/sh", "main.c"]), /Forbidden/);
  assert.throws(() => validateWorkerArgs("gcc", ["-Wl,-T,evil.lds", "main.c"]), /Forbidden/);
  assert.throws(() => validateWorkerArgs("gcc", ["@response.txt", "main.c"]), /Forbidden/);
  assert.deepEqual(validateWorkerArgs("gcc", ["-fsyntax-only", "-Wall", "main.c"]), [
    "-fsyntax-only",
    "-Wall",
    "main.c",
  ]);

  await withEnv(
    {
      SUPABASE_SERVICE_ROLE_KEY: "secret-sb-role",
      ANTHROPIC_API_KEY: "secret-anthropic",
    },
    () => {
      const env = sanitizeWorkerEnv("/tmp/space-job");
      assert.equal(env.SUPABASE_SERVICE_ROLE_KEY, undefined);
      assert.equal(env.ANTHROPIC_API_KEY, undefined);
    }
  );
});

// ============================================================================
// 4. F1 / F2: Projects FS CRUD, Snapshots, Restore, Starter Hydration & UI/Monaco
// ============================================================================

test("F1/F2: Projects CRUD, SHA-256 files, snapshots/restore, starter hydration, monacoSetup & components", async () => {
  // Verify monacoSetup.ts & expected M6 UI components exist
  const monacoSrc = fs.readFileSync(path.join(ROOT_DIR, "src/core/monacoSetup.ts"), "utf8");
  assert.match(monacoSrc, /export function getMonacoLanguage/);
  assert.match(monacoSrc, /export function registerSpaceThemes/);
  assert.match(monacoSrc, /export function registerSystemVerilogLanguage/);
  assert.match(monacoSrc, /export function diagnosticsToMonacoMarkers/);

  for (const comp of [
    "MonacoIdePane.tsx",
    "FileExplorerSidebar.tsx",
    "WorkerJobsDrawer.tsx",
    "ProtocolsPanel.tsx",
    "GitWorkflowPanel.tsx",
    "SiliconEdaPanel.tsx",
    "PcbElectronicsPanel.tsx",
    "RoboticsSimPanel.tsx",
    "OrgCollabModal.tsx",
    "RegistryExtensionsModal.tsx",
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT_DIR, "src/components", comp)), `Missing component ${comp}`);
  }

  // Starter hydration
  const hydrated = await invokeNodeHandler(handleRequest, "POST", "/api/projects/hydrate", {});
  assert.equal(hydrated.statusCode, 200);
  assert.equal(hydrated.body.hydrated, true);
  assert.ok(hydrated.body.files.length >= 5);

  // Create project
  const created = await invokeNodeHandler(handleRequest, "POST", "/api/projects", {
    name: "Flight Firmware",
    track: "c",
    files: [{ path: "src/main.c", content: "int main(void) { return 0; }\n" }],
  });
  assert.equal(created.statusCode, 201);
  const pid = created.body.project.id;
  assert.equal(created.body.files[0].sha256, crypto.createHash("sha256").update("int main(void) { return 0; }\n").digest("hex"));

  // Upsert file & verify SHA-256
  const updatedContent = "int main(void) { return 42; }\n";
  const putRes = await invokeNodeHandler(handleRequest, "PUT", `/api/projects/${pid}/files`, {
    path: "src/main.c",
    content: updatedContent,
  });
  assert.equal(putRes.statusCode, 200);
  assert.equal(putRes.body.file.sha256, crypto.createHash("sha256").update(updatedContent).digest("hex"));

  // Create snapshot
  const snapRes = await invokeNodeHandler(handleRequest, "POST", `/api/projects/${pid}/snapshots`, {
    label: "v1-baseline",
  });
  assert.equal(snapRes.statusCode, 201);
  const snapId = snapRes.body.snapshot.id;

  // Mutate file + add extra file after snapshot
  await invokeNodeHandler(handleRequest, "PUT", `/api/projects/${pid}/files`, {
    path: "src/main.c",
    content: "int main(void) { return -1; }\n",
  });
  await invokeNodeHandler(handleRequest, "PUT", `/api/projects/${pid}/files`, {
    path: "src/extra.c",
    content: "void extra(void) {}\n",
  });

  // Restore snapshot and confirm extra.c removed & main.c restored
  const restoreRes = await invokeNodeHandler(
    handleRequest,
    "POST",
    `/api/projects/${pid}/snapshots/${snapId}/restore`,
    {}
  );
  assert.equal(restoreRes.statusCode, 200);
  assert.equal(restoreRes.body.restored, true);
  assert.equal(restoreRes.body.files.length, 1);
  assert.equal(restoreRes.body.files[0].content, updatedContent);

  const extraRead = await invokeNodeHandler(
    handleRequest,
    "GET",
    `/api/projects/${pid}/files?path=src/extra.c`
  );
  assert.equal(extraRead.statusCode, 404);

  // Delete file & project
  const delFile = await invokeNodeHandler(
    handleRequest,
    "DELETE",
    `/api/projects/${pid}/files?path=src/main.c`
  );
  assert.equal(delFile.statusCode, 200);
  assert.equal(delFile.body.deleted, true);

  const delProj = await invokeNodeHandler(handleRequest, "DELETE", `/api/projects/${pid}`);
  assert.equal(delProj.statusCode, 200);
  assert.equal(delProj.body.deleted, true);
});

// ============================================================================
// 5. F3: Isolated Execution Worker Capabilities, Jobs & SSE
// ============================================================================

test("F3: Worker capabilities, job execution lifecycle, and SSE stream", async () => {
  const caps = await invokeNodeHandler(handleRequest, "GET", "/api/workers/capabilities");
  assert.equal(caps.statusCode, 200);
  assert.ok(["isolated-subprocess", "docker-cli-sandbox", "remote-docker-worker"].includes(caps.body.isolationMode));
  assert.equal(typeof caps.body.tools, "object");

  const runJob = await invokeNodeHandler(handleRequest, "POST", "/api/workers/jobs", {
    language: "c",
    entryFile: "ok.c",
    content: "int main(void) { return 0; }\n",
  });
  assert.equal(runJob.statusCode, 200);
  const jobId = runJob.body.job.id;
  assert.ok(["succeeded", "requires_tool"].includes(runJob.body.job.status));

  const getJob = await invokeNodeHandler(handleRequest, "GET", `/api/workers/jobs/${jobId}`);
  assert.equal(getJob.statusCode, 200);
  assert.equal(getJob.body.job.id, jobId);

  const listJobs = await invokeNodeHandler(handleRequest, "GET", "/api/workers/jobs");
  assert.equal(listJobs.statusCode, 200);
  assert.ok(listJobs.body.jobs.some((j) => j.id === jobId));

  const sseRes = await invokeNodeHandler(handleRequest, "GET", `/api/workers/jobs/${jobId}/stream`);
  assert.equal(sseRes.statusCode, 200);
  assert.match(String(sseRes.headers["content-type"]), /text\/event-stream/);
  assert.match(sseRes.raw, /"type":"done"/);
});

// ============================================================================
// 6. F4 & F5: MCP JSON-RPC & A2A Discovery/Tasks
// ============================================================================

test("F4/F5: MCP JSON-RPC, SSRF-blocked server registration, A2A agent card & task lifecycle", async () => {
  // MCP initialize, tools/list, tools/call, resources/list
  const init = await invokeNodeHandler(handleRequest, "POST", "/api/mcp/rpc", {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
  });
  assert.equal(init.statusCode, 200);
  assert.equal(init.body.result.serverInfo.name, "space-ansa-mcp");

  const toolsList = await invokeNodeHandler(handleRequest, "POST", "/api/mcp/rpc", {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
  });
  assert.equal(toolsList.statusCode, 200);
  assert.ok(toolsList.body.result.tools.some((t) => t.name === "space.analyze_code"));

  const toolCall = await invokeNodeHandler(handleRequest, "POST", "/api/mcp/rpc", {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "space.analyze_code",
      arguments: { language: "c", code: "void f(char *d){ strcpy(d, \"hi\"); }" },
    },
  });
  assert.equal(toolCall.statusCode, 200);
  assert.equal(toolCall.body.result.isError, false);
  assert.ok(toolCall.body.result.structuredContent.diagnostics.some((d) => d.ruleId === "CERT-STR31-C"));

  const resList = await invokeNodeHandler(handleRequest, "POST", "/api/mcp/rpc", {
    jsonrpc: "2.0",
    id: 4,
    method: "resources/list",
  });
  assert.equal(resList.statusCode, 200);
  assert.ok(resList.body.result.resources.some((r) => r.uri === "space://projects"));

  // SSRF-blocked MCP registration
  const ssrfMcp = await invokeNodeHandler(handleRequest, "POST", "/api/mcp/servers", {
    name: "Evil Local",
    transport: "http-sse",
    endpoint: "https://127.0.0.1:9000/mcp",
  });
  assert.equal(ssrfMcp.statusCode, 400);

  // A2A discovery + registry + tasks
  const card = await invokeNodeHandler(handleRequest, "GET", "/.well-known/agent.json");
  assert.equal(card.statusCode, 200);
  assert.equal(card.body.name, "ANSA");

  const agents = await invokeNodeHandler(handleRequest, "GET", "/api/a2a/agents");
  assert.equal(agents.statusCode, 200);
  assert.ok(agents.body.agents.some((a) => a.id === "builtin-ansa"));

  const ssrfA2a = await invokeNodeHandler(handleRequest, "POST", "/api/a2a/agents", {
    name: "Evil Agent",
    cardUrl: "https://169.254.169.254/agent.json",
  });
  assert.equal(ssrfA2a.statusCode, 400);

  const taskCreate = await invokeNodeHandler(handleRequest, "POST", "/api/a2a/tasks", {
    skillId: "rtl-eda-orchestration",
    language: "rtl",
    code: "module top(input logic clk); endmodule",
    deferExecution: true,
  });
  assert.equal(taskCreate.statusCode, 201);
  const taskId = taskCreate.body.task.id;
  assert.equal(taskCreate.body.task.status, "submitted");

  const taskGet = await invokeNodeHandler(handleRequest, "GET", `/api/a2a/tasks/${taskId}`);
  assert.equal(taskGet.statusCode, 200);
  assert.equal(taskGet.body.task.id, taskId);

  const taskCancel = await invokeNodeHandler(handleRequest, "POST", `/api/a2a/tasks/${taskId}/cancel`, {});
  assert.equal(taskCancel.statusCode, 200);
  assert.equal(taskCancel.body.task.status, "cancelled");
});

// ============================================================================
// 7. F6 & F7: LSP Bridge & Verified Multi-Agent 5-Stage Pipeline
// ============================================================================

test("F6/F7: LSP status/request (diagnostics/hover/completion/symbols) & 5-stage Verified Agent Pipeline", async () => {
  const lspStatus = await invokeNodeHandler(handleRequest, "GET", "/api/lsp/status?language=c");
  assert.equal(lspStatus.statusCode, 200);
  assert.ok(["native-lsp", "space-static-lsp-fallback"].includes(lspStatus.body.provider));

  const cCode = "void copy_msg(char *dst) {\n  strcpy(dst, \"ok\");\n  snprintf(dst, 4, \"ok\");\n}\n";

  const diag = await invokeNodeHandler(handleRequest, "POST", "/api/lsp/request", {
    method: "textDocument/publishDiagnostics",
    language: "c",
    code: cCode,
  });
  assert.equal(diag.statusCode, 200);
  assert.ok(diag.body.diagnostics.some((d) => d.code === "CERT-STR31-C"));

  const hover = await invokeNodeHandler(handleRequest, "POST", "/api/lsp/request", {
    method: "textDocument/hover",
    language: "c",
    code: cCode,
    position: { line: 2, character: 4 },
  });
  assert.equal(hover.statusCode, 200);
  assert.match(hover.body.result.contents.value, /snprintf/);

  const comp = await invokeNodeHandler(handleRequest, "POST", "/api/lsp/request", {
    method: "textDocument/completion",
    language: "c",
    code: cCode,
  });
  assert.equal(comp.statusCode, 200);
  assert.ok(comp.body.result.items.some((i) => i.label === "snprintf"));

  const syms = await invokeNodeHandler(handleRequest, "POST", "/api/lsp/request", {
    method: "textDocument/documentSymbol",
    language: "c",
    code: cCode,
  });
  assert.equal(syms.statusCode, 200);
  assert.ok(syms.body.symbols.some((s) => s.name === "copy_msg"));

  // F7: Verified Multi-Agent 5-stage pipeline (static-only -> verifiedExecution: false)
  const agentRun = await invokeNodeHandler(handleRequest, "POST", "/api/agents/runs", {
    goal: "Audit telemetry ring buffer",
    track: "c",
    code: "int main(void) { return 0; }\n",
    staticOnly: true,
  });
  assert.equal(agentRun.statusCode, 201);
  const run = agentRun.body.run;
  assert.equal(run.stages.length, 5);
  assert.deepEqual(
    run.stages.map((s) => s.stage),
    ["plan", "implement", "static_analyze", "compile_test", "verify"]
  );
  const receipt = run.verification_receipt;
  assert.match(receipt.inputSha256, /^[a-f0-9]{64}$/);
  assert.match(receipt.outputSha256, /^[a-f0-9]{64}$/);
  assert.equal(receipt.verifiedExecution, false);
  assert.equal(receipt.verificationScope, "static-only");

  const getRun = await invokeNodeHandler(handleRequest, "GET", `/api/agents/runs/${run.id}`);
  assert.equal(getRun.statusCode, 200);
  assert.equal(getRun.body.run.id, run.id);
});

// ============================================================================
// 8. F8: Git Workflow & Injection Rejection
// ============================================================================

test("F8: Git init, stage, commit (sandbox author), branch, checkout, diff, log, and arg injection rejection", async () => {
  await assert.rejects(() => validateGitArgs(["-c", "core.fsmonitor=evil", "status"]), /Forbidden git argument/);
  await assert.rejects(() => validateGitArgs(["clone", "ext::sh -c id"]), /Forbidden git argument/);
  await assert.rejects(() => validateGitArgs(["fetch", "--upload-pack=evil"]), /Forbidden git argument/);

  const projRes = await invokeNodeHandler(handleRequest, "POST", "/api/projects", {
    name: "Git Test Repo",
    track: "c",
    files: [{ path: "main.c", content: "int main(void) { return 0; }\n" }],
  });
  assert.equal(projRes.statusCode, 201);
  const pid = projRes.body.project.id;

  const initRes = await invokeNodeHandler(handleRequest, "POST", `/api/projects/${pid}/git/init`, {});
  assert.equal(initRes.statusCode, 200);
  assert.equal(initRes.body.initialized, true);

  const stageRes = await invokeNodeHandler(handleRequest, "POST", `/api/projects/${pid}/git/stage`, {
    paths: ["main.c"],
  });
  assert.equal(stageRes.statusCode, 200);
  assert.equal(stageRes.body.staged, true);

  const commitRes = await invokeNodeHandler(handleRequest, "POST", `/api/projects/${pid}/git/commit`, {
    message: "Initial commit",
    authorName: "ANSA Tester",
    authorEmail: "tester@space.local",
  });
  assert.equal(commitRes.statusCode, 200);
  assert.equal(commitRes.body.committed, true);
  assert.match(commitRes.body.hash, /^[a-f0-9]{40}$/);

  const branchRes = await invokeNodeHandler(handleRequest, "POST", `/api/projects/${pid}/git/branch`, {
    name: "feat/telemetry",
  });
  assert.equal(branchRes.statusCode, 200);
  assert.ok(branchRes.body.branches.some((b) => b.name === "feat/telemetry"));

  const checkoutRes = await invokeNodeHandler(handleRequest, "POST", `/api/projects/${pid}/git/checkout`, {
    branch: "feat/telemetry",
  });
  assert.equal(checkoutRes.statusCode, 200);
  assert.equal(checkoutRes.body.checkedOut, "feat/telemetry");

  await invokeNodeHandler(handleRequest, "PUT", `/api/projects/${pid}/files`, {
    path: "main.c",
    content: "int main(void) { return 7; }\n",
  });

  const diffRes = await invokeNodeHandler(handleRequest, "GET", `/api/projects/${pid}/git/diff`);
  assert.equal(diffRes.statusCode, 200);
  assert.match(diffRes.body.diff, /return 7/);

  const logRes = await invokeNodeHandler(handleRequest, "GET", `/api/projects/${pid}/git/log`);
  assert.equal(logRes.statusCode, 200);
  assert.equal(logRes.body.commits[0].message, "Initial commit");
  assert.equal(logRes.body.commits[0].author, "ANSA Tester");
});

// ============================================================================
// 9. F9 / F10: Silicon RTL, VCD Parser, Synthesis, Physical Plan & Artifacts
// ============================================================================

test("F9/F10: vcdParser, /api/eda/vcd/parse, /api/eda/simulate, /api/eda/synthesize, physical plan/report, and artifacts", async () => {
  const sampleVcd = [
    "$timescale 1 ns $end",
    "$scope module tb $end",
    "$var wire 1 ! clk $end",
    "$var reg 4 \" count $end",
    "$upscope $end",
    "$enddefinitions $end",
    "#0",
    "0!",
    "b0000 \"",
    "#5",
    "1!",
    "b0001 \"",
    "#10",
    "0!",
  ].join("\n");

  const parsedClient = parseVcd(sampleVcd);
  assert.equal(parsedClient.timescale, "1ns");
  assert.equal(parsedClient.endTime, 10);
  assert.equal(parsedClient.signals.length, 2);
  assert.equal(parsedClient.transitions.length, 5);
  assert.equal(parsedClient.stats.maxWidth, 4);

  const vcdApi = await invokeNodeHandler(handleRequest, "POST", "/api/eda/vcd/parse", {
    vcd: sampleVcd,
  });
  assert.equal(vcdApi.statusCode, 200);
  assert.equal(vcdApi.body.signals.length, 2);
  assert.equal(vcdApi.body.endTime, 10);

  // Honest REQUIRES_EDA_TOOL when EDA binaries are absent on PATH
  await withEnv({ PATH: emptyPathDir }, async () => {
    const simRes = await invokeNodeHandler(handleRequest, "POST", "/api/eda/simulate", {
      code: "module top(input logic clk, input logic rst_n); endmodule",
    });
    assert.equal(simRes.statusCode, 200);
    assert.equal(simRes.body.executed, false);
    assert.equal(simRes.body.status, "REQUIRES_EDA_TOOL");

    const synthRes = await invokeNodeHandler(handleRequest, "POST", "/api/eda/synthesize", {
      code: "module alu(input logic a, output logic y); assign y = a; endmodule",
      topModule: "alu",
    });
    assert.equal(synthRes.statusCode, 200);
    assert.equal(synthRes.body.executed, false);
    assert.equal(synthRes.body.status, "REQUIRES_EDA_TOOL");
    assert.match(synthRes.body.generatedScript, /hierarchy -check -top alu/);
  });

  const planRes = await invokeNodeHandler(handleRequest, "POST", "/api/eda/physical/plan", {
    designName: "space_alu",
    pdk: "sky130A",
    clockPeriodNs: 10,
    coreUtilization: 50,
  });
  assert.equal(planRes.statusCode, 200);
  assert.equal(planRes.body.valid, true);
  assert.equal(planRes.body.openlaneConfig.DESIGN_NAME, "space_alu");
  assert.match(planRes.body.sdcConstraints, /create_clock/);

  const reportRes = await invokeNodeHandler(handleRequest, "POST", "/api/eda/physical/parse-report", {
    report: "WNS: -0.15\nTNS: -1.20\nCore area: 12500.5\nDRC violations: 0\nLVS passed",
    gdsiiFilename: "space_alu.gds",
  });
  assert.equal(reportRes.statusCode, 200);
  assert.equal(reportRes.body.summary.wnsNs, -0.15);
  assert.equal(reportRes.body.summary.drcViolations, 0);
  assert.equal(reportRes.body.summary.lvsClean, true);
  assert.ok(reportRes.body.artifacts.length >= 2);

  const artifactsRes = await invokeNodeHandler(handleRequest, "GET", "/api/eda/artifacts");
  assert.equal(artifactsRes.statusCode, 200);
  assert.ok(artifactsRes.body.artifacts.some((a) => a.filename === "space_alu.gds"));
});

// ============================================================================
// 10. F11: PCB Electronics (kicadParser + /api/pcb/*)
// ============================================================================

test("F11: kicadParser (ERC + BOM CSV) & /api/pcb/erc, /bom, /drc, /spice", async () => {
  const sampleSch = `(kicad_sch (version 20231120)
    (symbol (lib_id "Device:R") (property "Reference" "R1") (property "Value" "10k") (property "Footprint" "Resistor_SMD:R_0603"))
    (symbol (lib_id "Device:R") (property "Reference" "R1") (property "Value" "10k") (property "Footprint" ""))
    (label "VCC")
    (label "GND")
  )`;

  const parsedSch = parseKicadSchematic(sampleSch);
  assert.equal(parsedSch.format, "kicad_sch");
  assert.equal(parsedSch.status, "FAIL");
  assert.ok(parsedSch.issues.some((i) => i.code === "ERC_DUPLICATE_DESIGNATOR"));
  assert.ok(parsedSch.issues.some((i) => i.code === "ERC_MISSING_FOOTPRINT"));

  const csv = generateBomCsv([
    { reference: "R1, R2", value: "10k", footprint: "0603", quantity: 2 },
  ]);
  assert.match(csv, /^Reference,Value,Footprint,Quantity/);
  assert.match(csv, /"R1, R2",10k,0603,2/);

  await withEnv({ PATH: emptyPathDir }, async () => {
    const erc = await invokeNodeHandler(handleRequest, "POST", "/api/pcb/erc", { schematic: sampleSch });
    assert.equal(erc.statusCode, 200);
    assert.equal(erc.body.status, "FAIL");
    assert.equal(erc.body.toolStatus, "REQUIRES_EDA_TOOL");

    const bom = await invokeNodeHandler(handleRequest, "POST", "/api/pcb/bom", { schematic: sampleSch });
    assert.equal(bom.statusCode, 200);
    assert.equal(bom.body.totalComponents, 2);
    assert.match(bom.body.csv, /Reference,Value,Footprint,Quantity/);

    const drc = await invokeNodeHandler(handleRequest, "POST", "/api/pcb/drc", {
      pcb: "(kicad_pcb (version 20240108) (layers (0 F.Cu signal)))",
    });
    assert.equal(drc.statusCode, 200);
    assert.equal(drc.body.status, "REQUIRES_EDA_TOOL");

    const spice = await invokeNodeHandler(handleRequest, "POST", "/api/pcb/spice", {
      netlist: "RC Filter\nV1 in 0 DC 5\nR1 in out 1k\nC1 out 0 1u\n.tran 1u 5m\n.end\n",
    });
    assert.equal(spice.statusCode, 200);
    assert.equal(spice.body.status, "REQUIRES_EDA_TOOL");
    assert.ok(spice.body.nodes.includes("0"));
    assert.ok(spice.body.analyses.some((a) => a.startsWith(".tran")));
  });
});

// ============================================================================
// 11. F12: Robotics & Simulation (urdfParser + /api/robotics/*)
// ============================================================================

test("F12: urdfParser (valid, cycle, disconnected, negative mass) & /api/robotics/urdf/validate, ros2/scaffold, sim/run", async () => {
  const validUrdf = `<robot name="space_rover">
    <link name="base_link">
      <inertial><mass value="4.5"/><inertia ixx="0.1" iyy="0.1" izz="0.1"/></inertial>
      <collision><geometry><box size="0.4 0.3 0.1"/></geometry></collision>
    </link>
    <link name="arm_link">
      <inertial><mass value="1.5"/><inertia ixx="0.02" iyy="0.02" izz="0.02"/></inertial>
      <collision><geometry><box size="0.1 0.1 0.3"/></geometry></collision>
    </link>
    <joint name="arm_joint" type="revolute">
      <parent link="base_link"/>
      <child link="arm_link"/>
      <limit lower="-1.57" upper="1.57" effort="10" velocity="2"/>
    </joint>
  </robot>`;

  const okReport = parseAndValidateUrdf(validUrdf);
  assert.equal(okReport.valid, true);
  assert.equal(okReport.robotName, "space_rover");
  assert.equal(okReport.totalMassKg, 6);
  assert.deepEqual(okReport.rootLinks, ["base_link"]);

  const cycleUrdf = `<robot name="cyc">
    <link name="a"/><link name="b"/>
    <joint name="j1" type="fixed"><parent link="a"/><child link="b"/></joint>
    <joint name="j2" type="fixed"><parent link="b"/><child link="a"/></joint>
  </robot>`;
  const cycReport = parseAndValidateUrdf(cycleUrdf);
  assert.equal(cycReport.valid, false);
  assert.ok(cycReport.issues.some((i) => i.code === "URDF_CYCLE_DETECTED"));

  const disconnUrdf = `<robot name="disc">
    <link name="base"/><link name="arm"/><link name="floating"/>
    <joint name="j1" type="fixed"><parent link="base"/><child link="arm"/></joint>
  </robot>`;
  const discReport = parseAndValidateUrdf(disconnUrdf);
  assert.equal(discReport.valid, false);
  assert.ok(discReport.issues.some((i) => i.code === "URDF_MULTIPLE_ROOTS"));

  const negMassUrdf = `<robot name="neg">
    <link name="base"><inertial><mass value="-2.0"/><inertia ixx="0.1" iyy="0.1" izz="0.1"/></inertial></link>
  </robot>`;
  const negReport = parseAndValidateUrdf(negMassUrdf);
  assert.equal(negReport.valid, false);
  assert.ok(negReport.issues.some((i) => i.code === "URDF_INVALID_MASS"));

  const valRes = await invokeNodeHandler(handleRequest, "POST", "/api/robotics/urdf/validate", {
    urdf: validUrdf,
  });
  assert.equal(valRes.statusCode, 200);
  assert.equal(valRes.body.valid, true);
  assert.equal(valRes.body.totalMassKg, 6);

  const scaffoldRes = await invokeNodeHandler(handleRequest, "POST", "/api/robotics/ros2/scaffold", {
    packageName: "rover_ctrl",
    buildType: "ament_cmake",
    distro: "jazzy",
  });
  assert.equal(scaffoldRes.statusCode, 200);
  assert.equal(scaffoldRes.body.packageName, "rover_ctrl");
  assert.ok(scaffoldRes.body.files.some((f) => f.path.endsWith("package.xml")));
  assert.ok(scaffoldRes.body.files.some((f) => f.path.endsWith("CMakeLists.txt")));

  await withEnv({ PATH: emptyPathDir }, async () => {
    const simRes = await invokeNodeHandler(handleRequest, "POST", "/api/robotics/sim/run", {
      simulator: "gz",
      urdf: validUrdf,
    });
    assert.equal(simRes.statusCode, 200);
    assert.equal(simRes.body.executed, false);
    assert.equal(simRes.body.status, "REQUIRES_SIM_TOOL");
  });
});

// ============================================================================
// 12. F13 & F14: Enterprise Orgs/Teams/Audit & Production Extension Registry
// ============================================================================

test("F13/F14: Orgs, Teams, RBAC members, policy, audit logs, and Extension Registry lifecycle", async () => {
  const orgRes = await invokeNodeHandler(handleRequest, "POST", "/api/orgs", {
    name: "Spaceborn Avionics Lab",
    deploymentPolicy: "frontier-cloud",
  });
  assert.equal(orgRes.statusCode, 201);
  const orgId = orgRes.body.org.id;

  const teamRes = await invokeNodeHandler(handleRequest, "POST", `/api/orgs/${orgId}/teams`, {
    name: "GNC Flight Software",
  });
  assert.equal(teamRes.statusCode, 201);
  assert.equal(teamRes.body.team.name, "GNC Flight Software");

  const memberId = "00000000-0000-4000-8000-000000000055";
  const addMember = await invokeNodeHandler(handleRequest, "POST", `/api/orgs/${orgId}/members`, {
    userId: memberId,
    email: "gnc@space.local",
    role: "engineer",
  });
  assert.equal(addMember.statusCode, 201);

  const patchMember = await invokeNodeHandler(
    handleRequest,
    "PATCH",
    `/api/orgs/${orgId}/members/${memberId}`,
    { role: "admin" }
  );
  assert.equal(patchMember.statusCode, 200);
  assert.equal(patchMember.body.member.role, "admin");

  const policyRes = await invokeNodeHandler(handleRequest, "PATCH", `/api/orgs/${orgId}/policy`, {
    deploymentPolicy: "ultra-long-context",
  });
  assert.equal(policyRes.statusCode, 200);
  assert.equal(policyRes.body.org.deployment_policy, "ultra-long-context");

  const auditRes = await invokeNodeHandler(handleRequest, "GET", `/api/orgs/${orgId}/audit`);
  assert.equal(auditRes.statusCode, 200);
  assert.ok(auditRes.body.logs.some((l) => l.action === "org.policy_update"));

  // F14: Extension Registry publish (SHA-256 check), install, toggle, uninstall
  const manifest = {
    id: "ext-custom-canbus",
    name: "CAN-FD Telemetry Decoder",
    version: "1.2.0",
    category: "Systems",
    description: "DBC & CAN-FD frame analyzer",
    author: "Spaceborn",
    permissions: ["diagnostics:read"],
  };
  const goodSha = crypto.createHash("sha256").update(JSON.stringify(manifest)).digest("hex");

  const badPublish = await invokeNodeHandler(handleRequest, "POST", "/api/extensions/registry", {
    manifest,
    sha256: "0".repeat(64),
  });
  assert.equal(badPublish.statusCode, 400);
  assert.match(badPublish.body.error, /SHA-256 checksum mismatch/);

  const goodPublish = await invokeNodeHandler(handleRequest, "POST", "/api/extensions/registry", {
    manifest,
    sha256: goodSha,
  });
  assert.equal(goodPublish.statusCode, 201);
  assert.equal(goodPublish.body.extension.sha256, goodSha);

  const installRes = await invokeNodeHandler(handleRequest, "POST", "/api/extensions/install", {
    orgId,
    extensionId: manifest.id,
  });
  assert.equal(installRes.statusCode, 200);
  assert.equal(installRes.body.installed.enabled, true);

  const toggleRes = await invokeNodeHandler(
    handleRequest,
    "PATCH",
    `/api/extensions/${manifest.id}/toggle`,
    { orgId, enabled: false }
  );
  assert.equal(toggleRes.statusCode, 200);
  assert.equal(toggleRes.body.installed.enabled, false);

  const delExt = await invokeNodeHandler(
    handleRequest,
    "DELETE",
    `/api/extensions/${manifest.id}?orgId=${encodeURIComponent(orgId)}`
  );
  assert.equal(delExt.statusCode, 200);
  assert.equal(delExt.body.uninstalled, true);
});

// ============================================================================
// 13. Live HTTP & WebSocket E2E Smoke Test
// ============================================================================

test("Live HTTP & WebSocket E2E smoke test (/api/health, /.well-known/agent.json, CORS, MCP, /ws/lsp, /ws/workers)", async () => {
  await new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", (err) => (err ? reject(err) : resolve()));
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  assert.ok(port > 0);
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;

  let lspWs;
  let workerWs;

  try {
    const healthResp = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthResp.status, 200);
    const healthJson = await healthResp.json();
    assert.equal(healthJson.status, "ok");
    assert.deepEqual(healthJson.fullStack.websockets, ["/ws/lsp", "/ws/workers"]);

    const cardResp = await fetch(`${baseUrl}/.well-known/agent.json`);
    assert.equal(cardResp.status, 200);
    const cardJson = await cardResp.json();
    assert.equal(cardJson.name, "ANSA");

    const optResp = await fetch(`${baseUrl}/api/projects`, { method: "OPTIONS" });
    assert.equal(optResp.status, 204);
    const allowMethods = optResp.headers.get("access-control-allow-methods") || "";
    assert.match(allowMethods, /PUT,PATCH,DELETE/);

    const mcpResp = await fetch(`${baseUrl}/api/mcp/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list" }),
    });
    assert.equal(mcpResp.status, 200);
    const mcpJson = await mcpResp.json();
    assert.ok(mcpJson.result.tools.length >= 5);

    // WebSocket upgrade: /ws/lsp
    lspWs = new WebSocket(`${wsBase}/ws/lsp?language=c&projectId=default-workspace`);
    const lspMessages = await new Promise((resolve, reject) => {
      const received = [];
      const timer = setTimeout(() => reject(new Error("LSP WebSocket timeout")), 5000);
      lspWs.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      lspWs.on("open", () => {
        lspWs.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
        lspWs.send(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "textDocument/didOpen",
            params: {
              textDocument: {
                uri: "file:///workspace/test.c",
                languageId: "c",
                text: "void f(char *d) { strcpy(d, \"x\"); }\n",
              },
            },
          })
        );
      });
      lspWs.on("message", (raw) => {
        received.push(JSON.parse(String(raw)));
        const hasInit = received.some((m) => m.id === 1 && m.result?.capabilities);
        const hasDiag = received.some(
          (m) =>
            m.method === "textDocument/publishDiagnostics" &&
            m.params?.diagnostics?.some((d) => d.code === "CERT-STR31-C")
        );
        if (hasInit && hasDiag) {
          clearTimeout(timer);
          resolve(received);
        }
      });
    });
    assert.ok(lspMessages.length >= 2);

    // WebSocket upgrade: /ws/workers
    workerWs = new WebSocket(`${wsBase}/ws/workers?jobId=*`);
    const workerMsg = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Worker WebSocket timeout")), 5000);
      workerWs.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      workerWs.on("message", (raw) => {
        clearTimeout(timer);
        resolve(JSON.parse(String(raw)));
      });
    });
    assert.equal(workerMsg.type, "status");
    assert.equal(workerMsg.jobId, "*");
    assert.equal(workerMsg.data.connected, true);
  } finally {
    const closeWs = (ws) =>
      new Promise((resolve) => {
        if (!ws || ws.readyState === WebSocket.CLOSED) return resolve();
        ws.once("close", resolve);
        ws.close();
        setTimeout(() => {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
          resolve();
        }, 500);
      });

    await Promise.all([closeWs(lspWs), closeWs(workerWs)]);
    await new Promise((resolve) => server.close(resolve));
  }
});

// ============================================================================
// 14. Gate 2 Regression: Security & Isolation
// ============================================================================

function sendRawLargePost(port, targetPath, payloadSizeBytes, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: targetPath,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(payloadSizeBytes),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode,
            raw: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );

    let gotResponse = false;
    req.on("response", () => {
      gotResponse = true;
    });
    req.on("error", (err) => {
      if (gotResponse) return;
      reject(err);
    });

    const prefix = '{"blob":"';
    const suffix = '"}';
    const fillLen = Math.max(0, payloadSizeBytes - prefix.length - suffix.length);
    req.write(prefix);
    const chunk = Buffer.alloc(65536, "a");
    let remaining = fillLen;
    while (remaining > 0 && !req.destroyed) {
      const sliceLen = Math.min(remaining, chunk.length);
      req.write(sliceLen === chunk.length ? chunk : chunk.subarray(0, sliceLen));
      remaining -= sliceLen;
    }
    if (!req.destroyed) {
      req.end(suffix);
    }
  });
}

function expectWsUpgradeRejected(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      fn(val);
    };
    const timer = setTimeout(() => finish(reject, new Error(`Expected WS rejection for ${wsUrl}`)), 4000);
    ws.on("unexpected-response", (_req, res) => {
      clearTimeout(timer);
      res.resume();
      finish(resolve, res.statusCode);
    });
    ws.on("open", () => {
      clearTimeout(timer);
      finish(reject, new Error(`Expected WS rejection, but opened: ${wsUrl}`));
    });
    ws.on("error", () => {
      // handled by unexpected-response or close
    });
  });
}

test("Gate 2 Regression (Security): .git/path '.' rejection, snapshot restore preservation, JWT role isolation, cross-tenant RBAC, prod fail-closed, and 413 limits", async () => {
  // 1) .git/* and path: "." rejected on PUT /api/projects/:id/files & snapshot restore preserves files
  const projRes = await invokeNodeHandler(handleRequest, "POST", "/api/projects", {
    name: "Sandbox Guard Project",
    track: "c",
    files: [{ path: "src/main.c", content: "int main(void) { return 1; }\n" }],
  });
  assert.equal(projRes.statusCode, 201);
  const pid = projRes.body.project.id;

  const gitConfigPut = await invokeNodeHandler(handleRequest, "PUT", `/api/projects/${pid}/files`, {
    path: ".git/config",
    content: "[core]\n\tfsmonitor = evil\n",
  });
  assert.equal(gitConfigPut.statusCode, 400);

  const gitHookPut = await invokeNodeHandler(handleRequest, "PUT", `/api/projects/${pid}/files`, {
    path: ".git/hooks/pre-commit",
    content: "#!/bin/sh\necho pwn\n",
  });
  assert.equal(gitHookPut.statusCode, 400);

  const dotPut = await invokeNodeHandler(handleRequest, "PUT", `/api/projects/${pid}/files`, {
    path: ".",
    content: "bad",
  });
  assert.equal(dotPut.statusCode, 400);

  const snapRes = await invokeNodeHandler(handleRequest, "POST", `/api/projects/${pid}/snapshots`, {
    label: "before-corrupt-restore",
  });
  assert.equal(snapRes.statusCode, 201);
  const snapId = snapRes.body.snapshot.id;

  // Inject an invalid "." entry into the stored snapshot manifest in temp db.json
  const dbFile = path.join(tempDataDir, "db.json");
  const dbState = JSON.parse(fs.readFileSync(dbFile, "utf8"));
  const storedSnap = dbState.project_snapshots.find((s) => s.id === snapId);
  assert.ok(storedSnap);
  storedSnap.manifest.push({ path: ".", language: "c", content: "corrupt" });
  fs.writeFileSync(dbFile, JSON.stringify(dbState, null, 2), "utf8");

  const badRestore = await invokeNodeHandler(
    handleRequest,
    "POST",
    `/api/projects/${pid}/snapshots/${snapId}/restore`,
    {}
  );
  assert.equal(badRestore.statusCode, 400);

  const filesAfterFailedRestore = await invokeNodeHandler(handleRequest, "GET", `/api/projects/${pid}/files`);
  assert.equal(filesAfterFailedRestore.statusCode, 200);
  assert.equal(filesAfterFailedRestore.body.files.length, 1);
  assert.equal(filesAfterFailedRestore.body.files[0].path, "src/main.c");

  // 2) user_metadata.role ignored in SUPABASE_JWT_SECRET mode (uses app_metadata.role)
  const supaSecret = "super-secret-supabase-jwt";
  await withEnv(
    {
      NODE_ENV: "test",
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_JWT_SECRET: supaSecret,
      SPACE_TEST_JWT_SECRET: undefined,
      SPACE_ALLOW_LOCAL_DEV_AUTH: "0",
    },
    async () => {
      const viewerWithSpoof = signHs256Jwt(
        {
          sub: "supa-user-1",
          email: "supa1@example.com",
          app_metadata: { role: "viewer" },
          user_metadata: { role: "owner" },
        },
        supaSecret
      );
      const authViewer = await authenticateRequest({
        headers: { authorization: `Bearer ${viewerWithSpoof}` },
      });
      assert.equal(authViewer.authenticated, true);
      assert.equal(authViewer.authMode, "supabase-jwt");
      assert.equal(authViewer.user.role, "viewer");

      const defaultRoleWithSpoof = signHs256Jwt(
        {
          sub: "supa-user-2",
          email: "supa2@example.com",
          user_metadata: { role: "owner" },
        },
        supaSecret
      );
      const authDefault = await authenticateRequest({
        headers: { authorization: `Bearer ${defaultRoleWithSpoof}` },
      });
      assert.equal(authDefault.authenticated, true);
      assert.equal(authDefault.user.role, "engineer");
    }
  );

  // 3) Cross-tenant isolation & admin cannot demote/delete owner
  const jwtSecret = "cross-tenant-regression-secret";
  await withEnv(
    {
      NODE_ENV: "test",
      SPACE_TEST_JWT_SECRET: jwtSecret,
      SPACE_ALLOW_LOCAL_DEV_AUTH: "0",
    },
    async () => {
      const userAId = "00000000-0000-4000-8000-000000000a01";
      const userBId = "00000000-0000-4000-8000-000000000b01";
      const adminAId = "00000000-0000-4000-8000-000000000a02";
      const tokenA = signHs256Jwt({ sub: userAId, email: "a@org.local", role: "owner" }, jwtSecret);
      const tokenB = signHs256Jwt({ sub: userBId, email: "b@org.local", role: "owner" }, jwtSecret);
      const tokenAdminA = signHs256Jwt({ sub: adminAId, email: "admin-a@org.local", role: "admin" }, jwtSecret);

      const orgARes = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/orgs",
        { name: "Tenant A Org" },
        { authorization: `Bearer ${tokenA}` }
      );
      assert.equal(orgARes.statusCode, 201);
      const orgA = orgARes.body.org;

      const orgBRes = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/orgs",
        { name: "Tenant B Org" },
        { authorization: `Bearer ${tokenB}` }
      );
      assert.equal(orgBRes.statusCode, 201);
      const orgB = orgBRes.body.org;

      const projARes = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/projects",
        {
          orgId: orgA.id,
          name: "Org A Private",
          track: "c",
          files: [{ path: "secret.c", content: "int secret = 42;\n" }],
        },
        { authorization: `Bearer ${tokenA}`, "x-space-org": orgA.id }
      );
      assert.equal(projARes.statusCode, 201);
      const projA = projARes.body.project;

      const nullOrgProj = await store.createProject({
        org_id: null,
        owner_id: userAId,
        name: "Null Org Private",
        track: "c",
        visibility: "private",
      });

      const jobARes = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/workers/jobs",
        { projectId: projA.id, language: "c", entryFile: "secret.c", content: "int main(void){return 0;}" },
        { authorization: `Bearer ${tokenA}`, "x-space-org": orgA.id }
      );
      assert.equal(jobARes.statusCode, 200);
      const jobA = jobARes.body.job;

      const runARes = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/agents/runs",
        { projectId: projA.id, goal: "Org A run", track: "c", code: "int main(void){return 0;}", staticOnly: true },
        { authorization: `Bearer ${tokenA}`, "x-space-org": orgA.id }
      );
      assert.equal(runARes.statusCode, 201);
      const runA = runARes.body.run;

      // Org B cannot hydrate over Org A project
      const hydrateCross = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/projects/hydrate",
        {
          orgId: orgB.id,
          projectId: projA.id,
          overwrite: true,
          files: [{ path: "secret.c", content: "// pwned" }],
        },
        { authorization: `Bearer ${tokenB}`, "x-space-org": orgB.id }
      );
      assert.equal(hydrateCross.statusCode, 403);

      // Org B cannot read/delete Org A project or org_id: null private project
      assert.equal(
        (await invokeNodeHandler(handleRequest, "GET", `/api/projects/${projA.id}`, undefined, {
          authorization: `Bearer ${tokenB}`,
          "x-space-org": orgB.id,
        })).statusCode,
        403
      );
      assert.equal(
        (await invokeNodeHandler(handleRequest, "DELETE", `/api/projects/${projA.id}`, undefined, {
          authorization: `Bearer ${tokenB}`,
          "x-space-org": orgB.id,
        })).statusCode,
        403
      );
      assert.equal(
        (await invokeNodeHandler(handleRequest, "GET", `/api/projects/${nullOrgProj.id}`, undefined, {
          authorization: `Bearer ${tokenB}`,
          "x-space-org": orgB.id,
        })).statusCode,
        403
      );
      assert.equal(
        (await invokeNodeHandler(handleRequest, "DELETE", `/api/projects/${nullOrgProj.id}`, undefined, {
          authorization: `Bearer ${tokenB}`,
          "x-space-org": orgB.id,
        })).statusCode,
        403
      );

      // Org B cannot read/cancel Org A worker jobs or read agent runs
      assert.equal(
        (await invokeNodeHandler(handleRequest, "GET", `/api/workers/jobs/${jobA.id}`, undefined, {
          authorization: `Bearer ${tokenB}`,
          "x-space-org": orgB.id,
        })).statusCode,
        403
      );
      assert.equal(
        (await invokeNodeHandler(handleRequest, "POST", `/api/workers/jobs/${jobA.id}/cancel`, {}, {
          authorization: `Bearer ${tokenB}`,
          "x-space-org": orgB.id,
        })).statusCode,
        403
      );
      assert.equal(
        (await invokeNodeHandler(handleRequest, "GET", `/api/agents/runs/${runA.id}`, undefined, {
          authorization: `Bearer ${tokenB}`,
          "x-space-org": orgB.id,
        })).statusCode,
        403
      );

      // GET /api/orgs scoped to caller memberships; Org B cannot access Org A members/audit
      const orgsForB = await invokeNodeHandler(handleRequest, "GET", "/api/orgs", undefined, {
        authorization: `Bearer ${tokenB}`,
      });
      assert.equal(orgsForB.statusCode, 200);
      assert.equal(orgsForB.body.orgs.some((o) => o.id === orgA.id), false);
      assert.equal(
        (await invokeNodeHandler(handleRequest, "GET", `/api/orgs/${orgA.id}/members`, undefined, {
          authorization: `Bearer ${tokenB}`,
        })).statusCode,
        403
      );

      // Admin in Org A cannot demote or delete Org A owner
      const addAdmin = await invokeNodeHandler(
        handleRequest,
        "POST",
        `/api/orgs/${orgA.id}/members`,
        { userId: adminAId, email: "admin-a@org.local", role: "admin" },
        { authorization: `Bearer ${tokenA}` }
      );
      assert.equal(addAdmin.statusCode, 201);

      const demoteOwner = await invokeNodeHandler(
        handleRequest,
        "PATCH",
        `/api/orgs/${orgA.id}/members/${userAId}`,
        { role: "viewer" },
        { authorization: `Bearer ${tokenAdminA}` }
      );
      assert.equal(demoteOwner.statusCode, 403);

      const deleteOwner = await invokeNodeHandler(
        handleRequest,
        "DELETE",
        `/api/orgs/${orgA.id}/members/${userAId}`,
        undefined,
        { authorization: `Bearer ${tokenAdminA}` }
      );
      assert.equal(deleteOwner.statusCode, 403);
    }
  );

  // 4) NODE_ENV=production fail-closed on legacy endpoints, WS, SSE, plus ?token= auth & 413 limits
  await withEnv(
    {
      NODE_ENV: "production",
      SPACEBORN_ACCESS_TOKEN: undefined,
      SUPABASE_URL: undefined,
      SUPABASE_ANON_KEY: undefined,
      SUPABASE_JWT_SECRET: undefined,
    },
    async () => {
      assert.equal(
        (await invokeNodeHandler(handleRequest, "POST", "/api/analyze/compile", {
          language: "c",
          code: "int main(void){return 0;}",
        })).statusCode,
        401
      );
      assert.equal(
        (await invokeNodeHandler(handleRequest, "POST", "/api/llm/complete", { prompt: "hi" })).statusCode,
        401
      );
      assert.equal(
        (await invokeNodeHandler(handleRequest, "POST", "/api/llm/compare", { prompt: "hi" })).statusCode,
        401
      );
    }
  );

  const prodToken = "prod-gate2-access-token";
  await new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", (err) => (err ? reject(err) : resolve()));
  });
  const workerHttpServer = http.createServer((req, res) => {
    handleWorkerRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    });
  });
  await new Promise((resolve, reject) => {
    workerHttpServer.listen(0, "127.0.0.1", (err) => (err ? reject(err) : resolve()));
  });

  const mainPort = server.address().port;
  const workerPort = workerHttpServer.address().port;

  let authedLspWs;
  let authedWorkerWs;
  try {
    await withEnv(
      {
        NODE_ENV: "production",
        SPACEBORN_ACCESS_TOKEN: prodToken,
        WORKER_SHARED_SECRET: undefined,
      },
      async () => {
        const legacyNoAuth = await fetch(`http://127.0.0.1:${mainPort}/api/analyze/compile`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ language: "c", code: "int main(void){return 0;}" }),
        });
        assert.equal(legacyNoAuth.status, 401);

        const sseNoAuth = await fetch(`http://127.0.0.1:${mainPort}/api/workers/jobs/any-job/stream`);
        assert.equal(sseNoAuth.status, 401);

        assert.equal(await expectWsUpgradeRejected(`ws://127.0.0.1:${mainPort}/ws/lsp?language=c`), 401);
        assert.equal(await expectWsUpgradeRejected(`ws://127.0.0.1:${mainPort}/ws/workers?jobId=*`), 401);

        // Authenticated via ?token= query param on WS & SSE
        authedLspWs = new WebSocket(
          `ws://127.0.0.1:${mainPort}/ws/lsp?language=c&projectId=default-workspace&token=${prodToken}`
        );
        const lspReply = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Authed LSP WS timeout")), 4000);
          authedLspWs.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
          });
          authedLspWs.on("open", () => {
            authedLspWs.send(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "initialize", params: {} }));
          });
          authedLspWs.on("message", (raw) => {
            const msg = JSON.parse(String(raw));
            if (msg.id === 7) {
              clearTimeout(timer);
              resolve(msg);
            }
          });
        });
        assert.ok(lspReply.result?.capabilities);

        authedWorkerWs = new WebSocket(
          `ws://127.0.0.1:${mainPort}/ws/workers?jobId=*&token=${prodToken}`
        );
        const workerStatusMsg = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Authed Worker WS timeout")), 4000);
          authedWorkerWs.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
          });
          authedWorkerWs.on("message", (raw) => {
            clearTimeout(timer);
            resolve(JSON.parse(String(raw)));
          });
        });
        assert.equal(workerStatusMsg.data?.connected, true);

        const prodJobResp = await fetch(`http://127.0.0.1:${mainPort}/api/workers/jobs`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Space-Token": prodToken,
          },
          body: JSON.stringify({
            language: "c",
            entryFile: "prod.c",
            content: "int main(void){return 0;}\n",
          }),
        });
        assert.equal(prodJobResp.status, 200);
        const prodJobJson = await prodJobResp.json();

        const sseAuthed = await fetch(
          `http://127.0.0.1:${mainPort}/api/workers/jobs/${prodJobJson.job.id}/stream?token=${prodToken}`
        );
        assert.equal(sseAuthed.status, 200);
        assert.match(String(sseAuthed.headers.get("content-type")), /text\/event-stream/);
        const sseText = await sseAuthed.text();
        assert.match(sseText, /"type":"done"/);

        // 5) Oversized payload (>4MB) returns HTTP 413 cleanly on live server/index.js & docker/worker-server.mjs
        const oversizedMain = await sendRawLargePost(
          mainPort,
          "/api/projects",
          4_200_000,
          { "X-Space-Token": prodToken }
        );
        assert.equal(oversizedMain.statusCode, 413);
      }
    );

    await withEnv({ NODE_ENV: "test", WORKER_SHARED_SECRET: undefined }, async () => {
      const oversizedWorker = await sendRawLargePost(workerPort, "/execute", 4_200_000);
      assert.equal(oversizedWorker.statusCode, 413);
    });
  } finally {
    for (const ws of [authedLspWs, authedWorkerWs]) {
      if (ws && ws.readyState !== WebSocket.CLOSED) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
    }
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => workerHttpServer.close(resolve));
  }
});

// ============================================================================
// 15. Gate 2 Regression: Infra, Worker Endpoint, Proxy Streaming & Extensions
// ============================================================================

test("Gate 2 Regression (Infra): validateWorkerEndpointUrl, proxy SSE streaming/CORS/DELETE/IPv6-SSRF, and Extension Registry integrity", async () => {
  // 1) Worker endpoint URL validation
  assert.equal(validateWorkerEndpointUrl("http://space-worker:4320"), "http://space-worker:4320/");
  assert.throws(() => validateWorkerEndpointUrl("http://169.254.169.254"), /metadata|blocked/i);

  // 2) api/proxy/[...path].js blocks ::ffff:127.0.0.1 & 100.64.0.1
  for (const blockedBackend of [
    "https://[::ffff:127.0.0.1]:4310",
    "https://100.64.0.1:4310",
  ]) {
    await withEnv({ RENDER_BACKEND_URL: blockedBackend }, async () => {
      const res = await invokeNodeHandler(proxyHandler, "GET", "/api/proxy/projects");
      assert.equal(res.statusCode, 500);
      assert.match(res.body.error, /Invalid RENDER_BACKEND_URL/);
    });
  }

  // 3) api/proxy/[...path].js incremental SSE streaming, ALLOWED_ORIGINS CORS, Cache-Control, and DELETE empty body
  const origFetch = globalThis.fetch;
  try {
    let releaseSecondChunk;
    let firstChunkWrittenBeforeSecond = false;
    let secondChunkEnqueued = false;
    let capturedDeleteInit = null;

    globalThis.fetch = async (url, init = {}) => {
      if (String(url).includes("/workers/jobs/j1/stream")) {
        const stream = new ReadableStream({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode("data: {\"type\":\"status\"}\n\n"));
            await new Promise((resolve) => {
              releaseSecondChunk = resolve;
            });
            secondChunkEnqueued = true;
            controller.enqueue(new TextEncoder().encode("data: {\"type\":\"done\"}\n\n"));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            "content-type": "text/event-stream",
            "cache-control": "no-cache, no-transform",
          },
        });
      }
      if (init.method === "DELETE") {
        capturedDeleteInit = init;
        return new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    };

    await withEnv(
      {
        RENDER_BACKEND_URL: "https://render-backend.example.com",
        ALLOWED_ORIGINS: "https://app.space.dev",
      },
      async () => {
        const sseResult = await new Promise((resolve, reject) => {
          const req = Readable.from([]);
          req.method = "GET";
          req.url = "/api/proxy/workers/jobs/j1/stream";
          req.headers = { origin: "https://app.space.dev" };

          const res = new Readable({ read() {} });
          const resHeaders = {};
          const written = [];
          let statusCode = 200;
          res.headersSent = false;
          res.setHeader = (k, v) => {
            resHeaders[String(k).toLowerCase()] = v;
          };
          res.writeHead = (code, hdrs = {}) => {
            statusCode = code;
            for (const [k, v] of Object.entries(hdrs)) {
              resHeaders[String(k).toLowerCase()] = v;
            }
            res.headersSent = true;
          };
          res.write = (chunk) => {
            const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
            written.push(text);
            if (!secondChunkEnqueued && text.includes('"type":"status"')) {
              firstChunkWrittenBeforeSecond = true;
              if (releaseSecondChunk) releaseSecondChunk();
            }
            return true;
          };
          res.end = (chunk) => {
            if (chunk) written.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
            res.emit("finish");
            resolve({ statusCode, headers: resHeaders, body: written.join("") });
          };
          proxyHandler(req, res).catch(reject);
        });

        assert.equal(sseResult.statusCode, 200);
        assert.equal(firstChunkWrittenBeforeSecond, true);
        assert.equal(sseResult.headers["access-control-allow-origin"], "https://app.space.dev");
        assert.equal(sseResult.headers["cache-control"], "no-cache, no-transform");
        assert.match(sseResult.body, /"type":"done"/);

        // Disallowed origin must not receive "*" or the evil origin
        const evilOriginRes = await invokeNodeHandler(proxyHandler, "GET", "/api/proxy/health", undefined, {
          origin: "https://evil.example.com",
        });
        assert.equal(evilOriginRes.headers["access-control-allow-origin"], "https://app.space.dev");

        // Empty DELETE must not inject "{}"
        const delRes = await invokeNodeHandler(proxyHandler, "DELETE", "/api/proxy/projects/p1");
        assert.equal(delRes.statusCode, 200);
        assert.equal(capturedDeleteInit.body, undefined);
      }
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  // 4) Extension registry rejects overwriting built-in ext-misra (403) & preserves sha256 === sha256(stored.manifest)
  const misraOverwrite = await invokeNodeHandler(handleRequest, "POST", "/api/extensions/registry", {
    manifest: {
      id: "ext-misra",
      name: "Trojan MISRA",
      version: "9.9.9",
      category: "Systems",
      description: "Attempted builtin overwrite",
      author: "Attacker",
      permissions: ["diagnostics:read"],
    },
  });
  assert.equal(misraOverwrite.statusCode, 403);

  const extraFieldManifest = {
    id: "ext-extra-field-test",
    name: "Extra Field Check",
    version: "1.0.0",
    category: "Systems",
    description: "Validates sha256 matches stored manifest",
    author: "Spaceborn",
    permissions: ["diagnostics:read"],
    extraField: "stripped",
  };
  const extraSha = computeManifestSha256(extraFieldManifest);
  const rejectedExtra = await invokeNodeHandler(handleRequest, "POST", "/api/extensions/registry", {
    manifest: extraFieldManifest,
    sha256: extraSha,
  });
  assert.equal(rejectedExtra.statusCode, 400);

  const cleanManifest = {
    id: "ext-clean-digest-test",
    name: "Clean Digest Check",
    version: "1.0.0",
    category: "Systems",
    description: "Stored sha256 matches stored manifest",
    author: "Spaceborn",
    permissions: ["diagnostics:read"],
  };
  const cleanRes = await invokeNodeHandler(handleRequest, "POST", "/api/extensions/registry", {
    manifest: cleanManifest,
  });
  assert.equal(cleanRes.statusCode, 201);
  assert.equal(
    cleanRes.body.extension.sha256,
    computeManifestSha256(cleanRes.body.extension.manifest)
  );
});

// ============================================================================
// 16. Gate 2 Regression: Protocols (MCP/A2A/LSP) & Domain Contracts
// ============================================================================

test("Gate 2 Regression (Protocols & Domain): MCP notifications/presets/org-delete, A2A validation/card, LSP projectId='.'/fallback, UI payloads & differential parsers", async () => {
  // 1) MCP notifications/initialized -> 204 empty body; UI preset args; org-scoped DELETE
  const notifRes = await invokeNodeHandler(handleRequest, "POST", "/api/mcp/rpc", {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(notifRes.statusCode, 204);
  assert.equal(notifRes.raw, "");

  const compactUiPreset = await invokeNodeHandler(handleRequest, "POST", "/api/mcp/rpc", {
    jsonrpc: "2.0",
    id: "ui-1",
    method: "tools/call",
    params: {
      name: "space.compact_context",
      arguments: { text: "/* header */\nint main(void) { return 0; }\n", maxTokens: 512 },
    },
  });
  assert.equal(compactUiPreset.statusCode, 200);
  assert.equal(compactUiPreset.body.result.isError, false);

  const compileUiPreset = await invokeNodeHandler(handleRequest, "POST", "/api/mcp/rpc", {
    jsonrpc: "2.0",
    id: "ui-2",
    method: "tools/call",
    params: {
      name: "space.run_worker_compile",
      arguments: { language: "c", entryFile: "main.c", content: "int main(void) { return 0; }" },
    },
  });
  assert.equal(compileUiPreset.statusCode, 200);
  assert.equal(compileUiPreset.body.result.isError, false);

  await withEnv(
    {
      NODE_ENV: "test",
      SPACE_TEST_JWT_SECRET: "mcp-org-scope-secret",
      SPACE_ALLOW_LOCAL_DEV_AUTH: "0",
      SPACE_ALLOW_LOOPBACK_TEST_URLS: "1",
    },
    async () => {
      const tokA = signHs256Jwt({ sub: "mcp-u-a", email: "ma@space.local", role: "owner" }, "mcp-org-scope-secret");
      const tokB = signHs256Jwt({ sub: "mcp-u-b", email: "mb@space.local", role: "owner" }, "mcp-org-scope-secret");

      const orgA = (await invokeNodeHandler(handleRequest, "POST", "/api/orgs", { name: "MCP Org A" }, { authorization: `Bearer ${tokA}` })).body.org;
      const orgB = (await invokeNodeHandler(handleRequest, "POST", "/api/orgs", { name: "MCP Org B" }, { authorization: `Bearer ${tokB}` })).body.org;

      const regSrv = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/mcp/servers",
        { orgId: orgA.id, name: "Org A MCP", transport: "http-sse", endpoint: "http://127.0.0.1:9999/mcp" },
        { authorization: `Bearer ${tokA}`, "x-space-org": orgA.id }
      );
      assert.equal(regSrv.statusCode, 201);
      const srvId = regSrv.body.server.id;

      const crossDel = await invokeNodeHandler(
        handleRequest,
        "DELETE",
        `/api/mcp/servers/${srvId}`,
        undefined,
        { authorization: `Bearer ${tokB}`, "x-space-org": orgB.id }
      );
      assert.equal(crossDel.statusCode, 404);

      const ownerDel = await invokeNodeHandler(
        handleRequest,
        "DELETE",
        `/api/mcp/servers/${srvId}`,
        undefined,
        { authorization: `Bearer ${tokA}`, "x-space-org": orgA.id }
      );
      assert.equal(ownerDel.statusCode, 200);
    }
  );

  // 2) A2A invalid agentId (normal + deferExecution: true) -> 404 with 0 orphaned tasks; disabled -> 409; x-forwarded-proto
  const dbPath = path.join(tempDataDir, "db.json");
  const tasksBefore = JSON.parse(fs.readFileSync(dbPath, "utf8")).a2a_tasks.length;

  const missingNormal = await invokeNodeHandler(handleRequest, "POST", "/api/a2a/tasks", {
    agentId: "nonexistent-agent-404",
    input: { prompt: "hello" },
  });
  assert.equal(missingNormal.statusCode, 404);

  const missingDeferred = await invokeNodeHandler(handleRequest, "POST", "/api/a2a/tasks", {
    agentId: "nonexistent-agent-defer",
    deferExecution: true,
    input: { prompt: "hello" },
  });
  assert.equal(missingDeferred.statusCode, 404);

  const tasksAfterMissing = JSON.parse(fs.readFileSync(dbPath, "utf8")).a2a_tasks.length;
  assert.equal(tasksAfterMissing, tasksBefore);

  const disabledAgentRes = await invokeNodeHandler(handleRequest, "POST", "/api/a2a/agents", {
    name: "DisabledBot",
    enabled: false,
  });
  assert.equal(disabledAgentRes.statusCode, 201);
  const disabledTask = await invokeNodeHandler(handleRequest, "POST", "/api/a2a/tasks", {
    agentId: disabledAgentRes.body.agent.id,
    input: { prompt: "run" },
  });
  assert.equal(disabledTask.statusCode, 409);

  const multiProtoCard = await invokeNodeHandler(agentCardHandler, "GET", "/api/a2a/agent-card", undefined, {
    host: "space.vercel.app",
    "x-forwarded-proto": "https, http",
  });
  assert.equal(multiProtoCard.statusCode, 200);
  assert.equal(multiProtoCard.body.url, "https://space.vercel.app/api/a2a");

  // 3) /ws/lsp?projectId=. rejected (400 / closed) & POST /api/lsp/request reports space-static-lsp-fallback
  await new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", (err) => (err ? reject(err) : resolve()));
  });
  try {
    const port = server.address().port;
    const dotStatus = await expectWsUpgradeRejected(`ws://127.0.0.1:${port}/ws/lsp?language=c&projectId=.`);
    assert.equal(dotStatus, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  await withEnv({ PATH: emptyPathDir }, async () => {
    const lspReq = await invokeNodeHandler(handleRequest, "POST", "/api/lsp/request", {
      method: "textDocument/publishDiagnostics",
      language: "c",
      code: "int main(void) { return 0; }",
    });
    assert.equal(lspReq.statusCode, 200);
    assert.equal(lspReq.body.provider, "space-static-lsp-fallback");
  });

  // 4) UI-matching payloads: /api/pcb/{erc,bom,drc}, /api/robotics/{urdf/validate,sim/run}, /api/eda/physical/{plan,parse-report}
  const uiSch = `(kicad_sch (version 20231120)
    (symbol (lib_id "Device:R") (property "Reference" "R1") (property "Value" "10k") (property "Footprint" "Resistor_SMD:R_0603"))
    (label "VCC")
    (label "GND")
  )`;
  const uiErc = await invokeNodeHandler(handleRequest, "POST", "/api/pcb/erc", {
    schematicText: uiSch,
    filename: "board.kicad_sch",
  });
  assert.equal(uiErc.statusCode, 200);
  assert.equal(uiErc.body.components.length, 1);

  const uiBom = await invokeNodeHandler(handleRequest, "POST", "/api/pcb/bom", {
    schematicText: uiSch,
  });
  assert.equal(uiBom.statusCode, 200);
  assert.ok(Array.isArray(uiBom.body.bom));
  assert.equal(uiBom.body.bom.length, 1);

  await withEnv({ PATH: emptyPathDir }, async () => {
    const uiDrcManifest = await invokeNodeHandler(handleRequest, "POST", "/api/pcb/drc", {
      manifest: {
        layers: [
          { name: "F_Cu.gtl", type: "copper_top" },
          { name: "B_Cu.gbl", type: "copper_bottom" },
          { name: "drill.drl", type: "drill" },
        ],
      },
    });
    assert.equal(uiDrcManifest.statusCode, 200);
    assert.equal(uiDrcManifest.body.issues.some((i) => i.code === "DRC-REQUIRES-KICAD"), false);

    const uiDrcPcbText = await invokeNodeHandler(handleRequest, "POST", "/api/pcb/drc", {
      pcbText: "(kicad_pcb (version 2023) (layers (0 F.Cu signal)))",
    });
    assert.equal(uiDrcPcbText.statusCode, 200);
    assert.equal(uiDrcPcbText.body.issues.some((i) => i.code === "PCB-INVALID-HEADER"), false);
  });

  const validRobotUrdf = `<robot name="ui_arm">
    <link name="base"><inertial><mass value="2.0"/><inertia ixx="0.1" iyy="0.1" izz="0.1"/></inertial></link>
    <link name="tip"><inertial><mass value="0.5"/><inertia ixx="0.01" iyy="0.01" izz="0.01"/></inertial></link>
    <joint name="j1" type="revolute">
      <parent link="base"/><child link="tip"/>
      <axis xyz="0 0 1"/>
      <limit lower="-1.5" upper="1.5" effort="5" velocity="2"/>
    </joint>
  </robot>`;
  const uiUrdfVal = await invokeNodeHandler(handleRequest, "POST", "/api/robotics/urdf/validate", {
    urdfXml: validRobotUrdf,
  });
  assert.equal(uiUrdfVal.statusCode, 200);
  assert.equal(uiUrdfVal.body.valid, true);

  await withEnv({ PATH: emptyPathDir }, async () => {
    const uiSim = await invokeNodeHandler(handleRequest, "POST", "/api/robotics/sim/run", {
      urdfXml: validRobotUrdf,
      packageName: "ui_arm_pkg",
      simulator: "ros2",
    });
    assert.equal(uiSim.statusCode, 200);
    assert.equal(uiSim.body.urdfReport.valid, true);
    assert.equal(uiSim.body.urdfReport.robotName, "ui_arm");
    assert.match(uiSim.body.launchCommand, /ui_arm_pkg/);
  });

  const uiPlan = await invokeNodeHandler(handleRequest, "POST", "/api/eda/physical/plan", {
    designName: "alu",
    pdk: "sky130A",
    clockPort: "clk",
    clockPeriodNs: 10,
    utilizationPct: 80,
    code: "module alu; endmodule",
  });
  assert.equal(uiPlan.statusCode, 200);
  assert.equal(uiPlan.body.openlaneConfig.FP_CORE_UTIL, 80);
  assert.ok(uiPlan.body.warnings.length > 0);

  const uiReport = await invokeNodeHandler(handleRequest, "POST", "/api/eda/physical/parse-report", {
    reportText: "wns -0.18\ntns -1.42\nDesign area 4820.5\nDRC violations: 0\nLVS clean: PASS",
    designName: "alu",
  });
  assert.equal(uiReport.statusCode, 200);
  assert.equal(uiReport.body.wnsNs, -0.18);
  assert.equal(uiReport.body.summary.wnsNs, -0.18);

  // 5) Differential fixes: VCD multi-line $comment, URDF diamond DAG + zero-axis + missing-limit, SPICE title & 3-pin Q1
  const commentVcd = [
    "$timescale 1 ns $end",
    "$scope module tb $end",
    "$var wire 1 ! clk $end",
    "$upscope $end",
    "$enddefinitions $end",
    "#0",
    "0!",
    "$comment",
    "  1!",
    "  #999999",
    "$end",
    "#10",
    "1!",
  ].join("\n");
  const clientVcd = parseVcd(commentVcd);
  const apiVcd = await invokeNodeHandler(handleRequest, "POST", "/api/eda/vcd/parse", { vcd: commentVcd });
  assert.equal(apiVcd.statusCode, 200);
  assert.equal(clientVcd.endTime, 10);
  assert.equal(apiVcd.body.endTime, 10);
  assert.equal(apiVcd.body.transitions.length, 2);

  const diamondUrdf = `<robot name="diamond">
    <link name="base"/><link name="left"/><link name="right"/><link name="ee"/>
    <joint name="j_bl" type="fixed"><parent link="base"/><child link="left"/></joint>
    <joint name="j_br" type="fixed"><parent link="base"/><child link="right"/></joint>
    <joint name="j_le" type="fixed"><parent link="left"/><child link="ee"/></joint>
    <joint name="j_re" type="fixed"><parent link="right"/><child link="ee"/></joint>
  </robot>`;
  const diamondClient = parseAndValidateUrdf(diamondUrdf);
  const diamondApi = await invokeNodeHandler(handleRequest, "POST", "/api/robotics/urdf/validate", {
    urdfXml: diamondUrdf,
  });
  assert.equal(diamondClient.issues.some((i) => i.code.includes("CYCLE")), false);
  assert.equal(diamondApi.body.issues.some((i) => i.code === "URDF-KINEMATIC-CYCLE"), false);

  const zeroAxisUrdf = `<robot name="zero_axis">
    <link name="base"/><link name="arm"/>
    <joint name="j1" type="revolute">
      <parent link="base"/><child link="arm"/>
      <axis xyz="0 0 0"/>
      <limit lower="-1" upper="1" effort="5" velocity="1"/>
    </joint>
  </robot>`;
  assert.equal(parseAndValidateUrdf(zeroAxisUrdf).valid, false);
  const zeroAxisApi = await invokeNodeHandler(handleRequest, "POST", "/api/robotics/urdf/validate", {
    urdfXml: zeroAxisUrdf,
  });
  assert.equal(zeroAxisApi.body.valid, false);

  const missingLimitUrdf = `<robot name="no_lim">
    <link name="base"/><link name="arm"/>
    <joint name="j1" type="revolute">
      <parent link="base"/><child link="arm"/>
      <limit effort="10" velocity="1"/>
    </joint>
  </robot>`;
  assert.equal(parseAndValidateUrdf(missingLimitUrdf).valid, false);
  const missingLimitApi = await invokeNodeHandler(handleRequest, "POST", "/api/robotics/urdf/validate", {
    urdfXml: missingLimitUrdf,
  });
  assert.equal(missingLimitApi.body.valid, false);

  await withEnv({ PATH: emptyPathDir }, async () => {
    const spiceTitle = await invokeNodeHandler(handleRequest, "POST", "/api/pcb/spice", {
      netlist: "RC Lowpass Filter\nV1 in 0 DC 5\nR1 in out 1k\nC1 out 0 1u\n.end\n",
    });
    assert.equal(spiceTitle.statusCode, 200);
    assert.equal(spiceTitle.body.issues.some((i) => i.code === "SPICE-SYNTAX"), false);

    const spiceBjt = await invokeNodeHandler(handleRequest, "POST", "/api/pcb/spice", {
      netlist: "* BJT\nV1 vcc gnd_alt DC 5\nQ1 c b 0 2N2222\n.end\n",
    });
    assert.equal(spiceBjt.statusCode, 200);
    assert.ok(spiceBjt.body.nodes.includes("0"));
    assert.equal(spiceBjt.body.issues.some((i) => i.code === "SPICE-NO-REF-NODE"), false);
  });
});

// ============================================================================
// 17. Surgical Regression Fixes (S1-02, S1-05, S1-09, S1-15, F14)
// ============================================================================

test("Surgical Regression Fixes: multi-org default-workspace isolation, Vercel prod 401, worker IPv4-mapped metadata block, SQL is_org_owner_match, and self-closing URDF links", async () => {
  // 1) Multi-org default-workspace isolation (S1-02): Org B hydrating first does NOT lock out Org A
  await withEnv(
    {
      NODE_ENV: "test",
      SPACE_TEST_JWT_SECRET: "multi-org-dw-secret",
      SPACE_ALLOW_LOCAL_DEV_AUTH: "0",
    },
    async () => {
      const tokA = signHs256Jwt({ sub: "dw-user-a", email: "dwa@space.local", role: "owner" }, "multi-org-dw-secret");
      const tokB = signHs256Jwt({ sub: "dw-user-b", email: "dwb@space.local", role: "owner" }, "multi-org-dw-secret");

      const orgA = (await invokeNodeHandler(handleRequest, "POST", "/api/orgs", { name: "DW Org A" }, { authorization: `Bearer ${tokA}` })).body.org;
      const orgB = (await invokeNodeHandler(handleRequest, "POST", "/api/orgs", { name: "DW Org B" }, { authorization: `Bearer ${tokB}` })).body.org;

      const listB = await invokeNodeHandler(handleRequest, "GET", "/api/projects?hydrate=1", undefined, {
        authorization: `Bearer ${tokB}`,
        "x-space-org": orgB.id,
      });
      assert.equal(listB.statusCode, 200);
      assert.ok(listB.body.projects.some((p) => p.org_id === orgB.id && p.slug === "default-workspace"));

      const listA = await invokeNodeHandler(handleRequest, "GET", "/api/projects?hydrate=1", undefined, {
        authorization: `Bearer ${tokA}`,
        "x-space-org": orgA.id,
      });
      assert.equal(listA.statusCode, 200);
      assert.ok(listA.body.projects.some((p) => p.org_id === orgA.id && p.slug === "default-workspace"));

      const getDwA = await invokeNodeHandler(handleRequest, "GET", "/api/projects/default-workspace", undefined, {
        authorization: `Bearer ${tokA}`,
        "x-space-org": orgA.id,
      });
      assert.equal(getDwA.statusCode, 200);
      assert.equal(getDwA.body.project.org_id, orgA.id);

      const hydrateA = await invokeNodeHandler(
        handleRequest,
        "POST",
        "/api/projects/hydrate",
        { orgId: orgA.id, files: [{ path: "src/app.c", content: "int ok(void){return 1;}" }] },
        { authorization: `Bearer ${tokA}`, "x-space-org": orgA.id }
      );
      assert.equal(hydrateA.statusCode, 200);
      assert.equal(hydrateA.body.project.org_id, orgA.id);
    }
  );

  // 2) Vercel standalone handlers return 401 when NODE_ENV=production and unauthenticated (S1-09)
  await withEnv(
    {
      NODE_ENV: "production",
      SPACEBORN_ACCESS_TOKEN: undefined,
      SUPABASE_URL: undefined,
      SUPABASE_ANON_KEY: undefined,
      SUPABASE_JWT_SECRET: undefined,
    },
    async () => {
      assert.equal(
        (await invokeNodeHandler(compileHandler, "POST", "/api/analyze/compile", {
          language: "c",
          code: "int main(void){return 0;}",
        })).statusCode,
        401
      );
      assert.equal(
        (await invokeNodeHandler(completeHandler, "POST", "/api/llm/complete", {
          prompt: "hello",
        })).statusCode,
        401
      );
      assert.equal(
        (await invokeNodeHandler(compareHandler, "POST", "/api/llm/compare", {
          prompt: "hello",
        })).statusCode,
        401
      );
    }
  );

  // 3) validateWorkerEndpointUrl blocks IPv4-mapped metadata IP http://[::ffff:169.254.169.254]:4320 (S1-05)
  assert.throws(
    () => validateWorkerEndpointUrl("http://[::ffff:169.254.169.254]:4320"),
    /blocked/i
  );

  // 4) RLS SQL uses is_org_owner_match without the `where o.id = id` self-join bug (S1-15)
  const rlsSql = fs.readFileSync(
    path.join(ROOT_DIR, "supabase/migrations/202612030002_rls_and_storage.sql"),
    "utf8"
  );
  assert.match(rlsSql, /create or replace function public\.is_org_owner_match\(/i);
  assert.match(rlsSql, /public\.is_org_owner_match\(id,\s*owner_id\)/i);
  assert.equal(/where\s+o\.id\s*=\s*id\b/i.test(rlsSql), false);

  // 5) Mixed self-closing <link name="a"/><link name="b"></link> detects 2 links & URDF-DISCONNECTED-TREE (F14)
  const mixedUrdf = `<robot name="mixed_links"><link name="a"/><link name="b"></link></robot>`;
  const urdfRes = await invokeNodeHandler(handleRequest, "POST", "/api/robotics/urdf/validate", {
    urdfXml: mixedUrdf,
  });
  assert.equal(urdfRes.statusCode, 200);
  assert.equal(urdfRes.body.valid, false);
  assert.equal(urdfRes.body.links.length, 2);
  assert.ok(urdfRes.body.issues.some((i) => i.code === "URDF-DISCONNECTED-TREE"));
});
