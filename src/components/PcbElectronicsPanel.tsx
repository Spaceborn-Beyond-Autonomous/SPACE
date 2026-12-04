import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircuitBoard,
  Download,
  FileSpreadsheet,
  Play,
  ShieldCheck,
  X,
  Zap,
} from "lucide-react";
import { apiClient } from "../lib/apiClient";
import { generateBomCsv, parseKicadSchematic } from "../core/kicadParser";
import type {
  PcbBomEntry,
  PcbDrcReport,
  PcbErcReport,
  SpiceSimResult,
  WorkspaceFile,
} from "../core/types";

export interface PcbElectronicsPanelProps {
  open: boolean;
  onClose: () => void;
  activeFile?: WorkspaceFile;
  projectId?: string | null;
  orgId?: string;
}

type PcbTab = "erc-bom" | "drc-gerber" | "spice";

const SAMPLE_KICAD_SCH = `(kicad_sch (version 20231120) (generator "space-studio")
  (symbol (lib_id "Device:R") (at 100 100 0)
    (property "Reference" "R1" (at 100 95 0))
    (property "Value" "10k" (at 100 105 0))
    (property "Footprint" "Resistor_SMD:R_0603_1608Metric" (at 100 110 0))
  )
  (symbol (lib_id "Device:R") (at 120 100 0)
    (property "Reference" "R2" (at 120 95 0))
    (property "Value" "10k" (at 120 105 0))
    (property "Footprint" "Resistor_SMD:R_0603_1608Metric" (at 120 110 0))
  )
  (symbol (lib_id "Device:C") (at 140 100 0)
    (property "Reference" "C1" (at 140 95 0))
    (property "Value" "100nF" (at 140 105 0))
    (property "Footprint" "Capacitor_SMD:C_0603_1608Metric" (at 140 110 0))
  )
  (symbol (lib_id "MCU_ST_STM32F4:STM32F405RGTx") (at 170 110 0)
    (property "Reference" "U1" (at 170 90 0))
    (property "Value" "STM32F405RGT6" (at 170 130 0))
    (property "Footprint" "Package_QFP:LQFP-64_10x10mm_P0.5mm" (at 170 135 0))
  )
  (symbol (lib_id "power:+3V3") (at 100 70 0)
    (property "Reference" "#PWR01" (at 100 65 0))
    (property "Value" "+3V3" (at 100 75 0))
  )
  (symbol (lib_id "power:GND") (at 100 130 0)
    (property "Reference" "#PWR02" (at 100 135 0))
    (property "Value" "GND" (at 100 140 0))
  )
  (symbol (lib_id "power:PWR_FLAG") (at 110 70 0)
    (property "Reference" "#FLG01" (at 110 65 0))
    (property "Value" "PWR_FLAG" (at 110 75 0))
  )
  (wire (pts (xy 100 80) (xy 100 100)))
  (label "SPI_SCK" (at 150 100 0))
  (label "SPI_SCK" (at 165 100 0))
)`;

const SAMPLE_GERBER_MANIFEST = JSON.stringify(
  {
    boardName: "space_avionics_carrier",
    layers: [
      { filename: "space_avionics-F_Cu.gbr", type: "copper_top" },
      { filename: "space_avionics-B_Cu.gbr", type: "copper_bottom" },
      { filename: "space_avionics-F_Mask.gbr", type: "soldermask_top" },
      { filename: "space_avionics-Edge_Cuts.gbr", type: "outline" },
      { filename: "space_avionics-PTH.drl", type: "drill" },
    ],
    minTraceMm: 0.15,
    minClearanceMm: 0.15,
    minViaDrillMm: 0.3,
  },
  null,
  2
);

const SAMPLE_SPICE = `* SPACE Telemetry Front-End RC Filter
V1 in 0 AC 1 DC 3.3
R1 in out 10k
C1 out 0 100n
.op
.ac dec 10 10 100k
.tran 10u 5m
.end`;

