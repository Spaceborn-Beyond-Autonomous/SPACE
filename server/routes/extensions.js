import crypto from "node:crypto";
import {
  authenticateRequest,
  getJsonBody,
  requireOrgRole,
  sendJsonCors,
} from "../lib/security.js";
import defaultStore, { DEFAULT_ORG_ID } from "../lib/supabaseAdmin.js";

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

function stableSortValue(val) {
  if (Array.isArray(val)) return val.map(stableSortValue);
  if (val && typeof val === "object") {
    const out = {};
    for (const k of Object.keys(val).sort()) {
      out[k] = stableSortValue(val[k]);
    }
    return out;
  }
  return val;
}

export function computeManifestSha256(manifest) {
  return crypto.createHash("sha256").update(JSON.stringify(manifest), "utf8").digest("hex");
}

function computeCanonicalSortedSha256(manifest) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(stableSortValue(manifest)), "utf8")
    .digest("hex");
}

const ALLOWED_MANIFEST_KEYS = new Set([
  "id",
  "name",
  "version",
  "category",
  "description",
  "author",
  "permissions",
  "entrypoint",
]);

function classifyStoreErrorStatus(err, fallback = 400) {
  if (err && typeof err.statusCode === "number" && err.statusCode >= 400 && err.statusCode < 600) {
    return err.statusCode;
  }
  const msg = err instanceof Error ? err.message : String(err || "");
  if (/\bnot found\b|PGRST116|failed \(404\)/i.test(msg)) {
    return 404;
  }
  if (/forbidden|unauthorized|cannot overwrite/i.test(msg)) {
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

export function validateExtensionManifestPayload(rawBody) {
  const src =
    rawBody?.manifest && typeof rawBody.manifest === "object"
      ? rawBody.manifest
      : rawBody;

  if (!src || typeof src !== "object") {
    throw new Error("Extension manifest object is required.");
  }

  const id = String(src.id || "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(id)) {
    throw new Error("Invalid extension id: must match /^[a-z0-9][a-z0-9._-]{1,63}$/.");
  }

  const name = String(src.name || "").trim();
  if (!name || name.length > 100) {
    throw new Error("Extension name is required (max 100 chars).");
  }

  const version = String(src.version || "1.0.0").trim();
  if (!/^\d+\.\d+\.\d+(-[A-Za-z0-9._-]+)?$/.test(version)) {
    throw new Error(`Invalid semantic version "${version}".`);
  }

  const category = String(src.category || "Systems").trim();
  const description = String(src.description || "").trim();
  const author = String(src.author || "Community").trim();
  const permissions = Array.isArray(src.permissions) ? src.permissions.map(String) : [];
  for (const perm of permissions) {
    if (!/^[a-z0-9:._-]+$/i.test(perm)) {
      throw new Error(`Invalid extension permission token: ${perm}`);
    }
  }

  const manifestWithoutSha = { ...src };
  delete manifestWithoutSha.sha256;
  if (!(rawBody?.manifest && typeof rawBody.manifest === "object")) {
    delete manifestWithoutSha.orgId;
    delete manifestWithoutSha.org_id;
  }

  const unknownKeys = Object.keys(manifestWithoutSha).filter(
    (k) => !ALLOWED_MANIFEST_KEYS.has(k)
  );

  const providedSha = String(rawBody?.sha256 || src.sha256 || "").trim().toLowerCase();
  const normalizedManifest = {
    id,
    name,
    version,
    category,
    description,
    author,
    permissions,
    ...(src.entrypoint ? { entrypoint: String(src.entrypoint) } : {}),
  };
  const normalizedDigest = computeManifestSha256(normalizedManifest);
  const normalizedSortedDigest = computeCanonicalSortedSha256(normalizedManifest);

  if (providedSha) {
    if (!/^[a-f0-9]{64}$/.test(providedSha)) {
      throw new Error("Invalid SHA-256 checksum format (expected 64 hex chars).");
    }
    if (unknownKeys.length > 0) {
      throw new Error(
        `Unknown manifest key(s) not permitted when sha256 is supplied: ${unknownKeys.join(", ")}`
      );
    }
    const validDigests = new Set([normalizedDigest, normalizedSortedDigest]);
    if (!validDigests.has(providedSha)) {
      throw new Error("Extension manifest SHA-256 checksum mismatch.");
    }
  }

  return {
    ...normalizedManifest,
    sha256: providedSha || normalizedDigest,
  };
}

export async function handleExtensionsRoute(req, res, pathnameOrCtx, urlArg, authCtxArg, storeArg) {
  const { pathname, url, authCtx: providedAuth, store } = parseRouteArgs(
    req,
    pathnameOrCtx,
    urlArg,
    authCtxArg,
    storeArg
  );

  if (!pathname.startsWith("/api/extensions")) {
    return false;
  }

  const authCtx = providedAuth || (await authenticateRequest(req));
  if (!authCtx.authenticated || !authCtx.user) {
    sendJsonCors(res, 401, { error: authCtx.error || "Authentication required" }, req);
    return true;
  }

  const method = (req.method || "GET").toUpperCase();
  const headerOrgId = String(req.headers?.["x-space-org"] || "").trim();

  // GET /api/extensions/registry
  if (method === "GET" && pathname === "/api/extensions/registry") {
    try {
      const orgId = await resolveEffectiveOrgId(
        authCtx,
        url.searchParams.get("orgId") || headerOrgId,
        store
      );
      const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin", "engineer", "viewer"], store);
      if (!rbac.ok) {
        sendJsonCors(res, rbac.status, { error: rbac.error }, req);
        return true;
      }

      const [registry, installed] = await Promise.all([
        store.listRegistryExtensions(),
        store.listInstalledExtensions(orgId),
      ]);
      const installedMap = new Map(installed.map((i) => [i.extension_id, i]));
      const extensions = registry.map((ext) => {
        const inst = installedMap.get(ext.id);
        return {
          ...ext,
          installed: Boolean(inst),
          enabled: inst ? Boolean(inst.enabled) : false,
        };
      });

      sendJsonCors(res, 200, { orgId, extensions, installed }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // POST /api/extensions/registry
  if (method === "POST" && pathname === "/api/extensions/registry") {
    const bodyRes = await readBodyOrRespond(req, res);
    if (!bodyRes.ok) return true;
    const body = bodyRes.body;

    let orgId;
    try {
      orgId = await resolveEffectiveOrgId(authCtx, body.orgId || body.org_id || headerOrgId, store);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    try {
      const validatedManifest = validateExtensionManifestPayload(body);
      const { sha256: validatedSha, ...manifestBase } = validatedManifest;
      const manifestToStore =
        validatedSha === computeManifestSha256(manifestBase)
          ? manifestBase
          : stableSortValue(manifestBase);
      const extension = await store.publishRegistryExtension(manifestToStore, { orgId });
      await store.appendAuditLog({
        org_id: orgId,
        actor_id: authCtx.user.id,
        action: "extension.publish",
        resource_type: "extension",
        resource_id: extension.id,
        details: { version: extension.version, sha256: extension.sha256 },
      });
      sendJsonCors(res, 201, { extension }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // POST /api/extensions/install
  if (method === "POST" && pathname === "/api/extensions/install") {
    const bodyRes = await readBodyOrRespond(req, res);
    if (!bodyRes.ok) return true;
    const body = bodyRes.body;

    let orgId;
    try {
      orgId = await resolveEffectiveOrgId(authCtx, body.orgId || body.org_id || headerOrgId, store);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    const extensionId = String(body.extensionId || body.extension_id || body.id || "").trim();
    if (!extensionId) {
      sendJsonCors(res, 400, { error: "extensionId is required." }, req);
      return true;
    }

    try {
      const registry = await store.listRegistryExtensions();
      const target = registry.find((e) => e.id === extensionId);
      if (!target) {
        sendJsonCors(res, 404, { error: `Extension not found in registry: ${extensionId}` }, req);
        return true;
      }

      const installed = await store.installExtension(orgId, extensionId, authCtx.user.id);
      await store.appendAuditLog({
        org_id: orgId,
        actor_id: authCtx.user.id,
        action: "extension.install",
        resource_type: "extension",
        resource_id: extensionId,
        details: { version: target.version },
      });
      sendJsonCors(res, 200, { installed, extension: target }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // PATCH /api/extensions/:id/toggle
  const toggleMatch = pathname.match(/^\/api\/extensions\/([^/]+)\/toggle$/);
  if (method === "PATCH" && toggleMatch) {
    const extId = decodeURIComponent(toggleMatch[1]);
    const bodyRes = await readBodyOrRespond(req, res);
    if (!bodyRes.ok) return true;
    const body = bodyRes.body;

    let orgId;
    try {
      orgId = await resolveEffectiveOrgId(
        authCtx,
        body.orgId || body.org_id || url.searchParams.get("orgId") || headerOrgId,
        store
      );
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    if (typeof body.enabled !== "boolean") {
      sendJsonCors(res, 400, { error: "Boolean field 'enabled' is required." }, req);
      return true;
    }

    try {
      const updated = await store.toggleInstalledExtension(orgId, extId, body.enabled);
      if (!updated) {
        sendJsonCors(res, 404, { error: `Extension "${extId}" is not installed in org "${orgId}".` }, req);
        return true;
      }

      await store.appendAuditLog({
        org_id: orgId,
        actor_id: authCtx.user.id,
        action: "extension.toggle",
        resource_type: "extension",
        resource_id: extId,
        details: { enabled: updated.enabled },
      });

      sendJsonCors(res, 200, { installed: updated }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  // DELETE /api/extensions/:id
  const delMatch = pathname.match(/^\/api\/extensions\/([^/]+)$/);
  if (method === "DELETE" && delMatch) {
    const extId = decodeURIComponent(delMatch[1]);
    let orgId;
    try {
      orgId = await resolveEffectiveOrgId(
        authCtx,
        url.searchParams.get("orgId") || headerOrgId,
        store
      );
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
      return true;
    }

    const rbac = await requireOrgRole(authCtx, orgId, ["owner", "admin"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    try {
      const uninstalled = await store.uninstallExtension(orgId, extId);
      if (!uninstalled) {
        sendJsonCors(res, 404, { error: `Installed extension "${extId}" not found.` }, req);
        return true;
      }

      await store.appendAuditLog({
        org_id: orgId,
        actor_id: authCtx.user.id,
        action: "extension.uninstall",
        resource_type: "extension",
        resource_id: extId,
        details: {},
      });

      sendJsonCors(res, 200, { uninstalled: true, orgId, id: extId }, req);
    } catch (err) {
      sendJsonCors(res, classifyStoreErrorStatus(err, 400), { error: err instanceof Error ? err.message : String(err) }, req);
    }
    return true;
  }

  return false;
}
