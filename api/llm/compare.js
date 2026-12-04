import {
  compareAcrossProviders,
  getJsonBody,
  isAuthorizedRequest,
  sendJson,
} from "../../server/core.js";
import { authenticateRequest } from "../../server/lib/security.js";

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return sendJson(res, 204, {});
  }
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method not allowed" });
  }
  if (!isAuthorizedRequest(req)) {
    return sendJson(res, 401, { error: "Unauthorized" });
  }
  if (process.env.NODE_ENV === "production") {
    const auth = await authenticateRequest(req);
    if (!auth?.authenticated) {
      return sendJson(res, 401, { error: auth?.error || "Unauthorized" });
    }
  }

  try {
    const body = await getJsonBody(req);
    const result = await compareAcrossProviders(body);
    return sendJson(res, 200, result);
  } catch (err) {
    return sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}
