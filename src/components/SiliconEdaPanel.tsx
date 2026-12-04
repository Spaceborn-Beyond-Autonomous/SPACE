import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Cpu,
  FileCode2,
  FolderArchive,
  Layers,
  Play,
  RefreshCw,
  Sliders,
  Waves,
  X,
} from "lucide-react";
import { apiClient } from "../lib/apiClient";
import { parseVcd, summarizeVcd } from "../core/vcdParser";
import type {
  EdaArtifactRecord,
  EdaSimulationResult,
  EdaSynthesisResult,
  PhysicalPlanResult,
  PhysicalReportSummary,
  PhysicalRunResult,
  VcdParseResult,
  VcdSignal,
  VcdTransition,
  WorkspaceFile,
} from "../core/types";

export interface SiliconEdaPanelProps {
  open: boolean;
  onClose: () => void;
  activeFile?: WorkspaceFile;
  projectId?: string | null;
  orgId?: string;
}

type SiliconTab = "sim-synth" | "physical-signoff";

const SAMPLE_RTL = `module space_telemetry_alu (
    input  logic        clk,
    input  logic        rst_n,
    input  logic        valid_in,
    input  logic [15:0] sample_a,
    input  logic [15:0] sample_b,
    output logic [15:0] sum_out,
    output logic        valid_out
);
    always_ff @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            sum_out   <= 16'h0000;
            valid_out <= 1'b0;
        end else if (valid_in) begin
            sum_out   <= sample_a + sample_b;
            valid_out <= 1'b1;
        end else begin
            valid_out <= 1'b0;
        end
    end
endmodule`;

const SAMPLE_TB = `\`timescale 1ns/1ps
module tb_space_telemetry_alu;
    logic clk = 0, rst_n = 0, valid_in = 0;
    logic [15:0] sample_a = 16'h000A, sample_b = 16'h0014, sum_out;
    logic valid_out;

    space_telemetry_alu dut (.*);
    always #5 clk = ~clk;

    initial begin
        $dumpfile("wave.vcd");
        $dumpvars(0, tb_space_telemetry_alu);
        #10 rst_n = 1; valid_in = 1;
        #20 sample_a = 16'h00FF; sample_b = 16'h0001;
        #20 valid_in = 0;
        #20 $finish;
    end
endmodule`;

const SAMPLE_VCD = `$timescale 1ns $end
$scope module tb_space_telemetry_alu $end
$var wire 1 ! clk $end
$var wire 1 " rst_n $end
$var wire 1 # valid_in $end
$var reg 16 $ sum_out [15:0] $end
$var wire 1 % valid_out $end
$upscope $end
$enddefinitions $end
#0
$dumpvars
0!
0"
0#
b0000000000000000 $
0%
$end
#5
1!
#10
0!
1"
1#
#15
1!
b0000000000011110 $
1%
#20
0!
#25
1!
#30
0!
#35
1!
b0000000100000000 $
#40
0!
0#
#45
1!
0%
#50
0!`;

const SAMPLE_STA_REPORT = `Startpoint: valid_in (input port clocked by clk)
Endpoint: sum_out_reg[15] (rising edge-triggered flip-flop clocked by clk)
wns -0.18
tns -1.42
Design area 4820.5 u^2 (Core area: 12450.0 um2)
DRC violations: 0
LVS clean: PASS (0 mismatches)`;

function formatBusValue(val: string, width: number): string {
  if (!val) return "?";
  if (width <= 1) return val;
  if (/^[01]+$/.test(val)) {
    const num = Number.parseInt(val, 2);
    if (Number.isFinite(num)) {
      const hexDigits = Math.max(1, Math.ceil(width / 4));
      return `0x${num.toString(16).toUpperCase().padStart(hexDigits, "0")}`;
    }
  }
  return val;
}

