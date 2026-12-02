import type { SystemsLanguage, TokenCompressionStats } from "./types";

/**
 * Rough character-based token estimate (~4 chars/token).
 * Clearly marked as approximate; exact token counts come from provider API responses.
 */
export function estimateApproxTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Safe, non-destructive context compactor:
 * - Preserves string literals, preprocessor directives, and // SAFETY: comments
 * - Strips only standalone full-line comments and redundant blank lines
 * - Never collapses internal spaces inside code lines (prevents corrupting strings)
 */
export function compactPromptContext(
  code: string,
  prompt: string,
  language: SystemsLanguage
): TokenCompressionStats {
  const rawCombined = `${prompt}\n\n${code}`;
  const rawEstTokens = estimateApproxTokens(rawCombined);

  const lines = code.split(/\r?\n/);
  const keptLines: string[] = [];
  let inBlockComment = false;
  let strippedLines = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      strippedLines += 1;
      continue;
    }

    if (inBlockComment) {
      if (trimmed.includes("*/")) {
        inBlockComment = false;
      }
      strippedLines += 1;
      continue;
    }

    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) {
        inBlockComment = true;
      }
      strippedLines += 1;
      continue;
    }

    const isSafetyOrDoc =
      /\/\/\s*SAFETY:/i.test(trimmed) ||
      trimmed.startsWith("//!") ||
      trimmed.startsWith("///");

    if (trimmed.startsWith("//") && !isSafetyOrDoc) {
      strippedLines += 1;
      continue;
    }

    keptLines.push(rawLine.trimEnd());
  }

  const headerNote =
    strippedLines > 0
      ? `[lang=${language} trimmed=${strippedLines}lines]`
      : `[lang=${language}]`;
  const compactedPayload = `${headerNote}\nQ:${prompt.trim()}\n${keptLines.join("\n")}`;
  const compactedEstTokens = Math.min(rawEstTokens, estimateApproxTokens(compactedPayload));
  const savedPercent =
    rawEstTokens > 0
      ? Math.max(0, Math.round(((rawEstTokens - compactedEstTokens) / rawEstTokens) * 100))
      : 0;

  return {
    rawEstTokens,
    compactedEstTokens,
    savedPercent,
    compactedPayload,
    isApproximate: true,
  };
}
