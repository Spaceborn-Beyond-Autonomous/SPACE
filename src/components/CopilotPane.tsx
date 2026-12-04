import React, { useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  History,
  Mic,
  MicOff,
  Plus,
  Search,
  Trash2,
} from "lucide-react";

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
  return tokens.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} style={{ color: "#ffffff", fontWeight: 600 }}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          className="mono"
          style={{
            backgroundColor: "rgba(255, 255, 255, 0.08)",
            border: "1px solid var(--border-hairline)",
            borderRadius: "4px",
            padding: "1px 5px",
            fontSize: "0.9em",
            color: "#e2e8f0",
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function renderFormattedMessage(content: string): React.ReactNode {
  const blocks = content.split(/(```[\s\S]*?(?:```|$))/g);
  return blocks.map((block, bIdx) => {
    if (block.startsWith("```")) {
      const stripped = block.endsWith("```") && block.length >= 6 ? block.slice(3, -3) : block.slice(3);
      const inner = stripped.replace(/^[a-zA-Z0-9_+-]*\r?\n/, "");
      return (
        <pre
          key={bIdx}
          className="mono"
          style={{
            margin: "8px 0",
            padding: "10px 12px",
            borderRadius: "8px",
            backgroundColor: "var(--bg-surface)",
            border: "1px solid var(--border-hairline)",
            fontSize: "12.5px",
            lineHeight: 1.55,
            overflowX: "auto",
            color: "#e2e8f0",
          }}
        >
          {inner.trimEnd()}
        </pre>
      );
    }
    return <React.Fragment key={bIdx}>{renderInlineMarkdown(block)}</React.Fragment>;
  });
}
import { AnsaMascot, OrbitLogo, type AnsaExpression } from "./AnsaMascot";
import type {
  AgentTraceStep,
  ChatTurn,
  ConversationRecord,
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
  liveTraceSteps?: AgentTraceStep[];
  width?: number;
  ansaExpression: AnsaExpression;
  compareMultiAi: boolean;
  conversations?: ConversationRecord[];
  activeConversationId?: string;
  onNewConversation?: () => void;
  onSelectConversation?: (conversationId: string) => void;
  onDeleteConversation?: (conversationId: string) => void;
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
  persona: _persona,
  route: _route,
  turns,
  isRunning,
  liveTraceSteps = [],
  width = 430,
  ansaExpression,
  compareMultiAi,
  conversations = [],
  activeConversationId,
  onNewConversation,
  onSelectConversation,
  onDeleteConversation,
  onToggleCompare,
  onSendPrompt,
  onApplyPatch,
}) => {
  const [draft, setDraft] = useState("");
  const [appliedIds, setAppliedIds] = useState<Set<string>>(new Set());
  const [expandedTraceIds, setExpandedTraceIds] = useState<Set<string>>(new Set());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const meta = LANGUAGE_META[language];

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((conv) => {
      if (conv.title.toLowerCase().includes(q)) return true;
      if (conv.turns.some((t) => t.content.toLowerCase().includes(q))) return true;
      if (conv.files.some((f) => f.path.toLowerCase().includes(q) || f.name.toLowerCase().includes(q))) {
        return true;
      }
      return false;
    });
  }, [conversations, searchQuery]);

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
        width: `${width}px`,
        minWidth: "280px",
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
        backgroundColor: "var(--bg-surface)",
        borderLeft: "1px solid var(--border-hairline)",
        minHeight: 0,
      }}
    >
      {/* shadcn-inspired ANSA Header */}
      <div
        style={{
          height: "48px",
          padding: "0 14px",
          borderBottom: "1px solid var(--border-hairline)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          fontSize: "12.5px",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
          <AnsaMascot size={24} expression={ansaExpression} listening={listening} />
          <span style={{ color: "var(--text-primary)", fontWeight: 600, letterSpacing: "0.03em", whiteSpace: "nowrap" }}>
            ANSA
          </span>
          <span
            style={{
              color: "var(--text-muted)",
              fontSize: "12px",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            · {meta.name}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            title="View & search conversation history (opens each conversation's codebase)"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              padding: "5px 9px",
              borderRadius: "7px",
              fontSize: "12px",
              fontWeight: 500,
              whiteSpace: "nowrap",
              cursor: "pointer",
              backgroundColor: historyOpen ? "#f8fafc" : "var(--bg-elevated)",
              color: historyOpen ? "#090a0f" : "var(--text-secondary)",
              border: historyOpen
                ? "1px solid #f8fafc"
                : "1px solid var(--border-hairline)",
            }}
          >
            <History size={13} />
            <span>{conversations.length}</span>
          </button>
          {onNewConversation && (
            <button
              type="button"
              onClick={() => {
                onNewConversation();
                setHistoryOpen(false);
              }}
              title="Start a new conversation & workspace"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                padding: "5px 9px",
                borderRadius: "7px",
                fontSize: "12px",
                fontWeight: 500,
                whiteSpace: "nowrap",
                cursor: "pointer",
                backgroundColor: "var(--bg-elevated)",
                color: "var(--text-secondary)",
                border: "1px solid var(--border-hairline)",
              }}
            >
              <Plus size={13} />
              <span>New</span>
            </button>
          )}
          <button
            onClick={onToggleCompare}
            title="Compare how Claude, GPT, Gemini & DeepSeek answer side-by-side"
            style={{
              padding: "5px 9px",
              borderRadius: "7px",
              fontSize: "12px",
              whiteSpace: "nowrap",
              cursor: "pointer",
              backgroundColor: compareMultiAi ? "#f8fafc" : "var(--bg-elevated)",
              color: compareMultiAi ? "#090a0f" : "var(--text-secondary)",
              border: compareMultiAi
                ? "1px solid #f8fafc"
                : "1px solid var(--border-hairline)",
              fontWeight: compareMultiAi ? 600 : 500,
            }}
          >
            Compare
          </button>
        </div>
      </div>

      {/* Conversations, History & Search Drawer */}
      {historyOpen && (
        <div
          style={{
            borderBottom: "1px solid var(--border-hairline)",
            backgroundColor: "var(--bg-canvas)",
            padding: "12px 16px",
            display: "flex",
            flexDirection: "column",
            gap: "10px",
            maxHeight: "290px",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "6px 10px",
              borderRadius: "8px",
              backgroundColor: "var(--bg-surface)",
              border: "1px solid var(--border-hairline)",
            }}
          >
            <Search size={13} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search conversations, messages, or files..."
              style={{
                flex: 1,
                border: "none",
                background: "transparent",
                outline: "none",
                fontSize: "12.5px",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <div
            style={{
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
            }}
          >
            {filteredConversations.length === 0 ? (
              <div style={{ fontSize: "12px", color: "var(--text-muted)", padding: "6px 2px" }}>
                No matching conversations found.
              </div>
            ) : (
              filteredConversations.map((conv) => {
                const isActive = conv.id === activeConversationId;
                return (
                  <div
                    key={conv.id}
                    onClick={() => {
                      onSelectConversation?.(conv.id);
                      setHistoryOpen(false);
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "10px",
                      padding: "8px 10px",
                      borderRadius: "8px",
                      backgroundColor: isActive ? "var(--bg-elevated)" : "var(--bg-surface)",
                      border: isActive
                        ? "1px solid var(--border-active)"
                        : "1px solid var(--border-hairline)",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: "13px",
                          fontWeight: 600,
                          color: "var(--text-primary)",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {conv.title}
                      </div>
                      <div
                        className="mono"
                        style={{
                          fontSize: "11px",
                          color: "var(--text-muted)",
                          marginTop: "2px",
                        }}
                      >
                        {conv.language.toUpperCase()} · {conv.turns.length} msgs · {conv.files.length} files
                      </div>
                    </div>
                    {onDeleteConversation && (
                      <button
                        type="button"
                        title="Delete conversation"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteConversation(conv.id);
                        }}
                        style={{
                          border: "none",
                          background: "transparent",
                          color: "var(--text-muted)",
                          cursor: "pointer",
                          padding: "4px",
                          display: "flex",
                          alignItems: "center",
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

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
          const isTraceOpen = expandedTraceIds.has(turn.id);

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
              {!isUser && turn.traceSteps && turn.traceSteps.length > 0 && (
                <div style={{ width: "100%" }}>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedTraceIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(turn.id)) next.delete(turn.id);
                        else next.add(turn.id);
                        return next;
                      })
                    }
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      padding: "2px 0",
                      border: "none",
                      background: "transparent",
                      color: "var(--text-muted)",
                      fontSize: "12px",
                      cursor: "pointer",
                    }}
                  >
                    <span>
                      Worked for {((turn.durationMs ?? 0) / 1000).toFixed(1)}s
                    </span>
                    {isTraceOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  </button>
                  {isTraceOpen && (
                    <div
                      style={{
                        marginTop: "6px",
                        marginLeft: "4px",
                        paddingLeft: "12px",
                        borderLeft: "1px solid var(--border-hairline)",
                        display: "flex",
                        flexDirection: "column",
                        gap: "6px",
                      }}
                    >
                      {turn.traceSteps.map((step) => (
                        <div
                          key={step.id}
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: "2px",
                            fontSize: "12px",
                          }}
                        >
                          <div style={{ color: step.status === "warn" ? "#fbbf24" : "var(--text-secondary)", fontWeight: 500 }}>
                            {step.status === "warn" ? "⚠ " : "✓ "}
                            {step.label}
                          </div>
                          {step.detail && (
                            <div className="mono" style={{ fontSize: "11px", color: "var(--text-muted)", paddingLeft: "14px" }}>
                              {step.detail}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div
                style={{
                  width: isUser ? "auto" : "100%",
                  maxWidth: isUser ? "88%" : "100%",
                  padding: isUser ? "10px 14px" : "12px 14px",
                  borderRadius: "12px",
                  backgroundColor: isUser ? "var(--bg-elevated)" : "var(--bg-canvas)",
                  color: "var(--text-primary)",
                  border: isUser
                    ? "1px solid var(--border-active)"
                    : "1px solid var(--border-hairline)",
                  fontSize: "14px",
                  lineHeight: 1.65,
                  whiteSpace: "pre-wrap",
                  fontWeight: isUser ? 500 : 400,
                }}
              >
                {isUser ? turn.content : renderFormattedMessage(turn.content)}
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

        {isRunning && (
          <div
            style={{
              width: "100%",
              padding: "10px 12px",
              borderRadius: "10px",
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-hairline)",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
            }}
          >
            <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-primary)" }}>
              ANSA is working…
            </div>
            {liveTraceSteps.map((step) => (
              <div key={step.id} style={{ display: "flex", flexDirection: "column", gap: "2px", fontSize: "12px" }}>
                <div
                  style={{
                    color:
                      step.status === "running"
                        ? "#ffffff"
                        : step.status === "warn"
                        ? "#fbbf24"
                        : "var(--text-secondary)",
                    fontWeight: 500,
                  }}
                >
                  {step.status === "running" ? "◌ " : step.status === "warn" ? "⚠ " : "✓ "}
                  {step.label}
                </div>
                {step.detail && (
                  <div className="mono" style={{ fontSize: "11px", color: "var(--text-muted)", paddingLeft: "14px" }}>
                    {step.detail}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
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
                padding: "6px 12px",
                borderRadius: "999px",
                border: "1px solid var(--border-hairline)",
                backgroundColor: "transparent",
                color: "var(--text-secondary)",
                fontSize: "12.5px",
                fontWeight: 600,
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
              fontSize: "14px",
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
