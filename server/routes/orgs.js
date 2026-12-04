import crypto from "node:crypto";
import {
  authenticateRequest,
  getJsonBody,
  requireOrgRole,
  sendJsonCors,
} from "../lib/security.js";
import defaultStore from "../lib/supabaseAdmin.js";

const VALID_ROLES = new Set(["owner", "admin", "engineer", "viewer"]);
const VALID_POLICIES = new Set(["frontier-cloud", "air-gapped-onprem", "ultra-long-context"]);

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

export async function handleOrgsRoute(req, res, pathnameOrCtx, urlArg, authCtxArg, storeArg) {
  const { pathname, url, authCtx: providedAuth, store } = parseRouteArgs(
    req,
    pathnameOrCtx,
    urlArg,
    authCtxArg,
    storeArg
  );

  if (!pathname.startsWith("/api/orgs")) {
    return false;
  }

  const authCtx = providedAuth || (await authenticateRequest(req));
  if (!authCtx.authenticated || !authCtx.user) {
    sendJsonCors(res, 401, { error: authCtx.error || "Authentication required" }, req);
    return true;
  }

  const method = (req.method || "GET").toUpperCase();

  // GET /api/orgs
  if (method === "GET" && pathname === "/api/orgs") {
    try {
      const orgs = await store.listOrgs(authCtx.user.id);
      sendJsonCors(res, 200, { orgs }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // POST /api/orgs
  if (method === "POST" && pathname === "/api/orgs") {
    if (authCtx.user.role === "viewer") {
      sendJsonCors(res, 403, { error: "Forbidden: viewer role cannot create organizations." }, req);
      return true;
    }

    const bodyRes = await readBodyOrRespond(req, res);
    if (!bodyRes.ok) return true;
    const body = bodyRes.body;

    const name = String(body.name || "").trim();
    if (!name) {
      sendJsonCors(res, 400, { error: "Organization name is required." }, req);
      return true;
    }

    const policy = String(body.deployment_policy || body.deploymentPolicy || "frontier-cloud");
    if (!VALID_POLICIES.has(policy)) {
      sendJsonCors(res, 400, { error: `Invalid deployment policy: ${policy}` }, req);
      return true;
    }

    try {
      const org = await store.createOrg({
        name,
        slug: body.slug,
        deployment_policy: policy,
        owner_id: authCtx.user.id,
        ownerEmail: authCtx.user.email,
      });
      await store.appendAuditLog({
        org_id: org.id,
        actor_id: authCtx.user.id,
        action: "org.create",
        resource_type: "organization",
        resource_id: org.id,
        details: { name: org.name, deployment_policy: org.deployment_policy },
      });
      sendJsonCors(res, 201, { org }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // Match /api/orgs/:orgId/members/:userId?
  const memberMatch = pathname.match(/^\/api\/orgs\/([^/]+)\/members(?:\/([^/]+))?$/);
  if (memberMatch) {
    const orgId = decodeURIComponent(memberMatch[1]);
    const pathUserId = memberMatch[2] ? decodeURIComponent(memberMatch[2]) : null;

    if (method === "GET" && !pathUserId) {
      const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin", "engineer", "viewer"], store);
      if (!rbac.ok) {
        sendJsonCors(res, rbac.status, { error: rbac.error }, req);
        return true;
      }
      try {
        const members = await store.listOrgMembers(orgId);
        sendJsonCors(res, 200, { orgId, members }, req);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }

    if (method === "POST" || method === "PATCH") {
      const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin"], store);
      if (!rbac.ok) {
        sendJsonCors(res, rbac.status, { error: rbac.error }, req);
        return true;
      }

      const bodyRes = await readBodyOrRespond(req, res);
      if (!bodyRes.ok) return true;
      const body = bodyRes.body;

      const targetUserId = String(pathUserId || body.userId || body.user_id || "").trim() || crypto.randomUUID();
      const role = String(body.role || "engineer").trim();
      if (!VALID_ROLES.has(role)) {
        sendJsonCors(res, 400, { error: `Invalid role "${role}". Allowed: owner, admin, engineer, viewer.` }, req);
        return true;
      }
      if (role === "owner" && rbac.role !== "owner") {
        sendJsonCors(res, 403, { error: "Only an org owner can assign the owner role." }, req);
        return true;
      }

      try {
        const [org, members] = await Promise.all([
          store.getOrg(orgId),
          store.listOrgMembers(orgId),
        ]);
        if (!org) {
          sendJsonCors(res, 404, { error: `Organization not found: ${orgId}` }, req);
          return true;
        }

        const targetMember = members.find(
          (m) => (m.user_id || m.userId) === targetUserId
        );
        const targetIsOwner =
          targetMember?.role === "owner" ||
          org.owner_id === targetUserId ||
          org.ownerId === targetUserId;

        if (targetIsOwner && rbac.role !== "owner") {
          sendJsonCors(res, 403, { error: "Only an org owner can modify an owner's role." }, req);
          return true;
        }
        if (targetIsOwner && role !== "owner") {
          const ownerIds = new Set(
            members.filter((m) => m.role === "owner").map((m) => m.user_id || m.userId)
          );
          if (org.owner_id) ownerIds.add(org.owner_id);
          if (ownerIds.size <= 1) {
            sendJsonCors(res, 400, { error: "Cannot demote the sole owner of the organization." }, req);
            return true;
          }
        }

        const member = await store.upsertOrgMember(orgId, {
          user_id: targetUserId,
          role,
          email: body.email,
          display_name: body.displayName || body.display_name,
          invited_by: authCtx.user.id,
        });

        await store.appendAuditLog({
          org_id: orgId,
          actor_id: authCtx.user.id,
          action: method === "POST" ? "member.upsert" : "member.role_update",
          resource_type: "org_member",
          resource_id: member.user_id,
          details: { role: member.role, email: member.email || null },
        });

        sendJsonCors(res, method === "POST" ? 201 : 200, { member }, req);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }

    if (method === "DELETE") {
      const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin"], store);
      if (!rbac.ok) {
        sendJsonCors(res, rbac.status, { error: rbac.error }, req);
        return true;
      }

      let targetUserId = pathUserId || url.searchParams.get("userId") || url.searchParams.get("user_id");
      if (!targetUserId) {
        try {
          const body = await getJsonBody(req);
          targetUserId = body.userId || body.user_id || null;
        } catch (err) {
          if (err?.statusCode === 413) {
            sendJsonCors(res, 413, { error: "Payload too large" }, req);
            return true;
          }
          targetUserId = null;
        }
      }
      if (!targetUserId) {
        sendJsonCors(res, 400, { error: "Target userId is required." }, req);
        return true;
      }

      const targetIdStr = String(targetUserId);
      try {
        const [org, members] = await Promise.all([
          store.getOrg(orgId),
          store.listOrgMembers(orgId),
        ]);
        if (!org) {
          sendJsonCors(res, 404, { error: `Organization not found: ${orgId}` }, req);
          return true;
        }

        const targetMember = members.find(
          (m) => (m.user_id || m.userId) === targetIdStr
        );
        const targetIsOwner =
          targetMember?.role === "owner" ||
          org.owner_id === targetIdStr ||
          org.ownerId === targetIdStr;

        if (targetIsOwner && rbac.role !== "owner") {
          sendJsonCors(res, 403, { error: "Only an org owner can remove an owner." }, req);
          return true;
        }
        if (targetIsOwner) {
          const ownerIds = new Set(
            members.filter((m) => m.role === "owner").map((m) => m.user_id || m.userId)
          );
          if (org.owner_id) ownerIds.add(org.owner_id);
          if (ownerIds.size <= 1) {
            sendJsonCors(res, 400, { error: "Cannot remove the sole owner of the organization." }, req);
            return true;
          }
        }
        if (!targetMember) {
          sendJsonCors(res, 404, { error: `Member not found: ${targetIdStr}` }, req);
          return true;
        }

        const removed = await store.removeOrgMember(orgId, targetIdStr);
        if (!removed) {
          sendJsonCors(res, 404, { error: `Member not found: ${targetIdStr}` }, req);
          return true;
        }

        await store.appendAuditLog({
          org_id: orgId,
          actor_id: authCtx.user.id,
          action: "member.remove",
          resource_type: "org_member",
          resource_id: targetIdStr,
          details: {},
        });

        sendJsonCors(res, 200, { removed: true, orgId, userId: targetIdStr }, req);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }
  }

  // Match /api/orgs/:orgId/teams
  const teamsMatch = pathname.match(/^\/api\/orgs\/([^/]+)\/teams$/);
  if (teamsMatch) {
    const orgId = decodeURIComponent(teamsMatch[1]);

    if (method === "GET") {
      const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin", "engineer", "viewer"], store);
      if (!rbac.ok) {
        sendJsonCors(res, rbac.status, { error: rbac.error }, req);
        return true;
      }
      try {
        const teams = await store.listTeams(orgId);
        sendJsonCors(res, 200, { orgId, teams }, req);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }

    if (method === "POST") {
      const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin"], store);
      if (!rbac.ok) {
        sendJsonCors(res, rbac.status, { error: rbac.error }, req);
        return true;
      }
      const bodyRes = await readBodyOrRespond(req, res);
      if (!bodyRes.ok) return true;
      const body = bodyRes.body;

      const name = String(body.name || "").trim();
      if (!name) {
        sendJsonCors(res, 400, { error: "Team name is required." }, req);
        return true;
      }
      try {
        const team = await store.createTeam(orgId, {
          name,
          description: body.description || "",
          members: Array.isArray(body.members) ? body.members : [],
        });
        await store.appendAuditLog({
          org_id: orgId,
          actor_id: authCtx.user.id,
          action: "team.create",
          resource_type: "team",
          resource_id: team.id,
          details: { name: team.name },
        });
        sendJsonCors(res, 201, { team }, req);
      } catch (err) {
        sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      }
      return true;
    }
  }

  // PATCH /api/orgs/:orgId/policy
  const policyMatch = pathname.match(/^\/api\/orgs\/([^/]+)\/policy$/);
  if (method === "PATCH" && policyMatch) {
    const orgId = decodeURIComponent(policyMatch[1]);
    const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    const bodyRes = await readBodyOrRespond(req, res);
    if (!bodyRes.ok) return true;
    const body = bodyRes.body;

    const policy = String(body.deploymentPolicy || body.deployment_policy || "").trim();
    if (!VALID_POLICIES.has(policy)) {
      sendJsonCors(
        res,
        400,
        { error: `Invalid deployment policy "${policy}". Allowed: frontier-cloud, air-gapped-onprem, ultra-long-context.` },
        req
      );
      return true;
    }

    try {
      const updatedOrg = await store.updateOrgPolicy(orgId, policy);
      if (!updatedOrg) {
        sendJsonCors(res, 404, { error: `Organization not found: ${orgId}` }, req);
        return true;
      }

      await store.appendAuditLog({
        org_id: orgId,
        actor_id: authCtx.user.id,
        action: "org.policy_update",
        resource_type: "organization",
        resource_id: orgId,
        details: { deployment_policy: policy },
      });

      sendJsonCors(res, 200, { org: updatedOrg }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // GET /api/orgs/:orgId/audit
  const auditMatch = pathname.match(/^\/api\/orgs\/([^/]+)\/audit$/);
  if (method === "GET" && auditMatch) {
    const orgId = decodeURIComponent(auditMatch[1]);
    const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }
    try {
      const limit = Number(url.searchParams.get("limit")) || 50;
      const logs = await store.listAuditLogs(orgId, limit);
      sendJsonCors(res, 200, { orgId, logs }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  return false;
}
