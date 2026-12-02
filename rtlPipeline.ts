import type { RtlStageResult, RtlStaticReviewReport } from "./types";

/**
 * Honest Pre-Synthesis RTL Static Review:
 * Checks structural SystemVerilog/Verilog hygiene (module declaration, reset signal,
 * non-blocking <= in always_ff, and latch-risk in always_comb).
 *
 * IMPORTANT: Does NOT simulate waveforms, synthesize netlists, run DRC/LVS, or
 * verify GDSII tapeout. Real signoff requires host/external EDA tools (Verilator,
 * Icarus Verilog, Yosys, OpenLane, KLayout).
 */
export function runRtlStaticReview(verilogCode: string): RtlStaticReviewReport {
  const modMatch = verilogCode.match(/\bmodule\s+([A-Za-z_]\w*)/);
  const endModMatch = /\bendmodule\b/.test(verilogCode);
  const moduleName = modMatch ? modMatch[1] : "unnamed_rtl_unit";

  const hasClock = /\bclk\b|\bclock\b/i.test(verilogCode);
  const hasReset = /\brst(_n)?\b|\breset(_n)?\b|areset/i.test(verilogCode);
  const hasAlwaysFf = /\balways_ff\b|\balways\s*@\s*\(\s*posedge/.test(verilogCode);

  const hasBlockingInSeq =
    hasAlwaysFf &&
    verilogCode
      .split(/\r?\n/)
      .some(
        (line) =>
          !line.trim().startsWith("//") &&
          /\b[A-Za-z_]\w*\s*(?<![!<>=])=(?!=)\s*[^;]+;/.test(line) &&
          !/\b(parameter|localparam|for|int)\b/.test(line)
      );

  const hasLatchRisk =
    /\balways_comb\b/.test(verilogCode) &&
    !/\belse\b/.test(verilogCode) &&
    /\bif\b/.test(verilogCode);

  const syntaxValid = Boolean(modMatch && endModMatch);

  const stages: RtlStageResult[] = [
    {
      stage: "1. Module Structure",
      tool: "Static SV/Verilog Check",
      status: syntaxValid ? "STATIC_PASS" : "STATIC_FAIL",
      detail: syntaxValid
        ? `Found module '${moduleName}' with matching endmodule.`
        : "Missing top-level 'module <name>' or 'endmodule'.",
    },
    {
      stage: "2. Sequential Hygiene",
      tool: "Static Lint",
      status: hasBlockingInSeq ? "STATIC_WARN" : "STATIC_PASS",
      detail: hasBlockingInSeq
        ? "Blocking '=' found in sequential block; replace with '<='."
        : "No blocking '=' assignment pattern detected in always_ff.",
    },
    {
      stage: "3. Reset & Latch Audit",
      tool: "Static Lint",
      status: hasLatchRisk ? "STATIC_WARN" : hasReset || !hasAlwaysFf ? "STATIC_PASS" : "STATIC_WARN",
      detail: hasLatchRisk
        ? "Incomplete if/else in always_comb may infer an unintended latch."
        : hasReset || !hasAlwaysFf
        ? hasClock
          ? "Clock and reset identifiers present in module."
          : "Combinational structure reviewed."
        : "Sequential block detected without explicit rst/reset signal.",
    },
    {
      stage: "4. Simulation & Synthesis",
      tool: "Verilator / Icarus / Yosys",
      status: "REQUIRES_EDA_TOOL",
      detail: "Use 'Verify' to invoke host verilator/iverilog when installed, or run EDA flow externally.",
    },
    {
      stage: "5. P&R / DRC / GDSII",
      tool: "OpenLane / KLayout",
      status: "REQUIRES_EDA_TOOL",
      detail: "Not run in browser. Requires external foundry PDK & OpenLane/KLayout signoff.",
    },
  ];

  const staticLintClean = stages
    .slice(0, 3)
    .every((s) => s.status === "STATIC_PASS");

  return {
    moduleName,
    stages,
    staticLintClean,
    verificationScope: "static-pattern-review-only",
  };
}
