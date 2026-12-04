import crypto from "node:crypto";
import { buildAnsaAgentCard } from "../../api/a2a/agent-card.js";
import {
  authenticateRequest,
  getJsonBody,
  requireOrgRole,
  resolveAndValidateExternalUrl,
  sendJsonCors,
} from "../lib/security.js";
import { DEFAULT_ORG_ID, store } from "../lib/supabaseAdmin.js";

function resolveBaseUrlFromReq(req) {
  const host = req?.headers?.host;
  if (!host) return undefined;
  const proto = String(req?.headers?.["x-forwarded-proto"] || "http").split(",")[0].trim();
  return `${proto}://${host}`;
}

async function fetchRemoteAgentCard(cardUrl) {
  const validated = await resolveAndValidateExternalUrl(cardUrl);
  const parsed = new URL(validated);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Unsupported protocol for remote agent card");
  }
  const safeHref = `${parsed.origin}${parsed.pathname}${parsed.search}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const resp = await fetch(safeHref, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Remote agent card fetch failed (${resp.status})`);
    }
    const json = await resp.json();
    if (!json || typeof json !== "object" || !json.name) {
      throw new Error("Remote agent card is missing required 'name' field");
    }
    return { validatedUrl: validated, card: json };
  } finally {
    clearTimeout(timer);
  }
}

