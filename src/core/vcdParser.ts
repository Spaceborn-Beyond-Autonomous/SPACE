import type { VcdParseResult, VcdSignal, VcdTransition } from "./types";

export interface VcdSummaryStats {
  signalCount: number;
  uniqueIdCount: number;
  transitionCount: number;
  maxWidth: number;
  scopes: string[];
  toggleCounts: Record<string, number>;
  timeSpan: number;
}

export interface VcdExtendedResult extends VcdParseResult {
  date?: string;
  version?: string;
  stats: VcdSummaryStats;
}

const VCD_BODY_DIRECTIVES = new Set([
  "$dumpvars",
  "$dumpon",
  "$dumpoff",
  "$dumpall",
  "$end",
]);

function normalizeTimescale(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, " ");
  if (!cleaned) return "1ns";
  // "1 ns" -> "1ns"
  const compact = cleaned.replace(/^(\d+)\s+([a-zA-Z]+)$/, "$1$2");
  return compact || "1ns";
}

function tokenizeWhitespace(text: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const len = text.length;
  while (i < len) {
    while (i < len && /\s/.test(text[i])) i++;
    if (i >= len) break;
    const start = i;
    while (i < len && !/\s/.test(text[i])) i++;
    tokens.push(text.slice(start, i));
  }
  return tokens;
}

export function summarizeVcd(parsed: VcdParseResult): VcdSummaryStats {
  const scopesSet = new Set<string>();
  const uniqueIds = new Set<string>();
  const toggleCounts: Record<string, number> = {};
  let maxWidth = 1;

  for (const sig of parsed.signals) {
    if (sig.scope) scopesSet.add(sig.scope);
    uniqueIds.add(sig.idCode);
    if (sig.width > maxWidth) maxWidth = sig.width;
    if (!(sig.idCode in toggleCounts)) {
      toggleCounts[sig.idCode] = 0;
    }
  }

  let minTime = parsed.transitions.length > 0 ? parsed.transitions[0].time : 0;
  let maxTime = parsed.endTime;

  for (const tr of parsed.transitions) {
    toggleCounts[tr.signalId] = (toggleCounts[tr.signalId] ?? 0) + 1;
    if (tr.time < minTime) minTime = tr.time;
    if (tr.time > maxTime) maxTime = tr.time;
  }

  return {
    signalCount: parsed.signals.length,
    uniqueIdCount: uniqueIds.size,
    transitionCount: parsed.transitions.length,
    maxWidth,
    scopes: Array.from(scopesSet),
    toggleCounts,
    timeSpan: Math.max(0, maxTime - minTime),
  };
}

/**
 * Pure TypeScript, zero-DOM deterministic IEEE-1364 VCD (Value Change Dump) parser.
 */