export const PcbElectronicsPanel: React.FC<PcbElectronicsPanelProps> = ({
  open,
  onClose,
  activeFile,
  projectId,
  orgId,
}) => {
  const [tab, setTab] = useState<PcbTab>("erc-bom");

  const [schematicText, setSchematicText] = useState(SAMPLE_KICAD_SCH);
  const [ercReport, setErcReport] = useState<PcbErcReport | null>(null);
  const [bomEntries, setBomEntries] = useState<PcbBomEntry[]>([]);

  const [gerberManifest, setGerberManifest] = useState(SAMPLE_GERBER_MANIFEST);
  const [drcReport, setDrcReport] = useState<PcbDrcReport | null>(null);

  const [spiceNetlist, setSpiceNetlist] = useState(SAMPLE_SPICE);
  const [spiceResult, setSpiceResult] = useState<SpiceSimResult | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!activeFile) return;
    const lower = activeFile.name.toLowerCase();
    if (lower.endsWith(".kicad_sch") || lower.endsWith(".net") || lower.endsWith(".sch")) {
      setSchematicText(activeFile.content);
    } else if (lower.endsWith(".cir") || lower.endsWith(".sp") || lower.endsWith(".spice")) {
      setSpiceNetlist(activeFile.content);
    }
  }, [activeFile]);

  const localParsed = useMemo(() => parseKicadSchematic(schematicText), [schematicText]);
  const activeBom = bomEntries.length > 0 ? bomEntries : localParsed.bom;

  const runErc = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.post<PcbErcReport>(
        "/api/pcb/erc",
        {
          schematic: schematicText,
          schematicText,
          filename: activeFile?.name || "board.kicad_sch",
          projectId: projectId || undefined,
        },
        { orgId }
      );
      setErcReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "ERC check failed");
    } finally {
      setBusy(false);
    }
  };

  const fetchBom = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.post<
        { bom?: PcbBomEntry[]; entries?: PcbBomEntry[]; csv?: string } | PcbBomEntry[]
      >(
        "/api/pcb/bom",
        {
          schematic: schematicText,
          schematicText,
          filename: activeFile?.name || "board.kicad_sch",
          projectId: projectId || undefined,
        },
        { orgId }
      );
      const list = Array.isArray(res) ? res : res.bom ?? res.entries ?? localParsed.bom;
      setBomEntries(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "BOM extraction failed");
    } finally {
      setBusy(false);
    }
  };

  const downloadBomCsv = () => {
    const csv = generateBomCsv(activeBom);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "space_bom.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const runDrc = async () => {
    setBusy(true);
    setError(null);
    try {
      let manifestObj: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(gerberManifest);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          manifestObj = parsed as Record<string, unknown>;
        }
      } catch {
        // send raw text if not JSON
      }
      const gerberFiles = manifestObj
        ? Array.isArray(manifestObj.files)
          ? manifestObj.files.map(String)
          : Array.isArray(manifestObj.layers)
          ? manifestObj.layers
              .map((layer) =>
                typeof layer === "string"
                  ? layer
                  : layer && typeof layer === "object" && "filename" in layer
                  ? String((layer as { filename?: unknown }).filename || "")
                  : ""
              )
              .filter(Boolean)
          : undefined
        : undefined;
      const res = await apiClient.post<PcbDrcReport>(
        "/api/pcb/drc",
        {
          pcb: manifestObj ? undefined : gerberManifest,
          pcbText: manifestObj ? undefined : gerberManifest,
          manifest: manifestObj ?? gerberManifest,
          gerberFiles,
          projectId: projectId || undefined,
        },
        { orgId }
      );
      setDrcReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "PCB DRC check failed");
    } finally {
      setBusy(false);
    }
  };

  const runSpice = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.post<SpiceSimResult>(
        "/api/pcb/spice",
        {
          netlist: spiceNetlist,
          projectId: projectId || undefined,
        },
        { orgId }
      );
      setSpiceResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "SPICE check failed");
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  const displayedIssues = ercReport ? ercReport.issues : localParsed.issues;
  const displayedStatus = ercReport ? ercReport.status : localParsed.status;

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
        aria-label="PCB and Electronics Workbench"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(980px, 100%)",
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
            <CircuitBoard size={18} />
            <div>
              <div style={{ fontSize: "15px", fontWeight: 600 }}>
                PCB &amp; Electronics Workbench
              </div>
              <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                KiCad schematic ERC, BOM CSV export, Gerber/PCB DRC &amp; ngspice validation.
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
                  { id: "erc-bom", label: "ERC & BOM" },
                  { id: "drc-gerber", label: "DRC & Gerber" },
                  { id: "spice", label: "SPICE Check" },
                ] as { id: PcbTab; label: string }[]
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
              aria-label="Close PCB Panel"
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
          {error && (
            <div
              className="mono"
              style={{
                marginBottom: "12px",
                padding: "9px 12px",
                borderRadius: "8px",
                border: "1px solid var(--border-active)",
                backgroundColor: "var(--bg-elevated)",
                fontSize: "11.5px",
              }}
            >
              {error}
            </div>
          )}

          {/* ================= ERC & BOM TAB ================= */}
          {tab === "erc-bom" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                      KICAD SCHEMATIC / NETLIST (.kicad_sch / .net)
                    </span>
                    <button
                      onClick={() => setSchematicText(SAMPLE_KICAD_SCH)}
                      style={{
                        background: "transparent",
                        border: "none",
                        fontSize: "11px",
                        color: "var(--text-secondary)",
                        textDecoration: "underline",
                        cursor: "pointer",
                      }}
                    >
                      Reset Sample
                    </button>
                  </div>
                  <textarea
                    value={schematicText}
                    onChange={(e) => setSchematicText(e.target.value)}
                    rows={10}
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
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <button
                      onClick={() => void runErc()}
                      disabled={busy}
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
                      <ShieldCheck size={12} /> Run /api/pcb/erc
                    </button>

                    <button
                      onClick={() => void fetchBom()}
                      disabled={busy}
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
                      <FileSpreadsheet size={12} /> Extract /api/pcb/bom
                    </button>
                  </div>
                </div>

                {/* ERC Findings */}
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
                      ERC Summary ({localParsed.components.length} parts · {localParsed.nets.length} nets)
                    </span>
                    <span
                      className="mono"
                      style={{
                        fontSize: "10px",
                        padding: "2px 8px",
                        borderRadius: "999px",
                        backgroundColor:
                          displayedStatus === "PASS" ? "var(--bg-inverted)" : "var(--bg-elevated)",
                        color:
                          displayedStatus === "PASS" ? "var(--ink-inverted)" : "var(--text-primary)",
                        border: "1px solid var(--border-hairline)",
                      }}
                    >
                      {displayedStatus}
                      {ercReport ? (ercReport.executed ? " (kicad-cli)" : " (static)") : " (live preview)"}
                    </span>
                  </div>

                  {displayedIssues.length === 0 ? (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        fontSize: "12px",
                        color: "var(--text-secondary)",
                        padding: "8px 0",
                      }}
                    >
                      <CheckCircle2 size={14} /> No ERC errors or warnings detected.
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px", maxHeight: "205px", overflowY: "auto" }}>
                      {displayedIssues.map((iss, idx) => (
                        <div
                          key={`${iss.code}-${idx}`}
                          style={{
                            padding: "7px 9px",
                            borderRadius: "7px",
                            backgroundColor: "var(--bg-surface)",
                            border: "1px solid var(--border-hairline)",
                            fontSize: "11.5px",
                          }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between" }}>
                            <span className="mono" style={{ fontWeight: 600, fontSize: "10.5px" }}>
                              {iss.severity.toUpperCase()} · {iss.code}
                            </span>
                            {iss.reference && (
                              <span className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                                {iss.reference}
                              </span>
                            )}
                          </div>
                          <div style={{ color: "var(--text-secondary)", marginTop: "2px" }}>
                            {iss.message}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* BOM Table */}
              <div
                style={{
                  padding: "12px",
                  borderRadius: "10px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                    Bill of Materials ({activeBom.length} line items)
                  </span>
                  <button
                    onClick={downloadBomCsv}
                    disabled={activeBom.length === 0}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      padding: "5px 12px",
                      borderRadius: "999px",
                      border: "1px solid var(--border-active)",
                      backgroundColor: "var(--bg-inverted)",
                      color: "var(--ink-inverted)",
                      fontSize: "11px",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    <Download size={12} /> Download BOM CSV
                  </button>
                </div>

                <div style={{ overflowX: "auto" }}>
                  <table
                    className="mono"
                    style={{
                      width: "100%",
                      borderCollapse: "collapse",
                      fontSize: "11.5px",
                    }}
                  >
                    <thead>
                      <tr style={{ borderBottom: "1px solid var(--border-hairline)", textAlign: "left", color: "var(--text-muted)" }}>
                        <th style={{ padding: "6px 8px" }}>References</th>
                        <th style={{ padding: "6px 8px" }}>Value</th>
                        <th style={{ padding: "6px 8px" }}>Footprint</th>
                        <th style={{ padding: "6px 8px", textAlign: "right" }}>Qty</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeBom.map((row, idx) => (
                        <tr key={idx} style={{ borderBottom: "1px solid var(--border-hairline)" }}>
                          <td style={{ padding: "6px 8px", fontWeight: 600 }}>{row.reference}</td>
                          <td style={{ padding: "6px 8px" }}>{row.value}</td>
                          <td style={{ padding: "6px 8px", color: "var(--text-secondary)" }}>
                            {row.footprint || "—"}
                          </td>
                          <td style={{ padding: "6px 8px", textAlign: "right" }}>{row.quantity}</td>
                        </tr>
                      ))}
                      {activeBom.length === 0 && (
                        <tr>
                          <td colSpan={4} style={{ padding: "10px 8px", color: "var(--text-muted)" }}>
                            No physical BOM entries extracted.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ================= DRC & GERBER TAB ================= */}
          {tab === "drc-gerber" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              {drcReport && !drcReport.executed && (
                <div
                  style={{
                    padding: "11px 14px",
                    borderRadius: "10px",
                    border: "1px solid var(--border-active)",
                    backgroundColor: "var(--bg-elevated)",
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "10px",
                    fontSize: "12px",
                  }}
                >
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: "2px" }} />
                  <div>
                    <strong>{drcReport.status} (executed: false):</strong> `kicad-cli` is not
                    installed on this host. Gerber manifest structure was validated statically without
                    physical copper DRC signoff.
                  </div>
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                  PCB / GERBER MANIFEST JSON
                </span>
                <button
                  onClick={() => void runDrc()}
                  disabled={busy}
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
                  <Play size={12} /> Run /api/pcb/drc
                </button>
              </div>

              <textarea
                value={gerberManifest}
                onChange={(e) => setGerberManifest(e.target.value)}
                rows={9}
                className="mono"
                style={{
                  padding: "9px",
                  borderRadius: "8px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  fontSize: "11px",
                }}
              />

              {drcReport && (
                <pre
                  className="mono"
                  style={{
                    margin: 0,
                    padding: "10px",
                    borderRadius: "8px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    fontSize: "11px",
                    maxHeight: "180px",
                    overflow: "auto",
                  }}
                >
                  {JSON.stringify(drcReport, null, 2)}
                </pre>
              )}
            </div>
          )}

          {/* ================= SPICE TAB ================= */}
          {tab === "spice" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <Zap size={14} />
                  <span style={{ fontSize: "12px", fontWeight: 600 }}>
                    SPICE Netlist &amp; Analysis Check
                  </span>
                </div>
                <button
                  onClick={() => void runSpice()}
                  disabled={busy}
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
                  <Play size={12} /> Run /api/pcb/spice
                </button>
              </div>

              <textarea
                value={spiceNetlist}
                onChange={(e) => setSpiceNetlist(e.target.value)}
                rows={8}
                className="mono"
                style={{
                  padding: "9px",
                  borderRadius: "8px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  fontSize: "11px",
                }}
              />

              {spiceResult && (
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
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                    <span className="mono" style={{ fontSize: "11.5px", fontWeight: 600 }}>
                      Status: {spiceResult.status} (
                      {spiceResult.tool
                        ? spiceResult.executed
                          ? spiceResult.tool
                          : `${spiceResult.tool} · static-check`
                        : spiceResult.executed
                        ? "ngspice"
                        : "static-check"}
                      )
                    </span>
                    <span className="mono" style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                      Nodes: {spiceResult.nodes.join(", ") || "none"} · Analyses:{" "}
                      {spiceResult.analyses.join(", ") || "none"}
                    </span>
                  </div>
                  {spiceResult.issues && spiceResult.issues.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px", maxHeight: "160px", overflowY: "auto" }}>
                      {spiceResult.issues.map((iss, idx) => (
                        <div
                          key={`${iss.code}-${idx}`}
                          style={{
                            padding: "7px 9px",
                            borderRadius: "7px",
                            backgroundColor: "var(--bg-surface)",
                            border: "1px solid var(--border-hairline)",
                            fontSize: "11.5px",
                          }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between" }}>
                            <span className="mono" style={{ fontWeight: 600, fontSize: "10.5px" }}>
                              {iss.severity.toUpperCase()} · {iss.code}
                            </span>
                            {iss.reference && (
                              <span className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                                {iss.reference}
                              </span>
                            )}
                          </div>
                          <div style={{ color: "var(--text-secondary)", marginTop: "2px" }}>
                            {iss.message}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {(spiceResult.stdout || spiceResult.stderr) && (
                    <pre
                      className="mono"
                      style={{
                        margin: 0,
                        padding: "8px",
                        borderRadius: "7px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "10.5px",
                        maxHeight: "150px",
                        overflow: "auto",
                      }}
                    >
                      {spiceResult.stdout || spiceResult.stderr}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
