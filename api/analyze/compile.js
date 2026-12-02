import {
  getJsonBody,
  isAuthorizedRequest,
  runHostCompile,
  sendJson,
} from "../../server/core.js";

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

  try {
    const body = await getJsonBody(req);
    const result = await runHostCompile(body.language, body.code, body.filename);
    return sendJson(res, 200, result);
  } catch (err) {
    return sendJson(res, 400, { error: String(err) });
  }
}
