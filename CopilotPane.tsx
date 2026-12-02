import React, { useRef, useState } from "react";
import { ArrowUp, Check, Mic, MicOff } from "lucide-react";
import { AnsaMascot, OrbitLogo, type AnsaExpression } from "./AnsaMascot";
import type {
  ChatTurn,
  ModelRouteSpec,
  SystemsLanguage,
  UserPersona,
} from "../core/types";
import { LANGUAGE_META } from "../core/router";

interface CopilotPaneProps {
  language: SystemsLanguage;
  filename: string;
  persona: UserPersona;
  route: ModelRouteSpec;
  turns: ChatTurn[];
  isRunning: boolean;
  ansaExpression: AnsaExpression;
  compareMultiAi: boolean;
  onToggleCompare: () => void;
  onSendPrompt: (prompt: string) => void;
  onApplyPatch: (turn: ChatTurn) => void;
}

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

export const CopilotPane: React.FC<CopilotPaneProps> = ({
  language,
  filename,
  persona,
  route,
  turns,
  isRunning,
  ansaExpression,
  compareMultiAi,
  onToggleCompare,
  onSendPrompt,
  onApplyPatch,
}) => {
  const [draft, setDraft] = useState("");
  const [appliedIds, setAppliedIds] = useState<Set<string>>(new Set());
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const meta = LANGUAGE_META[language];

  const suggestions =
    language === "c"
      ? [
          { label: "Fix safety issues", prompt: "Audit and fix all safety and UB issues in this C file" },
          { label: "Convert to Rust", prompt: "Migrate this C module to safe idiomatic Rust" },
        ]
      : language === "cpp"
      ? [
          { label: "Modernize to C++20", prompt: "Modernize raw pointers and casts to C++20 RAII and std::span" },
          { label: "Review safety", prompt: "Explain Core Guideline diagnostics and safety risks" },
        ]
      : language === "rtl"
      ? [
          { label: "Simulate & Fix GDSII", prompt: "Fix RTL non-blocking bug, simulate waveform, and verify GDSII tapeout" },
          { label: "Check Clara DRC", prompt: "Run Clara DRC and OpenLane tapeout readiness check" },
        ]
      : language === "fullstack"
      ? [
          { label: "Add health endpoint", prompt: "Add a typed full-stack endpoint ready for Vercel" },
          { label: "Audit contract", prompt: "Check frontend-backend type safety" },
        ]
      : [
          { label: "Fix unsafe & unwrap", prompt: "Fix unsafe documentation and remove panic-prone unwrap calls" },
          { label: "Audit lifetimes", prompt: "Audit FFI soundness and lifetime invariants" },
        ];

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim() || isRunning) return;
    onSendPrompt(draft.trim());
    setDraft("");
  };

  const toggleVoice = () => {
    if (listening && recRef.current) {
      recRef.current.stop();
      setListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      setVoiceNote("Browser voice unsupported here — type below.");
      setTimeout(() => setVoiceNote(null), 2600);
      return;
    }

    const rec = new SpeechRec();
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = "en-US";
    rec.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i += 1) {
        transcript += event.results[i][0].transcript;
      }
      setDraft(transcript.trim());
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  const handleApply = (turn: ChatTurn) => {
    onApplyPatch(turn);
    setAppliedIds((prev) => new Set(prev).add(turn.id));
  };

  return (
    <aside
      style={{
        width: "43%",
        minWidth: "350px",
        maxWidth: "560px",
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
        backgroundColor: "var(--bg-surface)",
        borderLeft: "1px solid var(--border-hairline)",
        minHeight: 0,
      }}
    >
      {/* Monochrome ANSA Header */}
      <div
        style={{
          height: "46px",
          padding: "0 18px",
          borderBottom: "1px solid var(--border-hairline)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: "12px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "9px" }}>
          <AnsaMascot size={26} expression={ansaExpression} listening={listening} />
          <span style={{ color: "var(--text-primary)", fontWeight: 600, letterSpacing: "0.04em" }}>
            ANSA
          </span>
          <span style={{ color: "var(--text-muted)" }}>· {meta.name}</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <button
            onClick={onToggleCompare}
            title="Compare how Claude, GPT, Gemini & DeepSeek answer side-by-side"
            style={{
              padding: "4px 10px",
              borderRadius: "999px",
              fontSize: "11px",
              cursor: "pointer",
              backgroundColor: compareMultiAi ? "var(--bg-inverted)" : "transparent",
              color: compareMultiAi ? "var(--ink-inverted)" : "var(--text-secondary)",
              border: "1px solid var(--border-hairline)",
              fontWeight: compareMultiAi ? 600 : 500,
            }}
          >
            Compare AIs
          </button>
          <span className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
            {persona === "student" ? "Student" : route.primaryModel.split(" (")[0]}
          </span>
        </div>
      </div>

      {/* Conversation Stream */}
      <div
        style={{
          flex: 1,
          overflowY: "auto",
          padding: "18px",
          display: "flex",
          flexDirection: "column",
          gap: "16px",
        }}
      >
        {/* Cosmic ANSA Hero Card (when conversation just started) */}
        {turns.length === 1 && (
          <div
            className="cosmic-backdrop"
            style={{
              padding: "16px",
              borderRadius: "12px",
              backgroundColor: "#09090b",
              color: "#f7f7f8",
              border: "1px solid rgba(255,255,255,0.14)",
              display: "flex",
              alignItems: "center",
              gap: "14px",
            }}
          >
            <AnsaMascot size={44} showBody expression={ansaExpression} listening={listening} />
            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", letterSpacing: "0.1em", color: "#a1a1aa" }}>
                <OrbitLogo size={14} />
                <span>ANSA · ORBITAL ENGINE</span>
              </div>
              <div style={{ fontSize: "12.5px", lineHeight: 1.5, color: "#f7f7f8" }}>
                Curious by nature. Guided by intelligence. Built for exploration.
              </div>
            </div>
          </div>
        )}

        {turns.map((turn) => {
          const isUser = turn.role === "user";
          const isApplied = appliedIds.has(turn.id);

          return (
            <div
              key={turn.id}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: isUser ? "flex-end" : "flex-start",
                gap: "8px",
              }}
            >
              <div
                style={{
                  maxWidth: isUser ? "86%" : "100%",
                  padding: isUser ? "9px 14px" : "2px 0",
                  borderRadius: isUser ? "12px" : "0",
                  backgroundColor: isUser ? "var(--bg-inverted)" : "transparent",
                  color: isUser ? "var(--ink-inverted)" : "var(--text-secondary)",
                  fontSize: "13px",
                  lineHeight: 1.6,
                  whiteSpace: "pre-wrap",
                  fontWeight: isUser ? 500 : 400,
                }}
              >
                {turn.content}
              </div>

              {/* Monochrome Token Compression Readout */}
              {turn.tokenStats && (
                <div
                  className="mono"
                  style={{
                    fontSize: "10.5px",
                    color: "var(--text-primary)",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "2px 8px",
                    borderRadius: "999px",
                    border: "1px solid var(--border-hairline)",
                    backgroundColor: "var(--bg-canvas)",
                  }}
                >
                  <OrbitLogo size={11} />
                  <span>
                    ~{turn.tokenStats.rawEstTokens} → ~{turn.tokenStats.compactedEstTokens} est. tok (-{turn.tokenStats.savedPercent}%)
                  </span>
                </div>
              )}

              {/* Multi-AI Monochrome Cross-Check Grid */}
              {turn.comparisons && turn.comparisons.length > 0 && (
                <div
                  style={{
                    width: "100%",
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: "8px",
                  }}
                >
                  {turn.comparisons.map((cmp) => {
                    const best = cmp.status === "live" && cmp.verdict === "Recommended";
                    const tag =
                      cmp.status === "live"
                        ? `${cmp.latencyMs ?? 0}ms${cmp.tokenEstimate ? ` · ${cmp.tokenEstimate}t` : ""}`
                        : cmp.status === "unconfigured"
                        ? "NO KEY"
                        : cmp.status === "error"
                        ? "ERR"
                        : "PREVIEW";
                    return (
                      <div
                        key={cmp.aiName}
                        style={{
                          padding: "10px 11px",
                          borderRadius: "10px",
                          backgroundColor: best ? "var(--bg-inverted)" : "var(--bg-canvas)",
                          color: best ? "var(--ink-inverted)" : "var(--text-secondary)",
                          border: "1px solid var(--border-hairline)",
                          display: "flex",
                          flexDirection: "column",
                          gap: "4px",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px" }}>
                          <strong style={{ color: best ? "var(--ink-inverted)" : "var(--text-primary)" }}>
                            {cmp.aiName}
                          </strong>
                          <span className="mono" style={{ fontSize: "9.5px", opacity: 0.78 }}>
                            {tag}
                          </span>
                        </div>
                        <div style={{ fontSize: "11px", lineHeight: 1.45, opacity: best ? 0.85 : 1 }}>
                          {cmp.summary}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Proposed Patch Card */}
              {turn.proposedCode && (
                <div
                  style={{
                    width: "100%",
                    border: "1px solid var(--border-active)",
                    borderRadius: "10px",
                    overflow: "hidden",
                    backgroundColor: "var(--bg-canvas)",
                  }}
                >
                  <div
                    style={{
                      padding: "8px 12px",
                      borderBottom: "1px solid var(--border-hairline)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      fontSize: "11.5px",
                    }}
                  >
                    <span className="mono" style={{ color: "var(--text-secondary)" }}>
                      {turn.proposedFilename}
                    </span>
                    <button
                      onClick={() => handleApply(turn)}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        padding: "4px 11px",
                        borderRadius: "999px",
                        border: "1px solid var(--border-active)",
                        backgroundColor: isApplied ? "transparent" : "var(--bg-inverted)",
                        color: isApplied ? "var(--text-primary)" : "var(--ink-inverted)",
                        fontSize: "11.5px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {isApplied ? (
                        <>
                          <Check size={12} /> Applied
                        </>
                      ) : turn.proposedLanguage !== turn.language ? (
                        `Open ${turn.proposedFilename}`
                      ) : (
                        "Apply"
                      )}
                    </button>
                  </div>
                  <pre
                    className="mono"
                    style={{
                      margin: 0,
                      padding: "12px 14px",
                      fontSize: "11.5px",
                      lineHeight: 1.55,
                      maxHeight: "200px",
                      overflow: "auto",
                      color: "var(--text-primary)",
                    }}
                  >
                    {turn.proposedCode}
                  </pre>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Prompt + Voice Dock */}
      <div
        style={{
          padding: "12px 18px 18px",
          borderTop: "1px solid var(--border-hairline)",
          display: "flex",
          flexDirection: "column",
          gap: "10px",
        }}
      >
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
          {suggestions.map((s) => (
            <button
              key={s.label}
              disabled={isRunning}
              onClick={() => onSendPrompt(s.prompt)}
              style={{
                padding: "5px 11px",
                borderRadius: "999px",
                border: "1px solid var(--border-hairline)",
                backgroundColor: "transparent",
                color: "var(--text-secondary)",
                fontSize: "11.5px",
                cursor: isRunning ? "not-allowed" : "pointer",
              }}
            >
              {s.label}
            </button>
          ))}
          {voiceNote && (
            <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>{voiceNote}</span>
          )}
        </div>

        <form
          onSubmit={submit}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            padding: "6px 6px 6px 10px",
            borderRadius: "12px",
            backgroundColor: "var(--bg-elevated)",
            border: listening
              ? "1px solid var(--border-active)"
              : "1px solid var(--border-hairline)",
          }}
        >
          <button
            type="button"
            onClick={toggleVoice}
            title="Speak prompt with ANSA Voice"
            style={{
              width: "28px",
              height: "28px",
              borderRadius: "8px",
              border: "none",
              backgroundColor: listening ? "var(--bg-inverted)" : "transparent",
              color: listening ? "var(--ink-inverted)" : "var(--text-secondary)",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {listening ? <MicOff size={15} /> : <Mic size={15} />}
          </button>

          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              listening
                ? "Listening... speak your prompt"
                : `Ask ANSA about ${filename}...`
            }
            style={{
              flex: 1,
              border: "none",
              background: "transparent",
              outline: "none",
              fontSize: "13px",
              color: "var(--text-primary)",
            }}
          />

          <button
            type="submit"
            disabled={isRunning || !draft.trim()}
            aria-label="Send"
            style={{
              width: "30px",
              height: "30px",
              borderRadius: "8px",
              border: "none",
              backgroundColor: draft.trim() ? "var(--bg-inverted)" : "transparent",
              color: draft.trim() ? "var(--ink-inverted)" : "var(--text-muted)",
              cursor: draft.trim() ? "pointer" : "default",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ArrowUp size={15} />
          </button>
        </form>
      </div>
    </aside>
  );
};
