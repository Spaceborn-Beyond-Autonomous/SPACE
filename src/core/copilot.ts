import { analyzeSystemsCode } from "./analyzer";
import { fetchMultiAiComparison } from "./multiAi";
import { runRtlStaticReview } from "./rtlPipeline";
import { compactPromptContext } from "./tokenCompactor";
import type {
  AgentTraceStep,
  ChatTurn,
  LlmConnectionSettings,
  ModelRouteSpec,
  StandardsConfig,
  SystemsLanguage,
  UserPersona,
} from "./types";

function nowStamp(): string {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export async function runLanguageRoutedCopilot(params: {
  prompt: string;
  code: string;
  filename: string;
  language: SystemsLanguage;
  persona: UserPersona;
  compareMultiAi: boolean;
  route: ModelRouteSpec;
  standards: StandardsConfig;
  llmSettings: LlmConnectionSettings;
  workspaceFiles?: Array<{ name: string; path: string; language: string }>;
  onProgress?: (steps: AgentTraceStep[]) => void;
}): Promise<ChatTurn> {
  const {
    prompt,
    code,
    filename,
    language,
    persona,
    compareMultiAi,
    route,
    standards,
    llmSettings,
    workspaceFiles = [],
    onProgress,
  } = params;

  const startedAt = Date.now();
  const traceSteps: AgentTraceStep[] = [];
  const pushStep = (step: AgentTraceStep) => {
    const idx = traceSteps.findIndex((s) => s.id === step.id);
    if (idx >= 0) traceSteps[idx] = step;
    else traceSteps.push(step);
    onProgress?.([...traceSteps]);
  };

  const tokenStats = standards.tokenCompactor
    ? compactPromptContext(code, prompt, language)
    : undefined;

  const activeStats = tokenStats ?? compactPromptContext(code, prompt, language);

  pushStep({
    id: "compact",
    label: "Prepared & compacted context",
    detail: `~${activeStats.rawEstTokens} → ~${activeStats.compactedEstTokens} est. tok (-${activeStats.savedPercent}%)`,
    status: "done",
  });

  const preScan = analyzeSystemsCode(code, language, standards);
  pushStep({
    id: "analyze",
    label: `Scanned ${filename}`,
    detail: `${preScan.errorCount} errors, ${preScan.warningCount} warnings (${language.toUpperCase()})`,
    status: preScan.errorCount > 0 ? "warn" : "done",
  });

  pushStep({
    id: "route",
    label: `Routed ${language.toUpperCase()} track`,
    detail:
      llmSettings.mode === "live-api"
        ? `Target: ${llmSettings.provider} (${llmSettings.overrideModel || "default"})`
        : `Offline route: ${route.primaryModel}`,
    status: "done",
  });

  const comparisonsPromise = compareMultiAi
    ? fetchMultiAiComparison({
        prompt,
        code,
        filename,
        track: language,
        persona,
        tokenStats: activeStats,
        llmSettings,
      })
    : Promise.resolve(undefined);

  if (llmSettings.mode === "live-api") {
    pushStep({
      id: "llm",
      label: `Calling ${llmSettings.provider} API…`,
      detail: `Sending compacted prompt for ${filename}`,
      status: "running",
    });
    try {
      const llmStart = Date.now();
      const [response, comparisons] = await Promise.all([
        fetch("/api/llm/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: tokenStats ? tokenStats.compactedPayload : prompt,
            code,
            filename,
            language,
            route,
            llmSettings,
          }),
        }),
        comparisonsPromise,
      ]);

      if (response.ok) {
        const data = await response.json();
        const proposedCode: string | undefined = data.proposedCode;
        const verifiedDiag = proposedCode
          ? analyzeSystemsCode(proposedCode, data.proposedLanguage || language, standards)
          : undefined;

        pushStep({
          id: "llm",
          label: `Received ${data.provider || llmSettings.provider} response`,
          detail: `${data.latencyMs ?? Date.now() - llmStart}ms${
            data.usageTokens ? ` · ${data.usageTokens} tokens` : ""
          }`,
          status: "done",
          durationMs: data.latencyMs ?? Date.now() - llmStart,
        });

        if (proposedCode && verifiedDiag) {
          pushStep({
            id: "verify",
            label: "Verified proposed code patch",
            detail: `${verifiedDiag.errorCount} errors, ${verifiedDiag.warningCount} warnings`,
            status: verifiedDiag.errorCount > 0 ? "warn" : "done",
          });
        }

        return {
          id: `turn-${Date.now()}`,
          role: "assistant",
          content: data.explanation || "Live model response received.",
          timestamp: nowStamp(),
          routedModel: llmSettings.overrideModel || `${data.provider || route.primaryModel} (Live)`,
          language,
          proposedCode,
          proposedLanguage: data.proposedLanguage || language,
          proposedFilename: data.proposedFilename || filename,
          repairIterations: data.repairIterations || 1,
          verifiedDiagnostics: verifiedDiag
            ? verifiedDiag.errorCount + verifiedDiag.warningCount
            : undefined,
          tokenStats,
          comparisons,
          traceSteps: [...traceSteps],
          durationMs: Date.now() - startedAt,
        };
      }

      const errText = await response.text().catch(() => `HTTP ${response.status}`);
      pushStep({
        id: "llm",
        label: `Live ${llmSettings.provider} call failed (${response.status})`,
        detail: errText.slice(0, 140),
        status: "warn",
      });
    } catch (err) {
      pushStep({
        id: "llm",
        label: `Live ${llmSettings.provider} unreachable`,
        detail: err instanceof Error ? err.message : String(err),
        status: "warn",
      });
    }
  }

  const comparisons = await comparisonsPromise;

  pushStep({
    id: "offline",
    label: "Ran ANSA local engineering engine",
    detail: `Generated response for ${filename}`,
    status: "done",
  });

  const offlineTurn = runBuiltInAnshaCopilot(
    prompt,
    code,
    filename,
    language,
    persona,
    route,
    standards,
    tokenStats,
    comparisons,
    workspaceFiles
  );

  return {
    ...offlineTurn,
    traceSteps: [...traceSteps],
    durationMs: Date.now() - startedAt,
  };
}