const VcdWaveformViewer: React.FC<{
  vcd: VcdParseResult;
}> = ({ vcd }) => {
  const [zoom, setZoom] = useState<number>(1);
  const [hoverTime, setHoverTime] = useState<number | null>(null);

  const stats = useMemo(() => summarizeVcd(vcd), [vcd]);
  const totalTime = Math.max(vcd.endTime, 10);
  const plotWidth = Math.max(520, Math.round(620 * zoom));
  const rowHeight = 32;
  const labelWidth = 170;

  const groupedBySignal = useMemo(() => {
    const map = new Map<string, VcdTransition[]>();
    for (const sig of vcd.signals) {
      if (!map.has(sig.idCode)) map.set(sig.idCode, []);
    }
    for (const tr of vcd.transitions) {
      if (!map.has(tr.signalId)) map.set(tr.signalId, []);
      map.get(tr.signalId)!.push(tr);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.time - b.time);
    }
    return map;
  }, [vcd]);

  const timeTicks = useMemo(() => {
    const count = 6;
    const step = totalTime / count;
    return Array.from({ length: count + 1 }, (_, i) => Math.round(i * step));
  }, [totalTime]);

  const renderSignalRow = (sig: VcdSignal, rowIdx: number) => {
    const transitions = groupedBySignal.get(sig.idCode) || [];
    const yTop = 6;
    const yMid = 16;
    const yBot = 26;

    const timeToX = (t: number) => Math.min(plotWidth, Math.max(0, (t / totalTime) * plotWidth));

    if (sig.width <= 1) {
      const segments: Array<{ x1: number; x2: number; val: string }> = [];
      for (let i = 0; i < transitions.length; i++) {
        const cur = transitions[i];
        const nextTime = i + 1 < transitions.length ? transitions[i + 1].time : totalTime;
        segments.push({
          x1: timeToX(cur.time),
          x2: timeToX(nextTime),
          val: cur.value,
        });
      }

      const points: string[] = [];
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const y = seg.val === "1" ? yTop : seg.val === "0" ? yBot : yMid;
        if (i === 0) {
          points.push(`${seg.x1},${y}`);
        } else {
          const prev = segments[i - 1];
          const prevY = prev.val === "1" ? yTop : prev.val === "0" ? yBot : yMid;
          if (prevY !== y) points.push(`${seg.x1},${prevY} ${seg.x1},${y}`);
        }
        points.push(`${seg.x2},${y}`);
      }

      return (
        <g key={`${sig.idCode}-${rowIdx}`} transform={`translate(0, ${rowIdx * rowHeight})`}>
          <line
            x1={0}
            y1={rowHeight}
            x2={plotWidth}
            y2={rowHeight}
            stroke="var(--border-hairline)"
            strokeWidth={1}
          />
          {segments.map((seg, i) =>
            seg.val === "x" || seg.val === "z" ? (
              <line
                key={i}
                x1={seg.x1}
                y1={yMid}
                x2={seg.x2}
                y2={yMid}
                stroke="var(--text-muted)"
                strokeWidth={1.5}
                strokeDasharray="3 3"
              />
            ) : null
          )}
          {points.length > 0 && (
            <polyline
              fill="none"
              stroke="var(--text-primary)"
              strokeWidth={1.6}
              points={points.join(" ")}
            />
          )}
        </g>
      );
    }

    // Multi-bit bus waveform
    const busSegs: Array<{ x1: number; x2: number; val: string }> = [];
    for (let i = 0; i < transitions.length; i++) {
      const cur = transitions[i];
      const nextTime = i + 1 < transitions.length ? transitions[i + 1].time : totalTime;
      busSegs.push({
        x1: timeToX(cur.time),
        x2: timeToX(nextTime),
        val: cur.value,
      });
    }

    return (
      <g key={`${sig.idCode}-${rowIdx}`} transform={`translate(0, ${rowIdx * rowHeight})`}>
        <line
          x1={0}
          y1={rowHeight}
          x2={plotWidth}
          y2={rowHeight}
          stroke="var(--border-hairline)"
          strokeWidth={1}
        />
        {busSegs.map((seg, i) => {
          const w = Math.max(2, seg.x2 - seg.x1);
          const bevel = Math.min(4, w / 3);
          const d = `M ${seg.x1} ${yMid} L ${seg.x1 + bevel} ${yTop} L ${seg.x2 - bevel} ${yTop} L ${seg.x2} ${yMid} L ${seg.x2 - bevel} ${yBot} L ${seg.x1 + bevel} ${yBot} Z`;
          const label = formatBusValue(seg.val, sig.width);
          return (
            <g key={i}>
              <path
                d={d}
                fill="var(--bg-elevated)"
                stroke="var(--text-primary)"
                strokeWidth={1.2}
              />
              {w >= 38 && (
                <text
                  x={seg.x1 + w / 2}
                  y={yMid + 3.5}
                  textAnchor="middle"
                  fill="var(--text-primary)"
                  fontSize="9.5"
                  fontFamily="var(--font-mono)"
                >
                  {label}
                </text>
              )}
            </g>
          );
        })}
      </g>
    );
  };

  if (vcd.signals.length === 0) {
    return (
      <div
        style={{
          padding: "14px",
          borderRadius: "8px",
          border: "1px solid var(--border-hairline)",
          backgroundColor: "var(--bg-surface)",
          fontSize: "12px",
          color: "var(--text-muted)",
        }}
      >
        No VCD signals parsed yet. Run simulation or load sample VCD to inspect digital waveforms.
      </div>
    );
  }

  return (
    <div
      style={{
        borderRadius: "10px",
        border: "1px solid var(--border-hairline)",
        backgroundColor: "var(--bg-surface)",
        overflow: "hidden",
      }}
    >
      {/* Toolbar */}
      <div
        style={{
          padding: "8px 12px",
          borderBottom: "1px solid var(--border-hairline)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontSize: "11px",
        }}
      >
        <div className="mono" style={{ display: "flex", gap: "12px", color: "var(--text-secondary)" }}>
          <span>Timescale: {vcd.timescale}</span>
          <span>End: {vcd.endTime}</span>
          <span>Signals: {stats.signalCount}</span>
          <span>Transitions: {stats.transitionCount}</span>
          {hoverTime !== null && (
            <span style={{ color: "var(--text-primary)", fontWeight: 600 }}>
              @ t={hoverTime}
            </span>
          )}
        </div>
        <div style={{ display: "flex", gap: "4px" }}>
          {[1, 2, 4].map((z) => (
            <button
              key={z}
              onClick={() => setZoom(z)}
              className="mono"
              style={{
                padding: "2px 8px",
                borderRadius: "999px",
                border: "1px solid var(--border-hairline)",
                backgroundColor: zoom === z ? "var(--bg-inverted)" : "transparent",
                color: zoom === z ? "var(--ink-inverted)" : "var(--text-muted)",
                fontSize: "10.5px",
                cursor: "pointer",
              }}
            >
              {z}x
            </button>
          ))}
        </div>
      </div>

      {/* Waveform Grid */}
      <div style={{ display: "flex", overflowX: "auto" }}>
        {/* Signal Names Column */}
        <div
          style={{
            width: `${labelWidth}px`,
            flexShrink: 0,
            borderRight: "1px solid var(--border-hairline)",
            backgroundColor: "var(--bg-canvas)",
          }}
        >
          <div
            className="mono"
            style={{
              height: "24px",
              padding: "0 10px",
              display: "flex",
              alignItems: "center",
              fontSize: "10px",
              color: "var(--text-muted)",
              borderBottom: "1px solid var(--border-hairline)",
            }}
          >
            SIGNAL
          </div>
          {vcd.signals.map((sig, idx) => (
            <div
              key={`${sig.idCode}-${idx}`}
              className="mono"
              title={`${sig.scope ? `${sig.scope}.` : ""}${sig.name} [${sig.width}]`}
              style={{
                height: `${rowHeight}px`,
                padding: "0 10px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: "11px",
                borderBottom: "1px solid var(--border-hairline)",
              }}
            >
              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {sig.name}
              </span>
              <span style={{ fontSize: "9.5px", color: "var(--text-muted)" }}>
                [{sig.width}]
              </span>
            </div>
          ))}
        </div>

        {/* SVG Canvas */}
        <div style={{ flex: 1, overflowX: "auto" }}>
          <svg
            width={plotWidth}
            height={24 + vcd.signals.length * rowHeight}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const x = Math.max(0, Math.min(plotWidth, e.clientX - rect.left));
              setHoverTime(Math.round((x / plotWidth) * totalTime));
            }}
            onMouseLeave={() => setHoverTime(null)}
            style={{ display: "block" }}
          >
            {/* Time Axis */}
            <rect x={0} y={0} width={plotWidth} height={24} fill="var(--bg-canvas)" />
            <line
              x1={0}
              y1={24}
              x2={plotWidth}
              y2={24}
              stroke="var(--border-hairline)"
              strokeWidth={1}
            />
            {timeTicks.map((tick, idx) => {
              const x = (tick / totalTime) * plotWidth;
              return (
                <g key={idx}>
                  <line
                    x1={x}
                    y1={18}
                    x2={x}
                    y2={24 + vcd.signals.length * rowHeight}
                    stroke="var(--border-hairline)"
                    strokeDasharray="2 3"
                    strokeWidth={1}
                  />
                  <text
                    x={Math.min(plotWidth - 22, Math.max(4, x + 2))}
                    y={15}
                    fill="var(--text-muted)"
                    fontSize="9.5"
                    fontFamily="var(--font-mono)"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            <g transform="translate(0, 24)">
              {vcd.signals.map((sig, idx) => renderSignalRow(sig, idx))}
            </g>

            {hoverTime !== null && (
              <line
                x1={(hoverTime / totalTime) * plotWidth}
                y1={0}
                x2={(hoverTime / totalTime) * plotWidth}
                y2={24 + vcd.signals.length * rowHeight}
                stroke="var(--border-active)"
                strokeWidth={1}
              />
            )}
          </svg>
        </div>
      </div>
    </div>
  );
};

export const SiliconEdaPanel: React.FC<SiliconEdaPanelProps> = ({
  open,
  onClose,
  activeFile,
  projectId,
  orgId,
}) => {
  const [tab, setTab] = useState<SiliconTab>("sim-synth");

  // Sim & Synth State
  const [rtlCode, setRtlCode] = useState<string>(
    activeFile?.language === "rtl" ? activeFile.content : SAMPLE_RTL
  );
  const [testbenchCode, setTestbenchCode] = useState<string>(SAMPLE_TB);
  const [vcdInput, setVcdInput] = useState<string>("");
  const [simResult, setSimResult] = useState<EdaSimulationResult | null>(null);
  const [synthResult, setSynthResult] = useState<EdaSynthesisResult | null>(null);
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);

  // Physical Design & Signoff State
  const [designName, setDesignName] = useState("space_telemetry_alu");
  const [pdk, setPdk] = useState("sky130A");
  const [clockPort, setClockPort] = useState("clk");
  const [clockPeriodNs, setClockPeriodNs] = useState(10);
  const [utilizationPct, setUtilizationPct] = useState(45);
  const [planResult, setPlanResult] = useState<PhysicalPlanResult | null>(null);
  const [physicalRunResult, setPhysicalRunResult] = useState<PhysicalRunResult | null>(null);
  const [reportText, setReportText] = useState(SAMPLE_STA_REPORT);
  const [parsedReport, setParsedReport] = useState<PhysicalReportSummary | null>(null);
  const [artifacts, setArtifacts] = useState<EdaArtifactRecord[]>([]);
  const [physBusy, setPhysBusy] = useState(false);
  const [physError, setPhysError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (activeFile?.language === "rtl") {
      setRtlCode(activeFile.content);
      const m = activeFile.content.match(/\bmodule\s+([A-Za-z_]\w*)/);
      if (m?.[1]) setDesignName(m[1]);
    }
  }, [activeFile]);

  useEffect(() => {
    if (open && tab === "physical-signoff") {
      void loadArtifacts();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab]);

  const parsedVcd = useMemo<VcdParseResult | null>(() => {
    if (vcdInput.trim()) {
      return parseVcd(vcdInput);
    }
    if (simResult?.vcd) {
      return simResult.vcd;
    }
    return null;
  }, [vcdInput, simResult]);

  const runSimulation = async () => {
    setSimBusy(true);
    setSimError(null);
    try {
      const res = await apiClient.post<EdaSimulationResult>(
        "/api/eda/simulate",
        {
          code: rtlCode,
          testbench: testbenchCode,
          moduleName: designName,
          projectId: projectId || undefined,
        },
        { orgId }
      );
      setSimResult(res);
    } catch (err) {
      setSimError(err instanceof Error ? err.message : "Simulation request failed");
    } finally {
      setSimBusy(false);
    }
  };

  const runSynthesis = async () => {
    setSimBusy(true);
    setSimError(null);
    try {
      const res = await apiClient.post<EdaSynthesisResult>(
        "/api/eda/synthesize",
        {
          code: rtlCode,
          topModule: designName,
          projectId: projectId || undefined,
        },
        { orgId }
      );
      setSynthResult(res);
    } catch (err) {
      setSimError(err instanceof Error ? err.message : "Synthesis request failed");
    } finally {
      setSimBusy(false);
    }
  };

  const generatePhysicalPlan = async () => {
    setPhysBusy(true);
    setPhysError(null);
    try {
      const res = await apiClient.post<PhysicalPlanResult>(
        "/api/eda/physical/plan",
        {
          designName,
          pdk,
          clockPort,
          clockPeriodNs,
          utilizationPct,
          coreUtilization: utilizationPct,
          code: rtlCode,
          projectId: projectId || undefined,
        },
        { orgId }
      );
      setPlanResult(res);
    } catch (err) {
      setPhysError(err instanceof Error ? err.message : "Failed to generate physical plan");
    } finally {
      setPhysBusy(false);
    }
  };

  const runPhysicalFlow = async () => {
    setPhysBusy(true);
    setPhysError(null);
    try {
      const res = await apiClient.post<PhysicalRunResult>(
        "/api/eda/physical/run",
        {
          designName,
          pdk,
          clockPort,
          clockPeriodNs,
          utilizationPct,
          coreUtilization: utilizationPct,
          code: rtlCode,
          config: planResult?.openlaneConfig,
          projectId: projectId || undefined,
        },
        { orgId }
      );
      setPhysicalRunResult(res);
      await loadArtifacts();
    } catch (err) {
      setPhysError(err instanceof Error ? err.message : "Physical run failed");
    } finally {
      setPhysBusy(false);
    }
  };

  const parsePhysicalReport = async () => {
    setPhysBusy(true);
    setPhysError(null);
    try {
      const res = await apiClient.post<
        { summary?: PhysicalReportSummary; artifacts?: EdaArtifactRecord[] } | PhysicalReportSummary
      >(
        "/api/eda/physical/parse-report",
        {
          report: reportText,
          reportText,
          designName,
          projectId: projectId || undefined,
        },
        { orgId }
      );
      const summary = "summary" in res && res.summary ? res.summary : (res as PhysicalReportSummary);
      setParsedReport(summary);
      if ("artifacts" in res && Array.isArray(res.artifacts) && res.artifacts.length > 0) {
        await loadArtifacts();
      }
    } catch (err) {
      setPhysError(err instanceof Error ? err.message : "Failed to parse STA/DRC report");
    } finally {
      setPhysBusy(false);
    }
  };

  const loadArtifacts = async () => {
    try {
      const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
      const res = await apiClient.get<{ artifacts?: EdaArtifactRecord[] } | EdaArtifactRecord[]>(
        `/api/eda/artifacts${q}`,
        { orgId }
      );
      setArtifacts(Array.isArray(res) ? res : res.artifacts || []);
    } catch {
      // ignore artifact list error if offline
    }
  };

  if (!open) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0,0,0,0.75)",
        backdropFilter: "blur(8px)",
        zIndex: 65,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "20px",
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Silicon EDA Workbench"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(1020px, 100%)",
          maxHeight: "92vh",
          display: "flex",
          flexDirection: "column",
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-active)",
          borderRadius: "14px",
          overflow: "hidden",
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: "16px 20px",
            borderBottom: "1px solid var(--border-hairline)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <Cpu size={18} />
            <div>
              <div style={{ fontSize: "15px", fontWeight: 600 }}>
                Silicon EDA · RTL-to-GDSII Orchestrator
              </div>
              <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                Icarus / Verilator simulation, VCD waveforms, Yosys synthesis &amp; OpenLane signoff.
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <div
              style={{
                display: "inline-flex",
                padding: "3px",
                borderRadius: "999px",
                backgroundColor: "var(--bg-canvas)",
                border: "1px solid var(--border-hairline)",
              }}
            >
              {(
                [
                  { id: "sim-synth", label: "RTL Sim & Synthesis" },
                  { id: "physical-signoff", label: "Physical Design & Signoff" },
                ] as { id: SiliconTab; label: string }[]
              ).map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => setTab(item.id)}
                    style={{
                      padding: "5px 14px",
                      borderRadius: "999px",
                      border: "none",
                      backgroundColor: active ? "var(--bg-inverted)" : "transparent",
                      color: active ? "var(--ink-inverted)" : "var(--text-secondary)",
                      fontSize: "12px",
                      fontWeight: active ? 600 : 500,
                      cursor: "pointer",
                    }}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <button
              onClick={onClose}
              aria-label="Close Silicon EDA Panel"
              style={{
                background: "transparent",
                border: "1px solid var(--border-hairline)",
                borderRadius: "8px",
                padding: "6px",
                cursor: "pointer",
                color: "var(--text-secondary)",
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div style={{ padding: "18px 20px", overflowY: "auto", flex: 1 }}>
          {/* ================= RTL SIM & SYNTHESIS TAB ================= */}
          {tab === "sim-synth" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
              {simError && (
                <div
                  className="mono"
                  style={{
                    padding: "9px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--border-active)",
                    backgroundColor: "var(--bg-elevated)",
                    fontSize: "11.5px",
                  }}
                >
                  {simError}
                </div>
              )}

              {/* Integrity Disclaimer when EDA tool absent */}
              {((simResult && !simResult.executed) || (synthResult && !synthResult.executed)) && (
                <div
                  style={{
                    padding: "11px 14px",
                    borderRadius: "10px",
                    border: "1px solid var(--border-active)",
                    backgroundColor: "var(--bg-elevated)",
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "10px",
                  }}
                >
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: "2px" }} />
                  <div style={{ fontSize: "12px", lineHeight: 1.45 }}>
                    <strong>REQUIRES_EDA_TOOL (executed: false):</strong> Host/worker EDA binaries
                    (`iverilog` / `vvp` / `verilator` / `yosys`) are not installed in this runtime.
                    Static review and generated synthesis scripts are shown honestly without fabricated simulation results.
                  </div>
                </div>
              )}

              {/* RTL & Testbench Inputs */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-muted)" }}>
                    <span>RTL MODULE ({designName})</span>
                    <button
                      onClick={() => setRtlCode(SAMPLE_RTL)}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "var(--text-secondary)",
                        fontSize: "11px",
                        cursor: "pointer",
                        textDecoration: "underline",
                      }}
                    >
                      Load Sample RTL
                    </button>
                  </div>
                  <textarea
                    value={rtlCode}
                    onChange={(e) => setRtlCode(e.target.value)}
                    rows={8}
                    className="mono"
                    style={{
                      padding: "9px",
                      borderRadius: "8px",
                      backgroundColor: "var(--bg-canvas)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "11px",
                      resize: "vertical",
                    }}
                  />
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-muted)" }}>
                    <span>TESTBENCH / STIMULUS</span>
                    <button
                      onClick={() => setTestbenchCode(SAMPLE_TB)}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "var(--text-secondary)",
                        fontSize: "11px",
                        cursor: "pointer",
                        textDecoration: "underline",
                      }}
                    >
                      Load Sample TB
                    </button>
                  </div>
                  <textarea
                    value={testbenchCode}
                    onChange={(e) => setTestbenchCode(e.target.value)}
                    rows={8}
                    className="mono"
                    style={{
                      padding: "9px",
                      borderRadius: "8px",
                      backgroundColor: "var(--bg-canvas)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "11px",
                      resize: "vertical",
                    }}
                  />
                </div>
              </div>

              {/* Action Buttons */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    onClick={() => void runSimulation()}
                    disabled={simBusy}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "7px 14px",
                      borderRadius: "999px",
                      border: "none",
                      backgroundColor: "var(--bg-inverted)",
                      color: "var(--ink-inverted)",
                      fontSize: "12px",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    <Play size={12} /> Run /api/eda/simulate
                  </button>

                  <button
                    onClick={() => void runSynthesis()}
                    disabled={simBusy}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "7px 14px",
                      borderRadius: "999px",
                      border: "1px solid var(--border-active)",
                      backgroundColor: "transparent",
                      fontSize: "12px",
                      fontWeight: 500,
                      cursor: "pointer",
                    }}
                  >
                    <FileCode2 size={12} /> Run /api/eda/synthesize
                  </button>
                </div>

                <button
                  onClick={() => setVcdInput(SAMPLE_VCD)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "6px 12px",
                    borderRadius: "999px",
                    border: "1px solid var(--border-hairline)",
                    backgroundColor: "transparent",
                    fontSize: "11.5px",
                    color: "var(--text-secondary)",
                    cursor: "pointer",
                  }}
                >
                  <Waves size={12} /> Preview Sample VCD Waveform
                </button>
              </div>

              {/* Waveform Viewer */}
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: "11px", color: "var(--text-muted)", letterSpacing: "0.08em" }}>
                    DIGITAL WAVEFORM VIEWER (parseVcd)
                  </span>
                  {vcdInput && (
                    <button
                      onClick={() => setVcdInput("")}
                      style={{
                        background: "transparent",
                        border: "none",
                        fontSize: "11px",
                        color: "var(--text-muted)",
                        cursor: "pointer",
                      }}
                    >
                      Clear Manual VCD
                    </button>
                  )}
                </div>

                {parsedVcd ? (
                  <VcdWaveformViewer vcd={parsedVcd} />
                ) : (
                  <textarea
                    value={vcdInput}
                    onChange={(e) => setVcdInput(e.target.value)}
                    rows={4}
                    placeholder="Paste IEEE-1364 VCD output here, or click 'Preview Sample VCD Waveform' / run simulation..."
                    className="mono"
                    style={{
                      padding: "9px",
                      borderRadius: "8px",
                      backgroundColor: "var(--bg-canvas)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "11px",
                    }}
                  />
                )}
              </div>

              {/* Sim & Synth Result Outputs */}
              {(simResult || synthResult) && (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                  {simResult && (
                    <div
                      style={{
                        padding: "12px",
                        borderRadius: "10px",
                        backgroundColor: "var(--bg-canvas)",
                        border: "1px solid var(--border-hairline)",
                        display: "flex",
                        flexDirection: "column",
                        gap: "6px",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: "12px", fontWeight: 600 }}>Simulation Result</span>
                        <span
                          className="mono"
                          style={{
                            fontSize: "10px",
                            padding: "2px 8px",
                            borderRadius: "999px",
                            backgroundColor: simResult.executed ? "var(--bg-inverted)" : "var(--bg-elevated)",
                            color: simResult.executed ? "var(--ink-inverted)" : "var(--text-primary)",
                            border: "1px solid var(--border-hairline)",
                          }}
                        >
                          {simResult.status}
                        </span>
                      </div>
                      <pre
                        className="mono"
                        style={{
                          margin: 0,
                          fontSize: "10.5px",
                          maxHeight: "140px",
                          overflow: "auto",
                          whiteSpace: "pre-wrap",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {JSON.stringify(
                          {
                            executed: simResult.executed,
                            tool: simResult.tool,
                            stdout: simResult.stdout,
                            stderr: simResult.stderr,
                            staticReview: simResult.staticReview,
                          },
                          null,
                          2
                        )}
                      </pre>
                    </div>
                  )}

                  {synthResult && (
                    <div
                      style={{
                        padding: "12px",
                        borderRadius: "10px",
                        backgroundColor: "var(--bg-canvas)",
                        border: "1px solid var(--border-hairline)",
                        display: "flex",
                        flexDirection: "column",
                        gap: "6px",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: "12px", fontWeight: 600 }}>Yosys Synthesis</span>
                        <span
                          className="mono"
                          style={{
                            fontSize: "10px",
                            padding: "2px 8px",
                            borderRadius: "999px",
                            backgroundColor: synthResult.executed ? "var(--bg-inverted)" : "var(--bg-elevated)",
                            color: synthResult.executed ? "var(--ink-inverted)" : "var(--text-primary)",
                            border: "1px solid var(--border-hairline)",
                          }}
                        >
                          {synthResult.status}
                        </span>
                      </div>
                      <pre
                        className="mono"
                        style={{
                          margin: 0,
                          fontSize: "10.5px",
                          maxHeight: "140px",
                          overflow: "auto",
                          whiteSpace: "pre-wrap",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {synthResult.generatedScript || synthResult.stdout || JSON.stringify(synthResult, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ================= PHYSICAL DESIGN & SIGNOFF TAB ================= */}
          {tab === "physical-signoff" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
              {physError && (
                <div
                  className="mono"
                  style={{
                    padding: "9px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--border-active)",
                    backgroundColor: "var(--bg-elevated)",
                    fontSize: "11.5px",
                  }}
                >
                  {physError}
                </div>
              )}

              {/* Prominent Physical Signoff Integrity Disclaimer */}
              {physicalRunResult && !physicalRunResult.executed && (
                <div
                  style={{
                    padding: "12px 14px",
                    borderRadius: "10px",
                    border: "1px solid var(--border-active)",
                    backgroundColor: "var(--bg-elevated)",
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "10px",
                  }}
                >
                  <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: "2px" }} />
                  <div style={{ fontSize: "12px", lineHeight: 1.5 }}>
                    <div style={{ fontWeight: 700 }}>
                      INTEGRITY NOTICE · {physicalRunResult.status} (executed: false)
                    </div>
                    <div style={{ color: "var(--text-secondary)", marginTop: "2px" }}>
                      {physicalRunResult.signoffDisclaimer ||
                        "OpenLane / OpenROAD / KLayout are not installed on this host. Configuration was generated without claiming GDSII tapeout, DRC, or LVS signoff."}
                    </div>
                  </div>
                </div>
              )}

              {/* OpenLane Plan Parameters */}
              <div
                style={{
                  padding: "14px",
                  borderRadius: "10px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "7px" }}>
                  <Sliders size={14} />
                  <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                    OpenLane Physical Plan &amp; SDC Generator
                  </span>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: "8px" }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px", color: "var(--text-muted)" }}>
                    Design Name
                    <input
                      type="text"
                      value={designName}
                      onChange={(e) => setDesignName(e.target.value)}
                      className="mono"
                      style={{
                        padding: "6px 8px",
                        borderRadius: "7px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "11.5px",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px", color: "var(--text-muted)" }}>
                    Target PDK
                    <select
                      value={pdk}
                      onChange={(e) => setPdk(e.target.value)}
                      className="mono"
                      style={{
                        padding: "6px 8px",
                        borderRadius: "7px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "11.5px",
                      }}
                    >
                      <option
                        value="sky130A"
                        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        sky130A
                      </option>
                      <option
                        value="gf180mcuD"
                        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        gf180mcuD
                      </option>
                      <option
                        value="asap7"
                        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        asap7
                      </option>
                    </select>
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px", color: "var(--text-muted)" }}>
                    Clock Port
                    <input
                      type="text"
                      value={clockPort}
                      onChange={(e) => setClockPort(e.target.value)}
                      className="mono"
                      style={{
                        padding: "6px 8px",
                        borderRadius: "7px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "11.5px",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px", color: "var(--text-muted)" }}>
                    Clock Period (ns)
                    <input
                      type="number"
                      min={0.5}
                      step={0.5}
                      value={clockPeriodNs}
                      onChange={(e) => setClockPeriodNs(Number(e.target.value))}
                      className="mono"
                      style={{
                        padding: "6px 8px",
                        borderRadius: "7px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "11.5px",
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px", color: "var(--text-muted)" }}>
                    Utilization (%)
                    <input
                      type="number"
                      min={5}
                      max={95}
                      value={utilizationPct}
                      onChange={(e) => setUtilizationPct(Number(e.target.value))}
                      className="mono"
                      style={{
                        padding: "6px 8px",
                        borderRadius: "7px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "11.5px",
                      }}
                    />
                  </label>
                </div>

                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    onClick={() => void generatePhysicalPlan()}
                    disabled={physBusy}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      padding: "6px 13px",
                      borderRadius: "999px",
                      border: "none",
                      backgroundColor: "var(--bg-inverted)",
                      color: "var(--ink-inverted)",
                      fontSize: "11.5px",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    <Layers size={12} /> Plan OpenLane Config + SDC
                  </button>
                  <button
                    onClick={() => void runPhysicalFlow()}
                    disabled={physBusy}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      padding: "6px 13px",
                      borderRadius: "999px",
                      border: "1px solid var(--border-active)",
                      backgroundColor: "transparent",
                      fontSize: "11.5px",
                      cursor: "pointer",
                    }}
                  >
                    <Play size={12} /> Invoke Physical Run
                  </button>
                </div>

                {planResult && (
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                    <pre
                      className="mono"
                      style={{
                        margin: 0,
                        padding: "9px",
                        borderRadius: "8px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "10.5px",
                        maxHeight: "150px",
                        overflow: "auto",
                      }}
                    >
                      {JSON.stringify(planResult.openlaneConfig, null, 2)}
                    </pre>
                    <pre
                      className="mono"
                      style={{
                        margin: 0,
                        padding: "9px",
                        borderRadius: "8px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "10.5px",
                        maxHeight: "150px",
                        overflow: "auto",
                      }}
                    >
                      {planResult.sdcConstraints}
                    </pre>
                  </div>
                )}
              </div>

              {/* STA / DRC / LVS Report Parser & EDA Artifacts */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
                <div
                  style={{
                    padding: "12px",
                    borderRadius: "10px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "12px", fontWeight: 600 }}>
                      STA / DRC / LVS Report Parser
                    </span>
                    <button
                      onClick={() => void parsePhysicalReport()}
                      disabled={physBusy}
                      style={{
                        padding: "4px 10px",
                        borderRadius: "999px",
                        border: "1px solid var(--border-active)",
                        backgroundColor: "var(--bg-inverted)",
                        color: "var(--ink-inverted)",
                        fontSize: "11px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      Parse Report
                    </button>
                  </div>
                  <textarea
                    value={reportText}
                    onChange={(e) => setReportText(e.target.value)}
                    rows={5}
                    className="mono"
                    style={{
                      padding: "8px",
                      borderRadius: "7px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "10.5px",
                    }}
                  />
                  {parsedReport && (
                    <div
                      className="mono"
                      style={{
                        display: "grid",
                        gridTemplateColumns: "1fr 1fr",
                        gap: "6px",
                        fontSize: "11px",
                        padding: "8px",
                        borderRadius: "7px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                      }}
                    >
                      <span>WNS: {parsedReport.wnsNs ?? "n/a"} ns</span>
                      <span>TNS: {parsedReport.tnsNs ?? "n/a"} ns</span>
                      <span>Area: {parsedReport.coreAreaUm2 ?? "n/a"} um²</span>
                      <span>DRC: {parsedReport.drcViolations ?? "n/a"}</span>
                      <span>
                        LVS:{" "}
                        {parsedReport.lvsClean === null
                          ? "n/a"
                          : parsedReport.lvsClean
                          ? "CLEAN"
                          : "FAIL"}
                      </span>
                    </div>
                  )}
                </div>

                <div
                  style={{
                    padding: "12px",
                    borderRadius: "10px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      <FolderArchive size={14} />
                      <span style={{ fontSize: "12px", fontWeight: 600 }}>
                        EDA Artifacts ({artifacts.length})
                      </span>
                    </div>
                    <button
                      onClick={() => void loadArtifacts()}
                      style={{
                        background: "transparent",
                        border: "1px solid var(--border-hairline)",
                        borderRadius: "6px",
                        padding: "3px 8px",
                        fontSize: "11px",
                        cursor: "pointer",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                      }}
                    >
                      <RefreshCw size={11} /> Refresh
                    </button>
                  </div>

                  {artifacts.length === 0 ? (
                    <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                      No `eda_artifacts` (GDSII / OASIS / VCD / netlist) recorded yet.
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px", maxHeight: "200px", overflowY: "auto" }}>
                      {artifacts.map((art) => (
                        <div
                          key={art.id}
                          style={{
                            padding: "7px 9px",
                            borderRadius: "7px",
                            backgroundColor: "var(--bg-surface)",
                            border: "1px solid var(--border-hairline)",
                            fontSize: "11px",
                          }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between" }}>
                            <strong className="mono">{art.filename}</strong>
                            <span
                              className="mono"
                              style={{
                                fontSize: "9.5px",
                                padding: "1px 6px",
                                borderRadius: "999px",
                                border: "1px solid var(--border-hairline)",
                              }}
                            >
                              {art.artifact_type.toUpperCase()}
                            </span>
                          </div>
                          <div className="mono" style={{ fontSize: "10px", color: "var(--text-muted)", marginTop: "2px" }}>
                            {art.storage_path}
                            {art.sha256 ? ` · ${art.sha256.slice(0, 12)}` : ""}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
