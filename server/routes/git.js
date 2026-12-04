import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  authenticateRequest,
  authorizeProjectAccess,
  getJsonBody,
  resolveAndValidateExternalUrl,
  resolveSandboxPath,
  sendJsonCors,
} from "../lib/security.js";
import defaultStore from "../lib/supabaseAdmin.js";
import { resolveProjectByIdOrSlug } from "./projects.js";

const FORBIDDEN_GIT_ARG_PATTERNS = [
  /^-c$/i,
  /^-c.+$/i,
  /^--config(=|$)/i,
  /^--config-env(=|$)/i,
  /core\.fsmonitor/i,
  /ext::/i,
  /file:\/\//i,
  /^--upload-pack/i,
  /^--receive-pack/i,
  /^--exec=/i,
  /[\r\n\0]/,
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

export async function validateGitArgs(args = []) {
  if (!Array.isArray(args)) {
    throw new Error("Git args must be an array.");
  }
  const cleanArgs = [];
  for (const raw of args) {
    const arg = String(raw);
    for (const bad of FORBIDDEN_GIT_ARG_PATTERNS) {
      if (bad.test(arg)) {
        throw new Error(`Forbidden git argument rejected by security policy: ${arg}`);
      }
    }
    if (/^[a-zA-Z0-9+.-]+:\/\//.test(arg)) {
      if (!arg.startsWith("https://")) {
        throw new Error(`Unsafe git URL scheme rejected: ${arg}`);
      }
      await resolveAndValidateExternalUrl(arg);
    }
    cleanArgs.push(arg);
  }
  return cleanArgs;
}

export function buildSafeGitEnv(projectDir, author = {}) {
  const authorName = String(author.name || "SPACE Engineer").replace(/[\r\n\0]/g, "");
  const authorEmail = String(author.email || "engineer@space.local").replace(/[\r\n\0]/g, "");
  const env = {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: projectDir,
    TMPDIR: projectDir,
    TMP: projectDir,
    TEMP: projectDir,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: authorName,
    GIT_AUTHOR_EMAIL: authorEmail,
    GIT_COMMITTER_NAME: authorName,
    GIT_COMMITTER_EMAIL: authorEmail,
  };
  if (process.platform !== "win32") {
    env.GIT_CONFIG_GLOBAL = os.devNull;
  } else {
    env.USERPROFILE = projectDir;
    if (process.env.SystemRoot) {
      env.SystemRoot = process.env.SystemRoot;
    }
  }
  return env;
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

export async function runSafeGit(projectDir, args, author = {}) {
  const cleanArgs = await validateGitArgs(args);
  const hardenedArgs = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=", ...cleanArgs];
  const env = buildSafeGitEnv(projectDir, author);
  return new Promise((resolve) => {
    execFile("git", hardenedArgs, { cwd: projectDir, env, timeout: 15000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        exitCode: err ? (typeof err.code === "number" ? err.code : 1) : 0,
        stdout: String(stdout || ""),
        stderr: String(stderr || (err && !stdout && !stderr ? err.message : "")),
      });
    });
  });
}

function isGitRepoInitialized(projectDir) {
  return fs.existsSync(path.join(projectDir, ".git"));
}

function validateBranchName(name) {
  const clean = String(name || "").trim();
  if (!clean || clean.length > 80) {
    throw new Error("Branch name must be 1-80 characters.");
  }
  if (
    clean.startsWith("-") ||
    clean.startsWith("/") ||
    clean.endsWith("/") ||
    clean.endsWith(".lock") ||
    clean.includes("..") ||
    clean.includes("@{") ||
    !/^[A-Za-z0-9._/-]+$/.test(clean)
  ) {
    throw new Error(`Invalid git branch name: ${clean}`);
  }
  return clean;
}

function parsePorcelainStatus(stdout) {
  const lines = String(stdout || "").split(/\r?\n/).filter(Boolean);
  let branch = "main";
  const files = [];

  for (const line of lines) {
    if (line.startsWith("## ")) {
      const header = line.slice(3).trim();
      if (header.startsWith("No commits yet on ")) {
        branch = header.slice("No commits yet on ".length).trim();
      } else if (header.startsWith("HEAD (no branch)")) {
        branch = "HEAD";
      } else {
        branch = header.split("...")[0].trim() || "main";
      }
      continue;
    }
    if (line.length >= 4) {
      files.push({
        indexStatus: line[0],
        workTreeStatus: line[1],
        path: line.slice(3).trim(),
      });
    }
  }

  return {
    initialized: true,
    branch,
    clean: files.length === 0,
    files,
  };
}

async function getGitStatusReport(projectDir, author) {
  if (!isGitRepoInitialized(projectDir)) {
    return {
      initialized: false,
      branch: "",
      clean: true,
      files: [],
    };
  }
  const res = await runSafeGit(projectDir, ["status", "--porcelain=v1", "-b"], author);
  if (res.exitCode !== 0) {
    throw new Error(res.stderr || "git status failed");
  }
  return parsePorcelainStatus(res.stdout);
}