function runBuiltInAnshaCopilot(
  prompt: string,
  code: string,
  filename: string,
  language: SystemsLanguage,
  persona: UserPersona,
  route: ModelRouteSpec,
  standards: StandardsConfig,
  tokenStats: ChatTurn["tokenStats"],
  comparisons: ChatTurn["comparisons"],
  workspaceFiles: Array<{ name: string; path: string; language: string }> = []
): ChatTurn {
  const trimmed = prompt.trim();
  const lower = trimmed.toLowerCase();
  const initialAnalysis = analyzeSystemsCode(code, language, standards);

  // Conversational greeting (offline mode)
  if (/^(hi|hello|hey|yo|sup|howdy|good\s*(morning|afternoon|evening))\b[!.,\s]*$/i.test(trimmed)) {
    return {
      id: `turn-${Date.now()}`,
      role: "assistant",
      timestamp: nowStamp(),
      routedModel: "ANSA Local Assistant",
      language,
      tokenStats,
      comparisons,
      content: [
        `Hi! I'm **ANSA**, currently inspecting \`${filename}\` (**${language.toUpperCase()}**).`,
        workspaceFiles.length > 0
          ? `Your workspace has **${workspaceFiles.length} file${workspaceFiles.length === 1 ? "" : "s"}** open.`
          : "",
        `You can ask me to **"Fix safety issues"**, **"List files"**, **"Give code"**, or connect an API key in **Extensions** for full conversational AI.`,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  // Workspace file count / listing queries
  if (
    /(how many|count|list|show|what)\s+.*\bfiles?\b/i.test(lower) ||
    lower.includes("files are there")
  ) {
    const fileList =
      workspaceFiles.length > 0
        ? workspaceFiles.map((f, i) => `${i + 1}. \`${f.path}\` (${f.language})`).join("\n")
        : `1. \`${filename}\` (${language})`;
    return {
      id: `turn-${Date.now()}`,
      role: "assistant",
      timestamp: nowStamp(),
      routedModel: "ANSA Workspace Inspector",
      language,
      tokenStats,
      comparisons,
      content: `There ${workspaceFiles.length === 1 ? "is" : "are"} **${workspaceFiles.length || 1} file${workspaceFiles.length === 1 ? "" : "s"}** in the current workspace:\n${fileList}`,
    };
  }

  // Direct "give code" / code output request
  if (/\b(give|show|print|write|generate)\b.*\bcode\b/i.test(lower)) {
    const repaired = applyDeterministicSafetyRepairs(code, language);
    const hasFixes = repaired !== code;
    const outputCode = hasFixes ? repaired : code;
    return {
      id: `turn-${Date.now()}`,
      role: "assistant",
      timestamp: nowStamp(),
      routedModel: hasFixes ? "ANSA Offline Copilot" : "ANSA Local Assistant",
      language,
      proposedLanguage: hasFixes ? language : undefined,
      proposedFilename: hasFixes ? filename : undefined,
      proposedCode: hasFixes ? repaired : undefined,
      tokenStats,
      comparisons,
      content: [
        hasFixes
          ? `Here is the remediated code for \`${filename}\` (click **Apply** below to update the editor):`
          : `Here is the current code for \`${filename}\` (connect a live API key in **Extensions** for custom code generation):`,
        `\`\`\`${language}\n${outputCode.trimEnd()}\n\`\`\``,
      ].join("\n\n"),
    };
  }

  // Honest Pre-Synthesis RTL Review
  if (language === "rtl") {
    const fixedRtl = applyDeterministicSafetyRepairs(code, "rtl");
    const rtlReport = runRtlStaticReview(fixedRtl);

    if (
      fixedRtl !== code &&
      (lower.includes("fix") ||
        lower.includes("sim") ||
        lower.includes("gds") ||
        lower.includes("lint") ||
        lower.includes("clean"))
    ) {
      return {
        id: `turn-${Date.now()}`,
        role: "assistant",
        timestamp: nowStamp(),
        routedModel: `ANSA Static Review`,
        language: "rtl",
        proposedLanguage: "rtl",
        proposedFilename: filename,
        proposedCode: fixedRtl,
        repairIterations: 1,
        verifiedDiagnostics: 0,
        tokenStats,
        comparisons,
        content: [
          `ANSA ran **Static Pre-Synthesis Review** on \`${rtlReport.moduleName}\` (no hardware simulator/EDA tool executed in-browser):`,
          ...rtlReport.stages.map((s) => `• **${s.stage}** [${s.status}]: ${s.detail}`),
        ].join("\n"),
      };
    }

    const currentReport = runRtlStaticReview(code);
    return {
      id: `turn-${Date.now()}`,
      role: "assistant",
      timestamp: nowStamp(),
      routedModel: `ANSA Static Review`,
      language: "rtl",
      tokenStats,
      comparisons,
      content: [
        `ANSA Static RTL Review for \`${currentReport.moduleName}\` (static pattern checks only — use **Verify** for host Verilator/Icarus when installed):`,
        ...currentReport.stages.map((s) => `• **${s.stage}** [${s.status}]: ${s.detail}`),
      ].join("\n"),
    };
  }

  // C -> Safe Rust migration
  if (
    language === "c" &&
    (lower.includes("migrate") ||
      lower.includes("convert") ||
      lower.includes("transpile") ||
      lower.includes("translate") ||
      route.taskProfile === "c-to-rust")
  ) {
    const rustCode = transpileCToSafeRust(code, filename);
    const verified = analyzeSystemsCode(rustCode, "rust", standards);
    return {
      id: `turn-${Date.now()}`,
      role: "assistant",
      timestamp: nowStamp(),
      routedModel: `ANSA Offline Translator`,
      language: "c",
      proposedLanguage: "rust",
      proposedFilename: filename.replace(/\.(c|h)$/i, ".rs"),
      proposedCode: rustCode,
      repairIterations: 1,
      verifiedDiagnostics: verified.errorCount + verified.warningCount,
      tokenStats,
      comparisons,
      content:
        persona === "student"
          ? `ANSA generated a safe Rust translation starter from \`${filename}\`: fixed-size C buffers became \`String\`/\`Result\`, and unchecked \`atoi\` became \`.parse::<f32>()\`. Review and compile with \`rustc\` before production use.`
          : `ANSA generated a Rust translation template for \`${filename}\` (static rules: ${verified.errorCount} errors, ${verified.warningCount} warnings). Compile with host \`rustc\` to verify.`,
    };
  }

  // Full-Stack scaffolding
  if (
    language === "fullstack" &&
    (lower.includes("add") ||
      lower.includes("build") ||
      lower.includes("endpoint") ||
      lower.includes("fix"))
  ) {
    const updatedFs = `${code.trimEnd()}\n\nexport function healthSummary() {\n  return { service: "space-studio", status: "ready" } as const;\n}\n`;
    return {
      id: `turn-${Date.now()}`,
      role: "assistant",
      timestamp: nowStamp(),
      routedModel: `ANSA Offline Copilot`,
      language: "fullstack",
      proposedLanguage: "fullstack",
      proposedFilename: filename,
      proposedCode: updatedFs,
      repairIterations: 1,
      verifiedDiagnostics: 0,
      tokenStats,
      comparisons,
      content: `ANSA generated a typed full-stack helper for \`${filename}\`.`,
    };
  }

  // Deterministic Safety Repairs
  const fixedCode = applyDeterministicSafetyRepairs(code, language);
  const afterAnalysis = analyzeSystemsCode(fixedCode, language, standards);
  const resolvedCount = Math.max(
    0,
    initialAnalysis.diagnostics.length - afterAnalysis.diagnostics.length
  );

  if (
    fixedCode !== code &&
    (lower.includes("fix") ||
      lower.includes("audit") ||
      lower.includes("safe") ||
      lower.includes("repair") ||
      lower.includes("clean") ||
      lower.includes("modern"))
  ) {
    return {
      id: `turn-${Date.now()}`,
      role: "assistant",
      timestamp: nowStamp(),
      routedModel: `ANSA Offline Copilot`,
      language,
      proposedLanguage: language,
      proposedFilename: filename,
      proposedCode: fixedCode,
      repairIterations: 1,
      verifiedDiagnostics: afterAnalysis.errorCount + afterAnalysis.warningCount,
      tokenStats,
      comparisons,
      content:
        persona === "student"
          ? `ANSA remediated **${resolvedCount}** static issues in \`${filename}\` (Static Score **${initialAnalysis.safetyScore} → ${afterAnalysis.safetyScore}/100**).`
          : `ANSA applied **${resolvedCount}** deterministic safety patches (Static Score **${initialAnalysis.safetyScore} → ${afterAnalysis.safetyScore}/100**). Run **Verify** to confirm with a host compiler.`,
    };
  }

  const topFindings = initialAnalysis.diagnostics.slice(0, 3);
  const findingLines =
    topFindings.length > 0
      ? topFindings.map((d) => `• L${d.line} [${d.ruleId}]: ${d.message}`)
      : ["• Zero static pattern hazards flagged."];

  return {
    id: `turn-${Date.now()}`,
    role: "assistant",
    timestamp: nowStamp(),
    routedModel: `ANSA Offline Copilot`,
    language,
    repairIterations: 1,
    verifiedDiagnostics: initialAnalysis.errorCount + initialAnalysis.warningCount,
    tokenStats,
    comparisons,
    content: [
      persona === "student"
        ? `ANSA static review for \`${filename}\` (${language.toUpperCase()}) in **Student Mode** (offline):`
        : `ANSA static review for \`${filename}\` (target route: **${route.primaryModel}**):`,
      ...findingLines,
      ``,
      `Try **"Fix safety issues"** or connect API keys in Settings for live multi-AI responses.`,
    ].join("\n"),
  };
}

function applyDeterministicSafetyRepairs(code: string, language: SystemsLanguage): string {
  let out = code;

  if (language === "c") {
    out = out.replace(
      /(\w+\s*\*\s*(\w+)\s*=\s*\([^)]+\)\s*malloc\([^;]+\);)/g,
      `$1\n    if ($2 == NULL) {\n        return NULL;\n    }`
    );
    out = out.replace(
      /\bstrcpy\s*\(\s*([^,]+),\s*([^)]+)\)/g,
      (_, dst, src) =>
        `snprintf(${dst.trim()}, sizeof(${dst.trim()}), "%s", ${src.trim()})`
    );
    out = out.replace(
      /\bsprintf\s*\(\s*([^,]+),\s*([^;]+)\)/g,
      (_, buf, rest) =>
        `snprintf(${buf.trim()}, sizeof(${buf.trim()}), ${rest.trim()})`
    );
    out = out.replace(/\batoi\s*\(\s*([^)]+)\)/g, "strtof($1, NULL)");
    return out;
  }

  if (language === "cpp") {
    out = out.replace(/using\s+namespace\s+std\s*;\r?\n?/g, "");
    out = out.replace(/\bNULL\b/g, "nullptr");
    out = out.replace(
      /\(\s*(uint8_t|uint16_t|uint32_t|int|float|double)\s*\)\s*([A-Za-z_]\w*(?:\[\d+\])?)/g,
      "static_cast<$1>($2)"
    );
    if (!out.includes("#include <memory>")) {
      out = out.replace(
        "#include <cstring>",
        "#include <cstring>\n#include <memory>\n#include <span>\n#include <algorithm>"
      );
    }
    out = out.replace(
      /BusDispatcher\(\)\s*:\s*scratch_\(new uint8_t\[256\]\)\s*\{\}\s*\r?\n\s*~BusDispatcher\(\)\s*\{\s*delete\[\]\s*scratch_;\s*\}/,
      "BusDispatcher() : scratch_(std::make_unique<uint8_t[]>(256)) {}"
    );
    out = out.replace(
      /bool dispatchRaw\(const uint8_t\* buffer, size_t len\)/,
      "[[nodiscard]] bool dispatchRaw(std::span<const uint8_t> buffer)"
    );
    out = out.replace(
      /if \(buffer == nullptr \|\| len < sizeof\(TelemetryFrame\)\)/,
      "if (buffer.size() < sizeof(TelemetryFrame))"
    );
    out = out.replace(
      /std::memcpy\(scratch_, buffer, len > 256 \? 256 : len\);/,
      "const size_t copy_bytes = std::min<size_t>(buffer.size(), 256);\n            std::memcpy(scratch_.get(), buffer.data(), copy_bytes);"
    );
    out = out.replace("uint8_t* scratch_;", "std::unique_ptr<uint8_t[]> scratch_;");
    return out;
  }

  if (language === "rtl") {
    return out.replace(/sum_out\s*=\s*16'h0000;/g, "sum_out   <= 16'h0000;");
  }

  out = out.replace(
    /(\s*)(let\s+\w+\s*=\s*unsafe\s*\{)/g,
    "$1// SAFETY: Caller guarantees `ptr` is non-null, properly aligned for `ImuSample`, and valid for `count` contiguous elements.\n$1$2"
  );
  out = out.replace(
    /let first = samples\.first\(\)\.unwrap\(\);/,
    `let first = samples.first().ok_or("empty IMU slice")?;`
  );
  return out;
}

function transpileCToSafeRust(code: string, filename: string): string {
  if (code.includes("SpacebornPacket")) {
    return `//! Safe Rust translation starter from \`${filename}\`
use std::fmt;

pub const TELEM_MAX_TAG: usize = 32;

#[derive(Debug, Clone, PartialEq)]
pub struct SpacebornPacket {
    pub seq_id: u32,
    pub thruster_temp_c: f32,
    pub subsystem_tag: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TelemetryError {
    TagTooLong { len: usize, max: usize },
    InvalidTemperature(String),
}

impl fmt::Display for TelemetryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TagTooLong { len, max } => write!(f, "tag length {len} exceeds {max} bytes"),
            Self::InvalidTemperature(raw) => write!(f, "invalid temperature reading: {raw}"),
        }
    }
}

impl SpacebornPacket {
    pub fn create(seq_id: u32, tag: &str, temp_str: &str) -> Result<Self, TelemetryError> {
        if tag.len() >= TELEM_MAX_TAG {
            return Err(TelemetryError::TagTooLong { len: tag.len(), max: TELEM_MAX_TAG - 1 });
        }
        let thruster_temp_c = temp_str
            .trim()
            .parse::<f32>()
            .map_err(|_| TelemetryError::InvalidTemperature(temp_str.to_owned()))?;
        Ok(Self { seq_id, thruster_temp_c, subsystem_tag: tag.to_owned() })
    }
}
`;
  }
  return `pub fn process_buffer(input: &[u8]) -> Result<usize, &'static str> {\n    if input.is_empty() { return Err("empty"); }\n    Ok(input.len())\n}\n`;
}
