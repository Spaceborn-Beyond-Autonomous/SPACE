import {
  authenticateRequest,
  authorizeProjectAccess,
  requireOrgRole,
} from "../lib/security.js";
import { DEFAULT_ORG_ID, store } from "../lib/supabaseAdmin.js";
import { subscribeJobEvents } from "../lib/workerEvents.js";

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

async function canAccessWorkerJob(auth, job, storeInstance) {
  if (!auth?.authenticated || !auth.user) return false;
  if (auth.authMode === "local-dev" || auth.authMode === "access-token") {
    return true;
  }
  if (!job) return false;
  if (job.created_by && job.created_by === auth.user.id) {
    return true;
  }
  if (job.project_id) {
    const project = await storeInstance.getProject(job.project_id);
    if (project) {
      const access = await authorizeProjectAccess(
        auth,
        project,
        ["viewer", "engineer", "admin", "owner"],
        storeInstance
      );
      return access.ok;
    }
  }
  return false;
}

/**
 * Upgrades an HTTP request to a WebSocket streaming real-time worker job events
 * from `server/lib/workerEvents.js` (`status`, `stdout`, `stderr`, `done`).
 */
export async function attachWorkerWebSocket(wss, req, socket, head, url) {
  const auth = await authenticateRequest(req);
  if (!auth.authenticated) {
    rejectUpgrade(socket, 401, "Unauthorized");
    return;
  }

  const parsedUrl = url instanceof URL ? url : new URL(req.url || "/ws/workers", "http://localhost");
  const orgId = String(
    req.headers?.["x-space-org"] || parsedUrl.searchParams.get("orgId") || DEFAULT_ORG_ID
  );
  const rbac = await requireOrgRole(
    auth,
    orgId,
    ["viewer", "engineer", "admin", "owner"],
    store
  );
  if (!rbac.ok) {
    rejectUpgrade(socket, rbac.status === 401 ? 401 : 403, rbac.error || "Forbidden");
    return;
  }

  const jobId = parsedUrl.searchParams.get("jobId")?.trim() || "*";
  const isPrivilegedAllAccess =
    auth.authMode === "local-dev" || auth.authMode === "access-token";

  let existingJob = null;
  if (jobId !== "*") {
    try {
      existingJob = await store.getJob(jobId);
    } catch {
      existingJob = null;
    }
    if (existingJob) {
      const allowed = await canAccessWorkerJob(auth, existingJob, store);
      if (!allowed) {
        rejectUpgrade(socket, 403, "Forbidden: cross-tenant job access denied");
        return;
      }
    }
  }

  wss.handleUpgrade(req, socket, head, async (ws) => {
    let closed = false;
    const jobAccessCache = new Map();
    const safeSend = (payload) => {
      if (closed || ws.readyState !== 1) return;
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // ignore write errors on closing socket
      }
    };

    const checkEventAllowed = async (event) => {
      if (isPrivilegedAllAccess) return true;
      const evJobId = event?.jobId || jobId;
      if (!evJobId || evJobId === "*") return true;
      if (jobAccessCache.has(evJobId)) {
        return jobAccessCache.get(evJobId);
      }
      let jobRecord = null;
      if (
        event?.data &&
        typeof event.data === "object" &&
        (event.data.created_by !== undefined || event.data.project_id !== undefined)
      ) {
        jobRecord = event.data;
      } else {
        try {
          jobRecord = await store.getJob(evJobId);
        } catch {
          jobRecord = null;
        }
      }
      const allowed = await canAccessWorkerJob(auth, jobRecord, store);
      if (jobRecord) {
        if (jobAccessCache.size >= 200) {
          const oldestKey = jobAccessCache.keys().next().value;
          if (oldestKey !== undefined) jobAccessCache.delete(oldestKey);
        }
        jobAccessCache.set(evJobId, allowed);
      }
      return allowed;
    };

    const unsubscribe = subscribeJobEvents(jobId, (event) => {
      if (isPrivilegedAllAccess) {
        safeSend(event);
        return;
      }
      void checkEventAllowed(event).then((allowed) => {
        if (allowed) {
          safeSend(event);
        }
      });
    });

    const cleanup = () => {
      if (closed) return;
      closed = true;
      jobAccessCache.clear();
      unsubscribe();
    };

    ws.on("close", cleanup);
    ws.on("error", cleanup);

    if (jobId !== "*") {
      if (existingJob) {
        safeSend({
          type:
            existingJob.status === "succeeded" ||
            existingJob.status === "failed" ||
            existingJob.status === "cancelled"
              ? "done"
              : "status",
          jobId,
          data: existingJob,
          timestamp: new Date().toISOString(),
        });
      }
    } else {
      safeSend({
        type: "status",
        jobId: "*",
        data: { connected: true, channel: "all-jobs" },
        timestamp: new Date().toISOString(),
      });
    }
  });
}
