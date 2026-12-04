import { detectHostCompilers, sendJson } from "../server/core.js";

export default function handler(req, res) {
  if (req.method === "OPTIONS") {
    return sendJson(res, 204, {});
  }
  if (req.method !== "GET") {
    return sendJson(res, 405, { error: "Method not allowed" });
  }

  return sendJson(res, 200, {
    status: "ok",
    service: "space-studio",
    runtime: "vercel-serverless",
    compilers: detectHostCompilers(),
    envConfigured: {
      anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
      openai: Boolean(process.env.OPENAI_API_KEY),
      gemini: Boolean(process.env.GEMINI_API_KEY),
      deepseek: Boolean(process.env.DEEPSEEK_API_KEY),
      onPremVllm: Boolean(process.env.SPACEBORN_VLLM_URL && process.env.SPACEBORN_VLLM_KEY),
    },
    fullStack: {
      supabaseConfigured: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY),
      renderBackendConfigured: Boolean(process.env.RENDER_BACKEND_URL),
      workerConfigured: Boolean(process.env.WORKER_URL),
      a2aAgentCard: "/.well-known/agent.json",
    },
  });
}