async function delegateRemoteA2aTask(remoteUrl, taskPayload) {
  const validated = await resolveAndValidateExternalUrl(remoteUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const resp = await fetch(`${validated.replace(/\/+$/, "")}/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(taskPayload),
      redirect: "error",
      signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`Remote A2A task failed (${resp.status}): ${text.slice(0, 300)}`);
    }
    return text ? JSON.parse(text) : {};
  } finally {
    clearTimeout(timer);
  }
}

function executeLocalAnsaTask(input) {
  const skillId = String(input?.skillId || input?.skill || "systems-code-audit");
  const prompt = String(input?.prompt || input?.message || "").trim();
  const code = String(input?.code || "");
  const language = String(input?.language || "c");

  if (skillId === "rtl-eda-orchestration" || language === "rtl") {
    const hasModule = /\bmodule\s+[A-Za-z_]\w*/.test(code);
    const hasEndmodule = /\bendmodule\b/.test(code);
    return {
      status: "completed",
      output: {
        agent: "ANSA",
        skillId: "rtl-eda-orchestration",
        summary: hasModule && hasEndmodule
          ? "RTL module structure reviewed cleanly. Use /api/eda/simulate or /api/eda/synthesize for host EDA execution."
          : "RTL review completed. Provide complete module/endmodule SystemVerilog source for simulation/synthesis.",
        verificationScope: "static-pattern-review-only",
      },
      artifacts: [],
    };
  }

  return {
    status: "completed",
    output: {
      agent: "ANSA",
      skillId,
      summary: prompt
        ? `ANSA processed A2A task (${skillId}): ${prompt.slice(0, 240)}`
        : `ANSA completed A2A task for skill '${skillId}'.`,
      language,
      codeBytes: Buffer.byteLength(code, "utf8"),
    },
    artifacts: [],
  };
}

export async function handleA2aRoute(req, res, pathname, url, authCtx) {
  const parsedUrl = url instanceof URL ? url : new URL(req.url || pathname || "/", "http://localhost");
  const cleanPath = pathname || parsedUrl.pathname;

  // Public A2A discovery endpoint
  if (req.method === "GET" && cleanPath === "/.well-known/agent.json") {
    const card = buildAnsaAgentCard(resolveBaseUrlFromReq(req));
    sendJsonCors(res, 200, card, req);
    return true;
  }

  if (!cleanPath.startsWith("/api/a2a")) {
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

  // GET /api/a2a/agents
  if (req.method === "GET" && cleanPath === "/api/a2a/agents") {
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

    const remoteAgents = await store.listA2aAgents(orgId);
    const localCard = buildAnsaAgentCard(resolveBaseUrlFromReq(req));
    const builtinAgent = {
      id: "builtin-ansa",
      org_id: orgId,
      name: localCard.name,
      card_url: "/.well-known/agent.json",
      agent_card: localCard,
      enabled: true,
      builtin: true,
      created_at: "2026-12-03T00:00:00.000Z",
    };

    sendJsonCors(res, 200, { agents: [builtinAgent, ...remoteAgents] }, req);
    return true;
  }

  // POST /api/a2a/agents
  if (req.method === "POST" && cleanPath === "/api/a2a/agents") {
    let body;
    try {
      body = await getJsonBody(req);
    } catch {
      sendJsonCors(res, 400, { error: "Invalid JSON body" }, req);
      return true;
    }

    const targetOrgId = String(body.org_id || body.orgId || orgId);
    const rbac = await requireOrgRole(auth, targetOrgId, ["owner", "admin", "engineer"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    const cardUrl = body.cardUrl || body.card_url || "";
    let validatedCardUrl = null;
    let agentCard = body.agentCard || body.agent_card || null;

    if (cardUrl) {
      try {
        validatedCardUrl = await resolveAndValidateExternalUrl(cardUrl);
        if (!agentCard && body.fetchCard !== false) {
          try {
            const fetched = await fetchRemoteAgentCard(validatedCardUrl);
            agentCard = fetched.card;
          } catch (err) {
            if (body.strictFetch === true) {
              sendJsonCors(
                res,
                502,
                { error: err instanceof Error ? err.message : String(err) },
                req
              );
              return true;
            }
          }
        }
      } catch (err) {
        sendJsonCors(res, 400, { error: err instanceof Error ? err.message : String(err) }, req);
        return true;
      }
    }

    if (agentCard && typeof agentCard === "object" && agentCard.url) {
      try {
        agentCard = {
          ...agentCard,
          url: await resolveAndValidateExternalUrl(agentCard.url),
        };
      } catch (err) {
        sendJsonCors(res, 400, { error: err instanceof Error ? err.message : String(err) }, req);
        return true;
      }
    }

    if (!agentCard && !body.name) {
      sendJsonCors(res, 400, { error: "Either 'cardUrl', 'agentCard', or 'name' is required" }, req);
      return true;
    }

    const resolvedCard = agentCard || {
      name: String(body.name || "External A2A Agent"),
      description: String(body.description || "Registered remote A2A agent"),
      url: validatedCardUrl || "",
      version: String(body.version || "1.0.0"),
      skills: Array.isArray(body.skills) ? body.skills : [],
    };

    const saved = await store.saveA2aAgent({
      org_id: targetOrgId,
      name: String(body.name || resolvedCard.name || "External A2A Agent"),
      card_url: validatedCardUrl,
      agent_card: resolvedCard,
      enabled: body.enabled !== false,
    });

    await store.appendAuditLog({
      org_id: targetOrgId,
      actor_id: auth.user.id,
      action: "a2a.agent.registered",
      resource_type: "a2a_agent",
      resource_id: saved.id,
      details: { name: saved.name, card_url: validatedCardUrl },
    });

    sendJsonCors(res, 201, { agent: saved }, req);
    return true;
  }

  // POST /api/a2a/tasks
  if (req.method === "POST" && cleanPath === "/api/a2a/tasks") {
    let body;
    try {
      body = await getJsonBody(req);
    } catch {
      sendJsonCors(res, 400, { error: "Invalid JSON body" }, req);
      return true;
    }

    const rbac = await requireOrgRole(auth, orgId, ["owner", "admin", "engineer"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    const taskId = body.id || crypto.randomUUID();
    const rawAgentId = body.agentId || body.agent_id || null;
    const isBuiltin = !rawAgentId || rawAgentId === "builtin-ansa";

    let targetAgent = null;
    if (!isBuiltin) {
      const agents = await store.listA2aAgents(orgId);
      targetAgent = agents.find((a) => a.id === rawAgentId) || null;
      if (!targetAgent) {
        sendJsonCors(res, 404, { error: "Target A2A agent not found" }, req);
        return true;
      }
      if (targetAgent.enabled === false) {
        sendJsonCors(res, 409, { error: "Target A2A agent is disabled" }, req);
        return true;
      }
    }

    const input =
      body.input && typeof body.input === "object"
        ? body.input
        : {
            prompt: body.prompt || body.message || "",
            skillId: body.skillId || body.skill || "systems-code-audit",
            language: body.language || "c",
            code: body.code || "",
          };

    // Persist initial submitted task (keep agent_id null if builtin virtual id for SQL FK safety)
    const dbAgentId = isBuiltin ? null : rawAgentId;
    let task = await store.saveA2aTask({
      id: taskId,
      agent_id: dbAgentId,
      project_id: body.projectId || body.project_id || null,
      status: "submitted",
      input,
      output: null,
      artifacts: [],
    });

    if (body.deferExecution === true) {
      sendJsonCors(res, 201, { task }, req);
      return true;
    }

    if (!isBuiltin && targetAgent) {
      const remoteEndpoint = targetAgent.agent_card?.url || targetAgent.card_url;
      if (remoteEndpoint) {
        try {
          const remoteRes = await delegateRemoteA2aTask(remoteEndpoint, { id: taskId, input });
          task = await store.saveA2aTask({
            ...task,
            status: remoteRes.status || "completed",
            output: remoteRes.output || remoteRes,
            artifacts: Array.isArray(remoteRes.artifacts) ? remoteRes.artifacts : [],
          });
          sendJsonCors(res, 201, { task }, req);
          return true;
        } catch (err) {
          task = await store.saveA2aTask({
            ...task,
            status: "failed",
            output: { error: err instanceof Error ? err.message : String(err) },
          });
          sendJsonCors(res, 502, { error: task.output.error, task }, req);
          return true;
        }
      }
    }

    const result = executeLocalAnsaTask(input);
    task = await store.saveA2aTask({
      ...task,
      status: result.status,
      output: result.output,
      artifacts: result.artifacts,
    });

    sendJsonCors(res, 201, { task }, req);
    return true;
  }

  // POST /api/a2a/tasks/:id/cancel
  const cancelMatch = cleanPath.match(/^\/api\/a2a\/tasks\/([^/]+)\/cancel$/);
  if (req.method === "POST" && cancelMatch) {
    const rbac = await requireOrgRole(auth, orgId, ["owner", "admin", "engineer"], store);
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }

    const taskId = decodeURIComponent(cancelMatch[1]);
    const existing = await store.getA2aTask(taskId);
    if (!existing) {
      sendJsonCors(res, 404, { error: "A2A task not found" }, req);
      return true;
    }

    const updated = await store.saveA2aTask({
      ...existing,
      status: "cancelled",
      output: existing.output || { cancelledBy: auth.user.id, cancelledAt: new Date().toISOString() },
    });
    sendJsonCors(res, 200, { task: updated }, req);
    return true;
  }

  // GET /api/a2a/tasks/:id
  const getTaskMatch = cleanPath.match(/^\/api\/a2a\/tasks\/([^/]+)$/);
  if (req.method === "GET" && getTaskMatch) {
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

    const taskId = decodeURIComponent(getTaskMatch[1]);
    const task = await store.getA2aTask(taskId);
    if (!task) {
      sendJsonCors(res, 404, { error: "A2A task not found" }, req);
      return true;
    }
    sendJsonCors(res, 200, { task }, req);
    return true;
  }

  return false;
}
