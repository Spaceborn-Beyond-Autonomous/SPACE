import type {
  LlmConnectionSettings,
  MultiAiResponseItem,
  SystemsLanguage,
  TokenCompressionStats,
  UserPersona,
} from "./types";

/**
 * Queries real configured LLM providers via /api/llm/compare when available,
 * and falls back transparently to an explicit "routing preview" when no keys
 * are configured (never fabricating live provider answers).
 */
export async function fetchMultiAiComparison(params: {
  prompt: string;
  code: string;
  filename: string;
  track: SystemsLanguage;
  persona: UserPersona;
  tokenStats: TokenCompressionStats;
  llmSettings: LlmConnectionSettings;
}): Promise<MultiAiResponseItem[]> {
  const { prompt, code, filename, track, persona, tokenStats, llmSettings } = params;

  const sessionKeys: Record<string, string> = {};
  if (llmSettings.mode === "live-api" && llmSettings.apiKey.trim()) {
    sessionKeys[llmSettings.provider] = llmSettings.apiKey.trim();
  }

  try {
    const res = await fetch("/api/llm/compare", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        code,
        filename,
        language: track,
        sessionKeys,
      }),
    });

    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.results) && data.mode === "live") {
        return data.results.map(
          (r: {
            aiName: string;
            modelId: string;
            status: "live" | "unconfigured" | "error";
            tokenEstimate: number | null;
            latencyMs?: number | null;
            summary: string;
          }) => ({
            aiName: r.aiName,
            modelId: r.modelId,
            status: r.status,
            verdict:
              r.status === "live" &&
              ((r.aiName === "Claude" && (track === "rust" || track === "cpp")) ||
                (r.aiName === "GPT" && track === "c") ||
                (r.aiName === "Gemini" && track === "fullstack") ||
                (r.aiName === "DeepSeek" && track === "rtl"))
                ? "Recommended"
                : "Alternative",
            tokenEstimate: r.tokenEstimate,
            latencyMs: r.latencyMs,
            summary: r.summary,
          })
        );
      }
    }
  } catch {
    // Offline or backend unavailable -> fall through to explicit routing preview
  }

  return buildRoutingPreview({ track, persona, tokenStats });
}

export function buildRoutingPreview(params: {
  track: SystemsLanguage;
  persona: UserPersona;
  tokenStats: TokenCompressionStats;
}): MultiAiResponseItem[] {
  const { track, persona, tokenStats } = params;
  const est = tokenStats.compactedEstTokens;
  const prefix = persona === "student" ? "[Preview · Unconnected] " : "[Routing Preview] ";

  return [
    {
      aiName: "Claude",
      modelId: "anthropic/claude-sonnet-4-5",
      status: "preview",
      verdict: track === "rust" || track === "cpp" ? "Recommended" : "Alternative",
      tokenEstimate: est,
      summary: `${prefix}Best fit for Rust lifetimes & C++ RAII refactors. Add ANTHROPIC_API_KEY to compare live.`,
    },
    {
      aiName: "GPT",
      modelId: "openai/gpt-4.1",
      status: "preview",
      verdict: track === "c" ? "Recommended" : "Alternative",
      tokenEstimate: est,
      summary: `${prefix}Best fit for deterministic C11 bounds & bit logic. Add OPENAI_API_KEY to compare live.`,
    },
    {
      aiName: "Gemini",
      modelId: "google/gemini-3.8-flash",
      status: "preview",
      verdict: track === "fullstack" ? "Recommended" : "Alternative",
      tokenEstimate: est,
      summary: `${prefix}Best fit for large full-stack repos (1M+ ctx). Add GEMINI_API_KEY to compare live.`,
    },
    {
      aiName: "DeepSeek",
      modelId: "deepseek/deepseek-chat",
      status: "preview",
      verdict: track === "rtl" ? "Recommended" : "Alternative",
      tokenEstimate: est,
      summary: `${prefix}Low-cost RTL & on-prem option. Add DEEPSEEK_API_KEY to compare live.`,
    },
  ];
}
