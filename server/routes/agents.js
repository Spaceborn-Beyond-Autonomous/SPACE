import crypto from "node:crypto";
import {
  authenticateRequest,
  authorizeProjectAccess,
  getJsonBody,
  requireOrgRole,
  sendJsonCors,
} from "../lib/security.js";
import defaultStore, { DEFAULT_ORG_ID } from "../lib/supabaseAdmin.js";
import { resolveProjectByIdOrSlug } from "./projects.js";
import { runIsolatedJob } from "./workers.js";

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

async function canAccessAgentRun(authCtx, run, allowedRoles, store, projectCache = null) {
  if (!run) {
    return { ok: false, status: 404, error: "Agent run not found" };
  }
  if (run.project_id) {
    let project = projectCache?.get(run.project_id);
    if (project === undefined) {
      project = await store.getProject(run.project_id);
      if (projectCache) projectCache.set(run.project_id, project);
    }
    if (project) {
      return authorizeProjectAccess(authCtx, project, allowedRoles, store);
    }
    if (
      authCtx.authMode === "local-dev" ||
      authCtx.authMode === "access-token" ||
      run.created_by === authCtx.user.id
    ) {
      return { ok: true, role: authCtx.user.role || "owner" };
    }
    return { ok: false, status: 403, error: "Forbidden: agent run belongs to another project" };
  }
  if (
    authCtx.authMode === "local-dev" ||
    authCtx.authMode === "access-token" ||
    run.created_by === authCtx.user.id
  ) {
    return { ok: true, role: authCtx.user.role || "owner" };
  }
  return { ok: false, status: 403, error: "Forbidden: scratch agent run belongs to another user" };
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

function sha256(text) {
  return crypto.createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

export function runStaticAnalysisForTrack(code, track) {
  const src = String(code || "");
  const findings = [];
  const lang = String(track || "c").toLowerCase();

  if (lang === "c") {
    if (/\bstrcpy\s*\(/.test(src)) {
      findings.push({ severity: "error", ruleId: "MISRA-C-21.6-STRCPY", message: "Unbounded strcpy() detected; use strlcpy/snprintf." });
    }
    if (/\bsprintf\s*\(/.test(src)) {
      findings.push({ severity: "error", ruleId: "CERT-STR31-SPRINTF", message: "Unbounded sprintf() detected; use snprintf()." });
    }
    if (/\bgets\s*\(/.test(src)) {
      findings.push({ severity: "error", ruleId: "CERT-MSC24-GETS", message: "Removed gets() is forbidden." });
    }
    if (/\batoi\s*\(/.test(src)) {
      findings.push({ severity: "warning", ruleId: "CERT-ERR34-ATOI", message: "atoi() has undefined overflow behavior; prefer strtol()." });
    }
  } else if (lang === "cpp") {
    if (/using\s+namespace\s+std\s*;/.test(src)) {
      findings.push({ severity: "warning", ruleId: "CPP-CORE-SF7", message: "Avoid 'using namespace std;' in headers/global scope." });
    }
    if (/\bNULL\b/.test(src)) {
      findings.push({ severity: "warning", ruleId: "CPP-CORE-ES47", message: "Prefer nullptr over NULL." });
    }
    if (/\bnew\s+[A-Za-z0-9_:]+\s*\[/.test(src)) {
      findings.push({ severity: "warning", ruleId: "CPP-CORE-R11", message: "Prefer std::vector or std::unique_ptr<T[]> over raw new[]." });
    }
  } else if (lang === "rust") {
    const lines = src.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (/\bunsafe\b/.test(line)) {
        const prev = idx > 0 ? lines[idx - 1] : "";
        if (!/\/\/\s*SAFETY:/.test(prev) && !/\/\/\s*SAFETY:/.test(line)) {
          findings.push({ severity: "warning", ruleId: "RUST-CLIPPY-UNDOC-UNSAFE", message: `Line ${idx + 1}: unsafe block lacks // SAFETY: justification comment.` });
        }
      }
      if (/\.unwrap\(\)/.test(line)) {
        findings.push({ severity: "warning", ruleId: "RUST-CLIPPY-UNWRAP", message: `Line ${idx + 1}: avoid .unwrap() in flight/systems paths; propagate Result.` });
      }
    });
  } else if (lang === "rtl") {
    if (/always_ff\b[\s\S]*?<=[\s\S]*?\n[\s\S]*?=(?!=)/.test(src) || /always_ff[\s\S]*?\n[^\n]*\w+\s*=\s*[^=]/.test(src)) {
      findings.push({ severity: "warning", ruleId: "RTL-LINT-BLOCKING-FF", message: "Possible blocking assignment (=) inside always_ff; use non-blocking (<=)." });
    }
    if (!/\bmodule\b/.test(src)) {
      findings.push({ severity: "error", ruleId: "RTL-NO-MODULE", message: "No SystemVerilog/Verilog module declaration found." });
    }
  } else if (lang === "fullstack") {
    if (/\beval\s*\(/.test(src)) {
      findings.push({ severity: "error", ruleId: "SEC-EVAL", message: "Dynamic eval() is forbidden." });
    }
    if (/:\s*any\b/.test(src)) {
      findings.push({ severity: "warning", ruleId: "TS-NO-ANY", message: "Explicit 'any' weakens full-stack type safety." });
    }
  }

  return findings;
}

function defaultFilenameForTrack(track) {
  switch (String(track || "c").toLowerCase()) {
    case "cpp":
      return "main.cpp";
    case "rust":
      return "main.rs";
    case "rtl":
      return "design.sv";
    case "fullstack":
      return "handler.ts";
    default:
      return "main.c";
  }
}

export async function runVerifiedAgentPipeline(options = {}, store = defaultStore) {
  const runId = options.runId || crypto.randomUUID();
  const projectId = options.projectId || options.project_id || null;
  const createdBy = options.createdBy || options.created_by || null;
  const goal = String(options.goal || "Verify workspace unit").trim();
  const track = String(options.track || "c").toLowerCase();

  let inputCode = options.code !== undefined ? String(options.code) : "";
  let entryFile = String(options.entryFile || defaultFilenameForTrack(track));
  let workspaceFiles = Array.isArray(options.files) ? options.files : null;

  if (!inputCode && !workspaceFiles && projectId) {
    const projectFiles = await store.listProjectFiles(projectId);
    if (projectFiles.length > 0) {
      workspaceFiles = projectFiles.map((f) => ({ path: f.path, content: f.content, language: f.language }));
      const matching = projectFiles.find((f) => f.language === track) || projectFiles[0];
      inputCode = String(matching.content || "");
      entryFile = matching.path;
    }
  }

  const inputDigest = sha256(
    JSON.stringify({
      goal,
      track,
      entryFile,
      code: inputCode,
      files: workspaceFiles?.map((f) => ({ path: f.path, content: f.content })) || null,
    })
  );

  const stages = [];

  // Stage 1: plan
  const t1 = Date.now();
  stages.push({
    stage: "plan",
    status: "passed",
    detail: `Planned 5-stage verification for track=${track} entry=${entryFile} goal="${goal.slice(0, 120)}"`,
    durationMs: Math.max(1, Date.now() - t1),
  });

  // Stage 2: implement
  const t2 = Date.now();
  const outputCode = options.proposedCode !== undefined ? String(options.proposedCode) : inputCode;
  const outputFiles = workspaceFiles
    ? workspaceFiles.map((f) =>
        f.path === entryFile ? { ...f, content: outputCode } : f
      )
    : [{ path: entryFile, content: outputCode }];
  const outputDigest = sha256(
    JSON.stringify({
      entryFile,
      code: outputCode,
      files: outputFiles.map((f) => ({ path: f.path, content: f.content })),
    })
  );
  stages.push({
    stage: "implement",
    status: outputCode.trim().length > 0 ? "passed" : "warn",
    detail:
      outputCode.trim().length > 0
        ? `Staged ${outputFiles.length} file(s), output SHA-256 ${outputDigest.slice(0, 12)}...`
        : "No source content supplied; running checks on empty buffer.",
    durationMs: Math.max(1, Date.now() - t2),
  });

  // Stage 3: static_analyze
  const t3 = Date.now();
  const findings = runStaticAnalysisForTrack(outputCode, track);
  const errorFindings = findings.filter((f) => f.severity === "error");
  stages.push({
    stage: "static_analyze",
    status: errorFindings.length > 0 ? "warn" : findings.length > 0 ? "warn" : "passed",
    detail:
      findings.length === 0
        ? `0 static rule violations for track=${track}.`
        : `Found ${findings.length} static finding(s): ${findings.map((f) => f.ruleId).join(", ")}`,
    durationMs: Math.max(1, Date.now() - t3),
  });

  // Stage 4: compile_test (Truthfulness rule: verifiedExecution ONLY when real compiler/EDA exits 0)
  const t4 = Date.now();
  const toolExitCodes = {};
  let verifiedExecution = false;
  let verificationScope = "static-only";
  let compileJob = null;

  if (options.staticOnly === true) {
    stages.push({
      stage: "compile_test",
      status: "skipped",
      detail: "Static-only mode requested; native compiler/EDA execution skipped.",
      durationMs: Math.max(1, Date.now() - t4),
    });
  } else {
    compileJob = await runIsolatedJob(
      {
        projectId,
        createdBy,
        kind: "agent-compile-test",
        language: track,
        entryFile,
        content: outputCode,
        files: outputFiles.length > 1 ? outputFiles : undefined,
        timeoutMs: options.timeoutMs || 15000,
      },
      store
    );

    const toolName = compileJob.command ? compileJob.command.split(" ")[0] : track;
    toolExitCodes[toolName] = compileJob.exit_code ?? null;

    if (compileJob.executed === true && compileJob.status === "succeeded" && compileJob.exit_code === 0) {
      verifiedExecution = true;
      verificationScope = "compiler-verified";
      stages.push({
        stage: "compile_test",
        status: "passed",
        detail: `Executed "${compileJob.command}" (${compileJob.isolation_mode}) with exit code 0.`,
        durationMs: Math.max(1, Date.now() - t4),
      });
    } else if (compileJob.status === "requires_tool" || !compileJob.executed) {
      verifiedExecution = false;
      verificationScope = "static-only";
      stages.push({
        stage: "compile_test",
        status: "requires_tool",
        detail: compileJob.stderr || `No native compiler/EDA binary available for ${track}; static-only verification.`,
        durationMs: Math.max(1, Date.now() - t4),
      });
    } else {
      verifiedExecution = false;
      verificationScope = "static-only";
      stages.push({
        stage: "compile_test",
        status: "failed",
        detail: `Compiler "${compileJob.command}" exited with code ${compileJob.exit_code}: ${(compileJob.stderr || "").slice(0, 240)}`,
        durationMs: Math.max(1, Date.now() - t4),
      });
    }
  }

  // Stage 5: verify
  const t5 = Date.now();
  const compileStage = stages[3];
  const overallStatus =
    compileStage.status === "failed"
      ? "failed"
      : verifiedExecution
      ? "verified"
      : "static_completed";

  stages.push({
    stage: "verify",
    status: compileStage.status === "failed" ? "failed" : verifiedExecution ? "passed" : "warn",
    detail: verifiedExecution
      ? `VerificationReceipt sealed (${verificationScope}).`
      : `VerificationReceipt sealed (${verificationScope}; verifiedExecution=false).`,
    durationMs: Math.max(1, Date.now() - t5),
  });

  const verificationReceipt = {
    runId,
    inputSha256: inputDigest,
    outputSha256: outputDigest,
    stages,
    toolExitCodes,
    verifiedExecution,
    verificationScope,
    findings,
    jobId: compileJob?.id || null,
    timestamp: new Date().toISOString(),
  };

  const savedRun = await store.saveAgentRun({
    id: runId,
    project_id: projectId,
    created_by: createdBy,
    goal,
    track,
    status: overallStatus,
    stages,
    verification_receipt: verificationReceipt,
    finished_at: new Date().toISOString(),
  });

  return savedRun;
}

export async function handleAgentsRoute(req, res, pathnameOrCtx, urlArg, authCtxArg, storeArg) {
  const { pathname, url, authCtx: providedAuth, store } = parseRouteArgs(
    req,
    pathnameOrCtx,
    urlArg,
    authCtxArg,
    storeArg
  );

  if (!pathname.startsWith("/api/agents")) {
    return false;
  }

  const authCtx = providedAuth || (await authenticateRequest(req));
  if (!authCtx.authenticated || !authCtx.user) {
    sendJsonCors(res, 401, { error: authCtx.error || "Authentication required" }, req);
    return true;
  }

  const method = (req.method || "GET").toUpperCase();
  const rawHeaderOrgId = String(req.headers?.["x-space-org"] || "").trim();

  // POST /api/agents/runs
  if (method === "POST" && pathname === "/api/agents/runs") {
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

    try {
      const run = await runVerifiedAgentPipeline(
        {
          projectId: resolvedProjectId,
          createdBy: authCtx.user.id,
          goal: body.goal || "Verify code unit",
          track: body.track || body.language || "c",
          entryFile: body.entryFile || body.filename,
          code: body.code,
          proposedCode: body.proposedCode,
          files: body.files,
          staticOnly: Boolean(body.staticOnly),
          timeoutMs: body.timeoutMs,
        },
        store
      );
      sendJsonCors(res, 201, { run }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // GET /api/agents/runs
  if (method === "GET" && pathname === "/api/agents/runs") {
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
        const runs = await store.listAgentRuns(project.id);
        sendJsonCors(res, 200, { runs }, req);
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

      const allRuns = await store.listAgentRuns();
      if (authCtx.authMode === "local-dev" || authCtx.authMode === "access-token") {
        sendJsonCors(res, 200, { runs: allRuns }, req);
        return true;
      }

      const projectCache = new Map();
      const visibleRuns = [];
      for (const run of allRuns) {
        const access = await canAccessAgentRun(
          authCtx,
          run,
          ["owner", "admin", "engineer", "viewer"],
          store,
          projectCache
        );
        if (access.ok) visibleRuns.push(run);
      }
      sendJsonCors(res, 200, { runs: visibleRuns }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // GET /api/agents/runs/:id
  const runMatch = pathname.match(/^\/api\/agents\/runs\/([^/]+)$/);
  if (method === "GET" && runMatch) {
    const runId = decodeURIComponent(runMatch[1]);
    let run = null;
    try {
      run = await store.getAgentRun(runId);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }
    if (!run) {
      sendJsonCors(res, 404, { error: `Agent run not found: ${runId}` }, req);
      return true;
    }
    const access = await canAccessAgentRun(authCtx, run, ["owner", "admin", "engineer", "viewer"], store);
    if (!access.ok) {
      sendJsonCors(res, access.status, { error: access.error }, req);
      return true;
    }
    sendJsonCors(res, 200, { run }, req);
    return true;
  }

  return false;
}