export async function handleGitRoute(req, res, pathnameOrCtx, urlArg, authCtxArg, storeArg) {
  const { pathname, url, authCtx: providedAuth, store } = parseRouteArgs(
    req,
    pathnameOrCtx,
    urlArg,
    authCtxArg,
    storeArg
  );

  const match = pathname.match(/^\/api\/projects\/([^/]+)\/git\/(status|diff|log|branches|init|stage|commit|branch|checkout)$/);
  if (!match) {
    return false;
  }

  const authCtx = providedAuth || (await authenticateRequest(req));
  if (!authCtx.authenticated || !authCtx.user) {
    sendJsonCors(res, 401, { error: authCtx.error || "Authentication required" }, req);
    return true;
  }

  const method = (req.method || "GET").toUpperCase();
  const rawProjectId = decodeURIComponent(match[1]);
  const action = match[2];

  let project;
  try {
    project = await resolveProjectByIdOrSlug(store, rawProjectId);
  } catch (err) {
    sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : "Invalid project ID" }, req);
    return true;
  }

  if (!project) {
    sendJsonCors(res, 404, { error: `Project not found: ${rawProjectId}` }, req);
    return true;
  }

  let projectDir;
  try {
    projectDir = store.getProjectWorkspaceDir(project.id);
  } catch (err) {
    sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    return true;
  }
  const defaultAuthor = {
    name: authCtx.user.email ? authCtx.user.email.split("@")[0] : "SPACE Engineer",
    email: authCtx.user.email || "engineer@space.local",
  };

  // Read operations
  if (method === "GET" && ["status", "diff", "log", "branches"].includes(action)) {
    const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer", "viewer"], store);
    if (!access.ok) {
      sendJsonCors(res, access.status, { error: access.error }, req);
      return true;
    }

    if (action === "status") {
      try {
        const report = await getGitStatusReport(projectDir, defaultAuthor);
        sendJsonCors(res, 200, report, req);
      } catch (err) {
        sendJsonCors(res, 500, { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }

    if (action === "diff") {
      if (!isGitRepoInitialized(projectDir)) {
        sendJsonCors(res, 200, { initialized: false, diff: "" }, req);
        return true;
      }
      const args = ["diff"];
      if (url.searchParams.get("staged") === "1" || url.searchParams.get("staged") === "true") {
        args.push("--cached");
      }
      const relPath = url.searchParams.get("path");
      if (relPath) {
        try {
          const resolved = resolveSandboxPath(projectDir, relPath);
          const cleanRel = path.relative(projectDir, resolved).replace(/\\/g, "/");
          args.push("--", cleanRel);
        } catch (err) {
          sendJsonCors(res, 400, { error: err instanceof Error ? err.message : String(err) }, req);
          return true;
        }
      }
      const out = await runSafeGit(projectDir, args, defaultAuthor);
      sendJsonCors(res, 200, { initialized: true, diff: out.stdout }, req);
      return true;
    }

    if (action === "log") {
      if (!isGitRepoInitialized(projectDir)) {
        sendJsonCors(res, 200, { initialized: false, commits: [] }, req);
        return true;
      }
      const limit = Math.max(1, Math.min(Number(url.searchParams.get("limit")) || 20, 100));
      const out = await runSafeGit(
        projectDir,
        ["log", `-n`, String(limit), "--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s"],
        defaultAuthor
      );
      if (out.exitCode !== 0) {
        // Unborn branch with zero commits
        sendJsonCors(res, 200, { initialized: true, commits: [] }, req);
        return true;
      }
      const commits = out.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [hash, shortHash, author, date, message] = line.split("\x1f");
          return { hash, shortHash, author, date, message };
        });
      sendJsonCors(res, 200, { initialized: true, commits }, req);
      return true;
    }

    if (action === "branches") {
      if (!isGitRepoInitialized(projectDir)) {
        sendJsonCors(res, 200, { initialized: false, current: "", branches: [] }, req);
        return true;
      }
      const out = await runSafeGit(projectDir, ["branch", "--no-color"], defaultAuthor);
      if (out.exitCode !== 0) {
        sendJsonCors(res, 200, { initialized: true, current: "main", branches: [] }, req);
        return true;
      }
      let current = "";
      const branches = out.stdout
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter(Boolean)
        .map((line) => {
          const isCurrent = line.startsWith("* ");
          const name = line.replace(/^\*?\s+/, "").trim();
          if (isCurrent) current = name;
          return { name, current: isCurrent };
        });
      sendJsonCors(res, 200, { initialized: true, current, branches }, req);
      return true;
    }
  }

  // Write operations
  if (method === "POST" && ["init", "stage", "commit", "branch", "checkout"].includes(action)) {
    const access = await authorizeProjectAccess(authCtx, project, ["owner", "admin", "engineer"], store);
    if (!access.ok) {
      sendJsonCors(res, access.status, { error: access.error }, req);
      return true;
    }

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

    if (action === "init") {
      try {
        // Ensure project files from store exist on disk inside sandbox
        const projectFiles = await store.listProjectFiles(project.id);
        for (const pf of projectFiles) {
          const resolved = resolveSandboxPath(projectDir, pf.path);
          if (!fs.existsSync(resolved)) {
            fs.mkdirSync(path.dirname(resolved), { recursive: true });
            fs.writeFileSync(resolved, String(pf.content ?? ""), "utf8");
          }
        }
        const initRes = await runSafeGit(projectDir, ["init"], defaultAuthor);
        if (initRes.exitCode !== 0) {
          sendJsonCors(res, 500, { error: initRes.stderr || "git init failed" }, req);
          return true;
        }
        await runSafeGit(projectDir, ["symbolic-ref", "HEAD", "refs/heads/main"], defaultAuthor);
        const status = await getGitStatusReport(projectDir, defaultAuthor);
        sendJsonCors(res, 200, { initialized: true, ...status }, req);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }

    if (!isGitRepoInitialized(projectDir)) {
      sendJsonCors(res, 400, { error: "Git repository is not initialized. Call POST /git/init first." }, req);
      return true;
    }

    if (action === "stage") {
      const paths = Array.isArray(body.paths) ? body.paths : null;
      let args = ["add", "-A"];
      if (paths && paths.length > 0 && !body.all) {
        const cleanPaths = [];
        try {
          for (const p of paths) {
            const resolved = resolveSandboxPath(projectDir, String(p));
            const cleanRel = path.relative(projectDir, resolved).replace(/\\/g, "/");
            if (cleanRel) cleanPaths.push(cleanRel);
          }
        } catch (err) {
          sendJsonCors(res, 400, { error: err instanceof Error ? err.message : String(err) }, req);
          return true;
        }
        if (cleanPaths.length === 0) {
          sendJsonCors(res, 400, { error: "No valid file paths to stage." }, req);
          return true;
        }
        args = ["add", "--", ...cleanPaths];
      }

      const addRes = await runSafeGit(projectDir, args, defaultAuthor);
      if (addRes.exitCode !== 0) {
        sendJsonCors(res, 400, { error: addRes.stderr || "git add failed" }, req);
        return true;
      }
      const status = await getGitStatusReport(projectDir, defaultAuthor);
      sendJsonCors(res, 200, { staged: true, ...status }, req);
      return true;
    }

    if (action === "commit") {
      const message = String(body.message || "").trim();
      if (!message || message.includes("\0")) {
        sendJsonCors(res, 400, { error: "Valid commit message is required." }, req);
        return true;
      }

      const author = {
        name: body.authorName || defaultAuthor.name,
        email: body.authorEmail || defaultAuthor.email,
      };

      if (body.stageAll) {
        await runSafeGit(projectDir, ["add", "-A"], author);
      }

      const commitRes = await runSafeGit(projectDir, ["commit", "-m", message], author);
      if (commitRes.exitCode !== 0) {
        sendJsonCors(
          res,
          400,
          { error: commitRes.stderr || commitRes.stdout || "git commit failed" },
          req
        );
        return true;
      }
      const hashRes = await runSafeGit(projectDir, ["rev-parse", "HEAD"], author);
      const status = await getGitStatusReport(projectDir, author);
      sendJsonCors(
        res,
        200,
        {
          committed: true,
          hash: hashRes.stdout.trim(),
          message,
          ...status,
        },
        req
      );
      return true;
    }

    if (action === "branch") {
      let branchName;
      try {
        branchName = validateBranchName(body.name || body.branch);
      } catch (err) {
        sendJsonCors(res, 400, { error: err instanceof Error ? err.message : String(err) }, req);
        return true;
      }

      const args = body.checkout ? ["checkout", "-b", branchName] : ["branch", branchName];
      const brRes = await runSafeGit(projectDir, args, defaultAuthor);
      if (brRes.exitCode !== 0) {
        sendJsonCors(res, 400, { error: brRes.stderr || "git branch failed" }, req);
        return true;
      }
      const listRes = await runSafeGit(projectDir, ["branch", "--no-color"], defaultAuthor);
      const branches = listRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter(Boolean)
        .map((line) => ({
          name: line.replace(/^\*?\s+/, "").trim(),
          current: line.startsWith("* "),
        }));
      sendJsonCors(res, 200, { branch: branchName, branches }, req);
      return true;
    }

    if (action === "checkout") {
      let branchName;
      try {
        branchName = validateBranchName(body.branch || body.name);
      } catch (err) {
        sendJsonCors(res, 400, { error: err instanceof Error ? err.message : String(err) }, req);
        return true;
      }

      const args = body.create ? ["checkout", "-b", branchName] : ["checkout", branchName];
      const coRes = await runSafeGit(projectDir, args, defaultAuthor);
      if (coRes.exitCode !== 0) {
        sendJsonCors(res, 400, { error: coRes.stderr || "git checkout failed" }, req);
        return true;
      }
      const status = await getGitStatusReport(projectDir, defaultAuthor);
      sendJsonCors(res, 200, { checkedOut: branchName, ...status }, req);
      return true;
    }
  }

  return false;
}
