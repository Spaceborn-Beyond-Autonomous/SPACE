import React, { useState } from "react";
import { ArrowRight, Check, Copy, X } from "lucide-react";
import { translateAiVibe, type AiPlatform } from "../core/vibeBridge";

interface VibeBridgeModalProps {
  open: boolean;
  activeCode: string;
  onClose: () => void;
  onSendToCopilot: (prompt: string) => void;
}

const PLATFORMS: AiPlatform[] = ["ChatGPT", "Claude", "Gemini", "DeepSeek", "Antigravity"];

export const VibeBridgeModal: React.FC<VibeBridgeModalProps> = ({
  open,
  activeCode,
  onClose,
  onSendToCopilot,
}) => {
  const [sourceAi, setSourceAi] = useState<AiPlatform>("ChatGPT");
  const [targetAi, setTargetAi] = useState<AiPlatform>("Claude");
  const [goal, setGoal] = useState("Continue seamlessly without rewriting existing architecture");
  const [inputContext, setInputContext] = useState(activeCode);
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const result = translateAiVibe({
    sourceAi,
    targetAi,
    inputContext: inputContext || activeCode,
    goal,
  });

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(result.handoffPrompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored
    }
  };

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
          width: "min(720px, 100%)",
          maxHeight: "90vh",
          overflowY: "auto",
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-active)",
          borderRadius: "14px",
          padding: "22px",
          display: "flex",
          flexDirection: "column",
          gap: "16px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div>
            <div style={{ fontSize: "15px", fontWeight: 600 }}>Cross-AI Vibe Bridge</div>
            <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "2px" }}>
              Sync code, tone, and invariants across ChatGPT, Claude, Gemini, DeepSeek &amp; Antigravity.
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

        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <select
            value={sourceAi}
            onChange={(e) => setSourceAi(e.target.value as AiPlatform)}
            style={{
              flex: 1,
              padding: "8px 10px",
              borderRadius: "8px",
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-hairline)",
              fontSize: "12.5px",
            }}
          >
            {PLATFORMS.map((p) => (
              <option key={p} value={p}>
                From: {p}
              </option>
            ))}
          </select>

          <ArrowRight size={16} color="var(--text-muted)" />

          <select
            value={targetAi}
            onChange={(e) => setTargetAi(e.target.value as AiPlatform)}
            style={{
              flex: 1,
              padding: "8px 10px",
              borderRadius: "8px",
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-hairline)",
              fontSize: "12.5px",
            }}
          >
            {PLATFORMS.map((p) => (
              <option key={p} value={p}>
                To: {p}
              </option>
            ))}
          </select>
        </div>

        <input
          type="text"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="What should the next AI continue doing?"
          style={{
            padding: "8px 12px",
            borderRadius: "8px",
            backgroundColor: "var(--bg-canvas)",
            border: "1px solid var(--border-hairline)",
            fontSize: "12.5px",
            outline: "none",
          }}
        />

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
              PASTE FROM {sourceAi.toUpperCase()}
            </span>
            <textarea
              value={inputContext}
              onChange={(e) => setInputContext(e.target.value)}
              rows={9}
              className="mono"
              style={{
                padding: "10px",
                borderRadius: "9px",
                backgroundColor: "var(--bg-canvas)",
                border: "1px solid var(--border-hairline)",
                fontSize: "11.5px",
                resize: "vertical",
                outline: "none",
              }}
            />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-muted)" }}>
              <span>MATCHED FOR {targetAi.toUpperCase()}</span>
              <span className="mono">{result.bridgedTokens} tok</span>
            </div>
            <pre
              className="mono"
              style={{
                margin: 0,
                padding: "10px",
                borderRadius: "9px",
                backgroundColor: "var(--bg-canvas)",
                border: "1px solid var(--border-hairline)",
                fontSize: "11px",
                lineHeight: 1.45,
                height: "194px",
                overflow: "auto",
                whiteSpace: "pre-wrap",
                color: "var(--text-primary)",
              }}
            >
              {result.handoffPrompt}
            </pre>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
            Detected: <strong style={{ color: "var(--text-secondary)" }}>{result.detectedStack}</strong>
          </span>

          <div style={{ display: "flex", gap: "8px" }}>
            <button
              onClick={copyPrompt}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                padding: "7px 12px",
                borderRadius: "999px",
                border: "1px solid var(--border-hairline)",
                backgroundColor: "transparent",
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? "Copied" : "Copy Bridge"}
            </button>

            <button
              onClick={() => {
                onSendToCopilot(result.handoffPrompt);
                onClose();
              }}
              style={{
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
              Run via ANSA
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