export function parseVcd(vcdText: string): VcdExtendedResult {
  if (!vcdText || typeof vcdText !== "string") {
    const empty: VcdParseResult = {
      timescale: "1ns",
      endTime: 0,
      signals: [],
      transitions: [],
    };
    return {
      ...empty,
      stats: summarizeVcd(empty),
    };
  }

  const tokens = tokenizeWhitespace(vcdText);
  const scopeStack: string[] = [];
  const signals: VcdSignal[] = [];
  const knownIds = new Set<string>();
  const transitions: VcdTransition[] = [];

  let timescale = "1ns";
  let date: string | undefined;
  let version: string | undefined;
  let endTime = 0;
  let currentTime = 0;
  let inHeader = true;

  const readUntilEnd = (startIdx: number): { values: string[]; nextIdx: number } => {
    const values: string[] = [];
    let j = startIdx;
    while (j < tokens.length && tokens[j] !== "$end") {
      values.push(tokens[j]);
      j++;
    }
    return { values, nextIdx: j < tokens.length ? j + 1 : j };
  };

  let idx = 0;
  while (idx < tokens.length && inHeader) {
    const tok = tokens[idx];

    if (tok === "$enddefinitions") {
      const res = readUntilEnd(idx + 1);
      idx = res.nextIdx;
      inHeader = false;
      break;
    }

    if (tok === "$timescale") {
      const res = readUntilEnd(idx + 1);
      timescale = normalizeTimescale(res.values.join(" "));
      idx = res.nextIdx;
      continue;
    }

    if (tok === "$date") {
      const res = readUntilEnd(idx + 1);
      date = res.values.join(" ").trim() || undefined;
      idx = res.nextIdx;
      continue;
    }

    if (tok === "$version") {
      const res = readUntilEnd(idx + 1);
      version = res.values.join(" ").trim() || undefined;
      idx = res.nextIdx;
      continue;
    }

    if (tok === "$comment") {
      const res = readUntilEnd(idx + 1);
      idx = res.nextIdx;
      continue;
    }

    if (tok === "$scope") {
      const res = readUntilEnd(idx + 1);
      // $scope <type> <name> $end
      const scopeName = res.values[1] || res.values[0] || "scope";
      scopeStack.push(scopeName);
      idx = res.nextIdx;
      continue;
    }

    if (tok === "$upscope") {
      const res = readUntilEnd(idx + 1);
      scopeStack.pop();
      idx = res.nextIdx;
      continue;
    }

    if (tok === "$var") {
      const res = readUntilEnd(idx + 1);
      // $var <type> <size> <idCode> <reference> [bit_select] $end
      const [varType = "wire", sizeStr = "1", idCode = "", refName = "sig"] = res.values;
      if (idCode) {
        const parsedWidth = Number.parseInt(sizeStr, 10);
        const width = Number.isFinite(parsedWidth) && parsedWidth > 0 ? parsedWidth : 1;
        signals.push({
          idCode,
          name: refName,
          scope: scopeStack.join("."),
          width,
          type: varType,
        });
        knownIds.add(idCode);
      }
      idx = res.nextIdx;
      continue;
    }

    // Check if body started without $enddefinitions (malformed header tolerance)
    if (/^#\d+(?:\.\d+)?$/.test(tok)) {
      inHeader = false;
      break;
    }

    idx++;
  }

  // Parse body value changes
  while (idx < tokens.length) {
    const tok = tokens[idx];

    if (tok === "$comment") {
      const res = readUntilEnd(idx + 1);
      idx = res.nextIdx;
      continue;
    }

    if (VCD_BODY_DIRECTIVES.has(tok)) {
      idx++;
      continue;
    }

    if (/^#\d+(?:\.\d+)?$/.test(tok)) {
      const t = Number(tok.slice(1));
      if (Number.isFinite(t) && t >= 0) {
        currentTime = t;
        if (t > endTime) endTime = t;
      }
      idx++;
      continue;
    }

    // Vector binary / real / string: b1010 <id>, r3.14 <id>, sFOO <id>
    const first = tok[0];
    if ((first === "b" || first === "B" || first === "r" || first === "R" || first === "s" || first === "S") && tok.length > 1) {
      const nextTok = tokens[idx + 1];
      if (nextTok !== undefined) {
        const rawVal = tok.slice(1);
        const value =
          first === "b" || first === "B"
            ? rawVal.toLowerCase()
            : rawVal;
        if (knownIds.size === 0 || knownIds.has(nextTok)) {
          transitions.push({
            time: currentTime,
            signalId: nextTok,
            value,
          });
        }
        idx += 2;
        continue;
      }
    }

    // Scalar value change: [01xXzZ]<idCode>
    if (
      (first === "0" ||
        first === "1" ||
        first === "x" ||
        first === "X" ||
        first === "z" ||
        first === "Z") &&
      tok.length >= 2
    ) {
      const signalId = tok.slice(1);
      if (knownIds.size === 0 || knownIds.has(signalId)) {
        transitions.push({
          time: currentTime,
          signalId,
          value: first.toLowerCase(),
        });
      }
      idx++;
      continue;
    }

    idx++;
  }

  const base: VcdParseResult = {
    timescale,
    endTime,
    signals,
    transitions,
  };

  return {
    ...base,
    date,
    version,
    stats: summarizeVcd(base),
  };
}
