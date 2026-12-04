import React from "react";
import { X } from "lucide-react";
import { AnsaMascot, OrbitLogo, type AnsaExpression } from "./AnsaMascot";
import type { SpaceExtension } from "../core/types";

interface ExtensionsModalProps {
  open: boolean;
  extensions: SpaceExtension[];
  onToggleExtension: (id: string) => void;
  onClose: () => void;
}

const EXPRESSIONS: { id: AnsaExpression; label: string }[] = [
  { id: "neutral", label: "NEUTRAL" },
  { id: "curious", label: "CURIOUS" },
  { id: "happy", label: "HAPPY" },
  { id: "focused", label: "FOCUSED" },
  { id: "playful", label: "PLAYFUL" },
  { id: "determined", label: "DETERMINED" },
];

const RESEARCH_PAPERS = [
  {
    name: "LLMLingua (Microsoft)",
    role: "20x prompt & context compression keeping token cost minimal.",
  },
  {
    name: "ChipNeMo (NVIDIA)",
    role: "Domain-adapted LLM patterns for Verilog/RTL & EDA flows.",
  },
  {
    name: "RTLLM & VerilogEval",
    role: "Automated RTL generation & cycle-accurate simulation loops.",
  },
  {
    name: "MinsC2Rust & RUSTASSISTANT",
    role: "Divide-transpile-reconstruct C→Rust & compiler lifetime repair.",
  },
];

export const ExtensionsModal: React.FC<ExtensionsModalProps> = ({
  open,
  extensions,
  onToggleExtension,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0,0,0,0.75)",
        backdropFilter: "blur(8px)",
        zIndex: 60,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "20px",
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(700px, 100%)",
          maxHeight: "90vh",
          overflowY: "auto",
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-active)",
          borderRadius: "14px",
          padding: "22px",
          display: "flex",
          flexDirection: "column",
          gap: "18px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <AnsaMascot size={36} expression="happy" />
            <div>
              <div style={{ fontSize: "15px", fontWeight: 600 }}>
                SPACE Extensions &amp; ANSA Identity
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                Software, Full-Stack, Silicon RTL-to-GDSII &amp; Cross-model tools in one place.
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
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

        {/* ANSA Expressions + Signature Orbit */}
        <div
          style={{
            padding: "12px 14px",
            borderRadius: "10px",
            backgroundColor: "var(--bg-canvas)",
            border: "1px solid var(--border-hairline)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", gap: "14px", alignItems: "center", flexWrap: "wrap" }}>
            {EXPRESSIONS.map((e) => (
              <div key={e.id} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "4px" }}>
                <AnsaMascot size={28} expression={e.id} />
                <span style={{ fontSize: "8.5px", letterSpacing: "0.08em", color: "var(--text-muted)" }}>
                  {e.label}
                </span>
              </div>
            ))}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "10px", borderLeft: "1px solid var(--border-hairline)", paddingLeft: "14px" }}>
            <OrbitLogo size={26} />
            <div>
              <div style={{ fontSize: "11px", fontWeight: 600 }}>The Orbit</div>
              <div style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                Intelligence · Autonomy · Curiosity
              </div>
            </div>
          </div>
        </div>

        {/* Official ANSA Brand Sheet Preview */}
        <div
          style={{
            borderRadius: "10px",
            overflow: "hidden",
            border: "1px solid var(--border-hairline)",
            backgroundColor: "var(--bg-canvas)",
          }}
        >
          <img
            src="/ansa-brand-sheet.jpg"
            alt="Official ANSA Mascot & Brand Sheet"
            style={{ width: "100%", display: "block", maxHeight: "220px", objectFit: "cover" }}
          />
        </div>

        {/* Extensions Grid */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
          {extensions.map((ext) => (
            <button
              key={ext.id}
              onClick={() => onToggleExtension(ext.id)}
              style={{
                textAlign: "left",
                padding: "10px 12px",
                borderRadius: "10px",
                cursor: "pointer",
                backgroundColor: ext.enabled ? "var(--bg-elevated)" : "transparent",
                border: ext.enabled
                  ? "1px solid var(--border-active)"
                  : "1px solid var(--border-hairline)",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
                  {ext.name}
                </span>
                <span
                  className="mono"
                  style={{
                    fontSize: "10px",
                    padding: "1px 6px",
                    borderRadius: "999px",
                    backgroundColor: ext.enabled ? "var(--bg-inverted)" : "transparent",
                    color: ext.enabled ? "var(--ink-inverted)" : "var(--text-muted)",
                    border: "1px solid var(--border-hairline)",
                  }}
                >
                  {ext.enabled ? "ON" : "OFF"}
                </span>
              </div>
              <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                {ext.category} · {ext.description}
              </span>
            </button>
          ))}
        </div>

        {/* Research Papers Basis */}
        <div
          style={{
            borderTop: "1px solid var(--border-hairline)",
            paddingTop: "14px",
            display: "flex",
            flexDirection: "column",
            gap: "8px",
          }}
        >
          <div style={{ fontSize: "11px", color: "var(--text-muted)", letterSpacing: "0.08em" }}>
            RESEARCH PAPER ARCHITECTURE
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
            {RESEARCH_PAPERS.map((paper) => (
              <div
                key={paper.name}
                style={{
                  padding: "9px 11px",
                  borderRadius: "8px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                }}
              >
                <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-primary)" }}>
                  {paper.name}
                </div>
                <div style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px", lineHeight: 1.45 }}>
                  {paper.role}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
