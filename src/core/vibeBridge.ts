export type AiPlatform =
  | "ChatGPT"
  | "Claude"
  | "Gemini"
  | "DeepSeek"
  | "Antigravity";

export interface VibeBridgeOutput {
  sourceAi: AiPlatform;
  targetAi: AiPlatform;
  detectedStyle: string;
  detectedStack: string;
  handoffPrompt: string;
  rawTokens: number;
  bridgedTokens: number;
}

/**
 * Cross-AI Vibe-Match Engine:
 * Solves context/tone loss when moving code or conversations between ChatGPT, Claude,
 * Gemini, DeepSeek, and Antigravity by normalizing intent, invariants, and formatting
 * into the target AI's native reasoning dialect with minimal tokens.
 */
export function translateAiVibe(params: {
  sourceAi: AiPlatform;
  targetAi: AiPlatform;
  inputContext: string;
  goal: string;
}): VibeBridgeOutput {
  const { sourceAi, targetAi, inputContext, goal } = params;
  const trimmed = inputContext.trim();

  const detectedStack = /\b(module|always_ff|posedge|logic|wire)\b/.test(trimmed)
    ? "Silicon RTL / Verilog"
    : /\b(fn\s+|impl\s+|Result<|unsafe\s*\{)/.test(trimmed)
    ? "Rust"
    : /\b(std::|namespace|class\s+|nullptr|template)\b/.test(trimmed)
    ? "C++"
    : /\b(#include|malloc|uint32_t|struct\s+)\b/.test(trimmed)
    ? "C"
    : "Full-Stack JS/TS";

  const detectedStyle =
    sourceAi === "ChatGPT"
      ? "Conversational bulleted steps + inline code snippets"
      : sourceAi === "Claude"
      ? "Long-form architectural reasoning + strict invariants"
      : sourceAi === "Antigravity"
      ? "Agentic file-diff & tool-verified execution"
      : "Concise technical synthesis";

  const compactCode = trimmed
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
    .slice(0, 60)
    .join("\n");

  let handoffPrompt = "";
  const effectiveGoal = goal.trim() || "Continue seamlessly with identical architecture and coding vibe.";

  if (targetAi === "Claude") {
    handoffPrompt = [
      `<vibe_handoff from="${sourceAi}" stack="${detectedStack}">`,
      `<intent>${effectiveGoal}</intent>`,
      `<constraints>Preserve exact public signatures, naming conventions, and error handling. Do not re-explain basics.</constraints>`,
      `<context>\n${compactCode}\n</context>`,
      `</vibe_handoff>`,
    ].join("\n");
  } else if (targetAi === "Antigravity") {
    handoffPrompt = [
      `[SPACE VIBE-BRIDGE | ${sourceAi} → Antigravity | ${detectedStack}]`,
      `Goal: ${effectiveGoal}`,
      `Execution Rules: Apply direct file edits, preserve existing symbols/style, and verify with build/tests.`,
      `Active Snippet:\n\`\`\`\n${compactCode}\n\`\`\``,
    ].join("\n");
  } else if (targetAi === "ChatGPT") {
    handoffPrompt = [
      `Context migrated from ${sourceAi} (${detectedStack}). Match this exact code style and variable naming.`,
      `Task: ${effectiveGoal}`,
      `Output only the updated code + concise delta notes:`,
      `\`\`\`\n${compactCode}\n\`\`\``,
    ].join("\n");
  } else {
    handoffPrompt = [
      `[${targetAi} Sync Capsule | Source: ${sourceAi} | Stack: ${detectedStack}]`,
      `Objective: ${effectiveGoal}`,
      `Preserve existing contracts & minimal token footprint:`,
      compactCode,
    ].join("\n");
  }

  return {
    sourceAi,
    targetAi,
    detectedStyle,
    detectedStack,
    handoffPrompt,
    rawTokens: Math.max(1, Math.ceil((inputContext.length + goal.length) / 4)),
    bridgedTokens: Math.max(1, Math.ceil(handoffPrompt.length / 4)),
  };
}
