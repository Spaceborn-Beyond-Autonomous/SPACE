import { useEffect, useMemo, useState } from "react";
import {
  Blocks,
  Check,
  ChevronDown,
  ChevronUp,
  Moon,
  Plus,
  Repeat,
  RotateCcw,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import { OrbitLogo, type AnsaExpression } from "./components/AnsaMascot";
import { CodeEditor } from "./components/CodeEditor";
import { CopilotPane } from "./components/CopilotPane";
import { ExtensionsModal } from "./components/ExtensionsModal";
import { RouteInspectorModal } from "./components/RouteInspectorModal";
import { VibeBridgeModal } from "./components/VibeBridgeModal";
import { analyzeSystemsCode } from "./core/analyzer";
import { runLanguageRoutedCopilot } from "./core/copilot";
import { LANGUAGE_META, resolveModelRoute } from "./core/router";
import { runRtlStaticReview } from "./core/rtlPipeline";
import { STARTER_FILES } from "./core/starterFiles";
import type {
  ChatTurn,
  DeploymentPolicy,
  DiagnosticItem,
  LlmConnectionSettings,
  SpaceExtension,
  StandardsConfig,
  SystemsLanguage,
  TaskProfileId,
  UserPersona,
  WorkspaceFile,
} from "./core/types";

const STORAGE_KEY = "space.studio.workspace.v1";

const INITIAL_EXTENSIONS: SpaceExtension[] = [
  { id: "ext-misra", name: "MISRA-C / CERT-C", category: "Systems", description: "Bounds & pointer static rules", enabled: true },
  { id: "ext-cpp", name: "C++20 Core Tidy", category: "Systems", description: "RAII & std::span static rules", enabled: true },
  { id: "ext-rust", name: "Rust Soundness", category: "Systems", description: "Clippy & // SAFETY static rules", enabled: true },
  { id: "ext-rtl", name: "RTL Pre-Synth Lint", category: "Silicon", description: "Static lint + host Verilator/Icarus", enabled: true },
  { id: "ext-tokens", name: "Safe Context Compactor", category: "AI Bridge", description: "Non-destructive comment trimming", enabled: true },
  { id: "ext-vibe", name: "Cross-AI Vibe Bridge", category: "AI Bridge", description: "Handoff capsule across AI tools", enabled: true },
  { id: "ext-multi", name: "Multi-AI Compare", category: "AI Bridge", description: "Parallel provider comparison API", enabled: true },
  { id: "ext-fullstack", name: "Vercel Full-Stack", category: "Full-Stack", description: "Frontend + Serverless /api in one", enabled: true },
];

const WELCOME_TURNS: ChatTurn[] = [
  {
    id: "turn-welcome",
    role: "assistant",
    timestamp: "",
    content:
      "I'm ANSA — here to solve what others can't see. Pick C, C++, Rust, Full-Stack, or Chip/RTL above, speak or type a prompt, and verify with host tools or live AI keys.",
  },
];

interface PersistedWorkspace {
  theme: "noir" | "lunar";
  files: WorkspaceFile[];
  activeFileId: string;
  selectedLanguage: SystemsLanguage;
  persona: UserPersona;
  turns: ChatTurn[];
}

function loadSavedWorkspace(): Partial<PersistedWorkspace> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Partial<PersistedWorkspace>) : {};
  } catch {
    return {};
  }
}

export function App() {
  const saved = useMemo(() => loadSavedWorkspace(), []);

  const [theme, setTheme] = useState<"noir" | "lunar">(saved.theme || "noir");
  const [files, setFiles] = useState<WorkspaceFile[]>(
    saved.files && saved.files.length > 0 ? saved.files : STARTER_FILES
  );
  const [activeFileId, setActiveFileId] = useState<string>(
    saved.activeFileId || STARTER_FILES[0].id
  );
  const [selectedLanguage, setSelectedLanguage] = useState<SystemsLanguage>(
    saved.selectedLanguage || "c"
  );
  const [persona, setPersona] = useState<UserPersona>(saved.persona || "student");
  const [taskProfile, setTaskProfile] = useState<TaskProfileId>(
    LANGUAGE_META[saved.selectedLanguage || "c"].defaultProfile
  );
  const [deploymentPolicy, setDeploymentPolicy] =
    useState<DeploymentPolicy>("frontier-cloud");
  const [standards, setStandards] = useState<StandardsConfig>({
    misraC: true,
    cppCoreGuidelines: true,
    clippyPedantic: true,
    forbidUnsafeRust: false,
    compilerFeedbackLoop: true,
    tokenCompactor: true,
  });

  const [llmSettings, setLlmSettings] = useState<LlmConnectionSettings>({
    mode: "built-in-copilot",
    provider: "anthropic",
    baseUrl: "",
    apiKey: "",
    overrideModel: "",
  });

  const [extensions, setExtensions] = useState<SpaceExtension[]>(INITIAL_EXTENSIONS);
  const [compareMultiAi, setCompareMultiAi] = useState(true);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [vibeOpen, setVibeOpen] = useState(false);
  const [extOpen, setExtOpen] = useState(false);
  const [verifyBanner, setVerifyBanner] = useState<string | null>(null);
  const [isCopilotRunning, setIsCopilotRunning] = useState(false);
  const [turns, setTurns] = useState<ChatTurn[]>(
    saved.turns && saved.turns.length > 0 ? saved.turns : WELCOME_TURNS
  );

  useEffect(() => {
    if (theme === "lunar") {
      document.documentElement.setAttribute("data-theme", "lunar");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
  }, [theme]);

  useEffect(() => {
    try {
      const snapshot: PersistedWorkspace = {
        theme,
        files,
        activeFileId,
        selectedLanguage,
        persona,
        turns: turns.slice(-24),
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // Ignore storage quota errors
    }
  }, [theme, files, activeFileId, selectedLanguage, persona, turns]);

  const activeFile = useMemo(
    () => files.find((f) => f.id === activeFileId) ?? files[0],
    [files, activeFileId]
  );

  const route = useMemo(
    () => resolveModelRoute(selectedLanguage, taskProfile, deploymentPolicy, standards),
    [selectedLanguage, taskProfile, deploymentPolicy, standards]
  );

  const analysis = useMemo(
    () => analyzeSystemsCode(activeFile.content, activeFile.language, standards),
    [activeFile.content, activeFile.language, standards]
  );

  const rtlReport = useMemo(
    () => (activeFile.language === "rtl" ? runRtlStaticReview(activeFile.content) : null),
    [activeFile.content, activeFile.language]
  );

  const ansaExpression: AnsaExpression = isCopilotRunning
    ? "focused"
    : analysis.diagnostics.length === 0
    ? "happy"
    : analysis.errorCount > 0
    ? "determined"
    : persona === "student"
    ? "playful"
    : "neutral";

  const switchLanguage = (lang: SystemsLanguage) => {
    setSelectedLanguage(lang);
    setTaskProfile(LANGUAGE_META[lang].defaultProfile);
    setVerifyBanner(null);
    const matching = files.find((f) => f.language === lang);
    if (matching) {
      setActiveFileId(matching.id);
      setActiveLine(null);
    }
  };

  const selectFile = (fileId: string) => {
    const file = files.find((f) => f.id === fileId);
    if (!file) return;
    setActiveFileId(file.id);
    setActiveLine(null);
    if (file.language !== selectedLanguage) {
      setSelectedLanguage(file.language);
      setTaskProfile(LANGUAGE_META[file.language].defaultProfile);
    }
  };

  const updateActiveCode = (nextCode: string) => {
    setFiles((prev) =>
      prev.map((f) =>
        f.id === activeFile.id ? { ...f, content: nextCode, isModified: true } : f
      )
    );
  };

  const applyQuickFix = (diag: DiagnosticItem) => {
    if (!diag.fix) return;
    updateActiveCode(activeFile.content.replace(diag.fix.find, diag.fix.replace));
  };

  const resetWorkspace = () => {
    localStorage.removeItem(STORAGE_KEY);
    setFiles(STARTER_FILES);
    setActiveFileId(STARTER_FILES[0].id);
    setSelectedLanguage("c");
    setTaskProfile("c-baremetal");
    setTurns(WELCOME_TURNS);
    setVerifyBanner("Workspace reset");
  };

  const createNewFile = () => {
    const extMap: Record<SystemsLanguage, string> = {
      c: "c",
      cpp: "hpp",
      rust: "rs",
      fullstack: "ts",
      rtl: "sv",
    };
    const ext = extMap[selectedLanguage];
    const name = `space_unit_${files.length + 1}.${ext}`;
    const template =
      selectedLanguage === "c"
        ? `#include <stdint.h>\n#include <stddef.h>\n\nint32_t sb_step(const uint8_t* buf, size_t len) {\n    if (buf == NULL || len == 0U) return -1;\n    return 0;\n}\n`
        : selectedLanguage === "cpp"
        ? `#pragma once\n#include <cstdint>\n#include <span>\n\nnamespace space {\n[[nodiscard]] inline bool check(std::span<const uint8_t> data) {\n    return !data.empty();\n}\n}\n`
        : selectedLanguage === "rtl"
        ? `module space_unit (\n    input logic clk,\n    input logic rst_n,\n    output logic ready\n);\n    always_ff @(posedge clk or negedge rst_n) begin\n        if (!rst_n) ready <= 1'b0;\n        else ready <= 1'b1;\n    end\nendmodule\n`
        : selectedLanguage === "fullstack"
        ? `export async function handler(input: { ok: boolean }) {\n  return { service: "space", ok: input.ok };\n}\n`
        : `pub fn check(data: &[u8]) -> Result<usize, &'static str> {\n    if data.is_empty() {\n        return Err("empty");\n    }\n    Ok(data.len())\n}\n`;

    const next: WorkspaceFile = {
      id: `file-${Date.now()}`,
      name,
      path: `${selectedLanguage === "rtl" ? "rtl" : "src"}/${name}`,
      language: selectedLanguage,
      content: template,
    };
    setFiles((prev) => [...prev, next]);
    setActiveFileId(next.id);
  };

  const runVerify = async () => {
    setVerifyBanner("Checking host tools...");
    try {
      const res = await fetch("/api/analyze/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          language: activeFile.language,
          code: activeFile.content,
          filename: activeFile.name,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.available) {
          setVerifyBanner(
            data.exitCode === 0
              ? `Host verified (${data.command})`
              : `Host check exited ${data.exitCode}`
          );
          setDrawerOpen(true);
          return;
        }
      }
    } catch {
      // Static-only fallback
    }

    if (activeFile.language === "rtl" && rtlReport) {
      setVerifyBanner(
        rtlReport.staticLintClean
          ? `Static RTL lint OK (requires EDA tool for signoff)`
          : `Static RTL warnings (no EDA tool on host)`
      );
      setDrawerOpen(true);
      return;
    }

    setVerifyBanner(
      analysis.diagnostics.length === 0
        ? `Static lint OK · ${analysis.safetyScore}/100`
        : `${analysis.diagnostics.length} static findings · ${analysis.safetyScore}/100`
    );
    if (analysis.diagnostics.length > 0) setDrawerOpen(true);
  };

  const handleSendPrompt = async (prompt: string) => {
    const userTurn: ChatTurn = {
      id: `user-${Date.now()}`,
      role: "user",
      content: prompt,
      timestamp: "",
    };
    setTurns((prev) => [...prev, userTurn]);
    setIsCopilotRunning(true);

    const reply = await runLanguageRoutedCopilot({
      prompt,
      code: activeFile.content,
      filename: activeFile.name,
      language: activeFile.language,
      persona,
      compareMultiAi,
      route,
      standards,
      llmSettings,
    });

    setTurns((prev) => [...prev, reply]);
    setIsCopilotRunning(false);
  };

  const handleApplyPatch = (turn: ChatTurn) => {
    if (!turn.proposedCode) return;
    if (
      turn.proposedLanguage &&
      turn.proposedLanguage !== activeFile.language &&
      turn.proposedFilename
    ) {
      const existing = files.find((f) => f.name === turn.proposedFilename);
      if (existing) {
        setFiles((prev) =>
          prev.map((f) =>
            f.id === existing.id ? { ...f, content: turn.proposedCode! } : f
          )
        );
        selectFile(existing.id);
      } else {
        const migrated: WorkspaceFile = {
          id: `file-migrated-${Date.now()}`,
          name: turn.proposedFilename,
          path: `src/${turn.proposedFilename}`,
          language: turn.proposedLanguage,
          content: turn.proposedCode,
        };
        setFiles((prev) => [...prev, migrated]);
        setActiveFileId(migrated.id);
        setSelectedLanguage(migrated.language);
        setTaskProfile(LANGUAGE_META[migrated.language].defaultProfile);
      }
      return;
    }
    updateActiveCode(turn.proposedCode);
  };

  const toggleExtension = (id: string) => {
    setExtensions((prev) =>
      prev.map((e) => (e.id === id ? { ...e, enabled: !e.enabled } : e))
    );
    if (id === "ext-tokens") {
      setStandards((s) => ({ ...s, tokenCompactor: !s.tokenCompactor }));
    } else if (id === "ext-multi") {
      setCompareMultiAi((v) => !v);
    }
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100vh",
        overflow: "hidden",
        backgroundColor: "var(--bg-canvas)",
      }}
    >
      {/* Top Bar */}
      <header
        style={{
          height: "56px",
          flexShrink: 0,
          borderBottom: "1px solid var(--border-hairline)",
          padding: "0 18px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          backgroundColor: "var(--bg-surface)",
        }}
      >
        <div
          onClick={() => setExtOpen(true)}
          style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer" }}
          title="SPACE · ANSA Signature Orbit"
        >
          <OrbitLogo size={24} />
          <div style={{ display: "flex", alignItems: "baseline", gap: "7px" }}>
            <span style={{ fontSize: "13px", fontWeight: 700, letterSpacing: "0.18em" }}>
              SPACE
            </span>
            <span style={{ fontSize: "10.5px", color: "var(--text-muted)", letterSpacing: "0.06em" }}>
              ANSA
            </span>
          </div>
        </div>

        {/* Track Selector */}
        <div
          style={{
            display: "inline-flex",
            padding: "3px",
            borderRadius: "999px",
            backgroundColor: "var(--bg-canvas)",
            border: "1px solid var(--border-hairline)",
          }}
        >
          {(["c", "cpp", "rust", "fullstack", "rtl"] as SystemsLanguage[]).map((lang) => {
            const active = selectedLanguage === lang;
            return (
              <button
                key={lang}
                onClick={() => switchLanguage(lang)}
                style={{
                  padding: "5px 14px",
                  borderRadius: "999px",
                  border: "none",
                  backgroundColor: active ? "var(--bg-inverted)" : "transparent",
                  color: active ? "var(--ink-inverted)" : "var(--text-secondary)",
                  fontSize: "12px",
                  fontWeight: active ? 600 : 500,
                  cursor: "pointer",
                  transition: "all 140ms ease",
                }}
              >
                {LANGUAGE_META[lang].name}
              </button>
            );
          })}
        </div>

        {/* Clean Controls */}
        <div style={{ display: "flex", alignItems: "center", gap: "7px" }}>
          <button
            onClick={() => setVibeOpen(true)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "6px 11px",
              borderRadius: "999px",
              backgroundColor: "transparent",
              border: "1px solid var(--border-hairline)",
              color: "var(--text-secondary)",
              fontSize: "11.5px",
              cursor: "pointer",
            }}
          >
            <Repeat size={12} />
            <span>Vibe Bridge</span>
          </button>

          <button
            onClick={() => setExtOpen(true)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "6px 11px",
              borderRadius: "999px",
              backgroundColor: "transparent",
              border: "1px solid var(--border-hairline)",
              color: "var(--text-secondary)",
              fontSize: "11.5px",
              cursor: "pointer",
            }}
          >
            <Blocks size={12} />
            <span>Extensions</span>
          </button>

          <button
            onClick={() => setSettingsOpen(true)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "6px 11px",
              borderRadius: "999px",
              backgroundColor: "transparent",
              border: "1px solid var(--border-hairline)",
              color: "var(--text-secondary)",
              fontSize: "11.5px",
              cursor: "pointer",
            }}
          >
            <SlidersHorizontal size={12} />
            <span>{persona === "student" ? "Student" : "Employee"}</span>
          </button>

          <button
            onClick={() => setTheme((t) => (t === "noir" ? "lunar" : "noir"))}
            title="Switch Cosmic Noir / Lunar Light theme"
            style={{
              width: "30px",
              height: "30px",
              borderRadius: "999px",
              border: "1px solid var(--border-hairline)",
              backgroundColor: "transparent",
              color: "var(--text-secondary)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            {theme === "noir" ? <Sun size={13} /> : <Moon size={13} />}
          </button>

          <button
            onClick={runVerify}
            style={{
              padding: "6px 15px",
              borderRadius: "999px",
              border: "none",
              backgroundColor: "var(--bg-inverted)",
              color: "var(--ink-inverted)",
              fontSize: "12px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Verify
          </button>
        </div>
      </header>

      {/* 2-Pane Split */}
      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <main style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          <div
            style={{
              height: "46px",
              padding: "0 20px",
              borderBottom: "1px solid var(--border-hairline)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <select
                value={activeFile.id}
                onChange={(e) => selectFile(e.target.value)}
                className="mono"
                style={{
                  backgroundColor: "transparent",
                  border: "none",
                  outline: "none",
                  fontSize: "12.5px",
                  color: "var(--text-primary)",
                  cursor: "pointer",
                }}
              >
                {files.map((f) => (
                  <option
                    key={f.id}
                    value={f.id}
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {f.path}
                  </option>
                ))}
              </select>

              <button
                onClick={createNewFile}
                title="New file"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "24px",
                  height: "24px",
                  borderRadius: "6px",
                  border: "1px solid var(--border-hairline)",
                  backgroundColor: "transparent",
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                }}
              >
                <Plus size={13} />
              </button>

              <button
                onClick={resetWorkspace}
                title="Reset workspace to starter files"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "24px",
                  height: "24px",
                  borderRadius: "6px",
                  border: "1px solid var(--border-hairline)",
                  backgroundColor: "transparent",
                  color: "var(--text-muted)",
                  cursor: "pointer",
                }}
              >
                <RotateCcw size={12} />
              </button>
            </div>

            {verifyBanner && (
              <span className="mono" style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
                {verifyBanner}
              </span>
            )}
          </div>

          <CodeEditor
            code={activeFile.content}
            language={activeFile.language}
            diagnostics={analysis.diagnostics}
            activeLine={activeLine}
            onChange={updateActiveCode}
            onSelectLine={setActiveLine}
          />

          {/* Collapsible Static Review Strip */}
          <div style={{ borderTop: "1px solid var(--border-hairline)", backgroundColor: "var(--bg-surface)" }}>
            <div
              onClick={() => setDrawerOpen((v) => !v)}
              style={{
                height: "38px",
                padding: "0 20px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                cursor: "pointer",
                fontSize: "12px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                <span
                  style={{
                    width: "7px",
                    height: "7px",
                    borderRadius: "50%",
                    backgroundColor:
                      analysis.diagnostics.length === 0
                        ? "transparent"
                        : "var(--text-primary)",
                    border: "1.5px solid var(--text-primary)",
                  }}
                />
                <span style={{ color: "var(--text-secondary)" }}>
                  {activeFile.language === "rtl" && rtlReport
                    ? `RTL Static Review · ${rtlReport.staticLintClean ? "Static lint OK (EDA required)" : "Static warnings"}`
                    : analysis.diagnostics.length === 0
                    ? "Static checks clean"
                    : `${analysis.diagnostics.length} static findings`}
                </span>
                <span className="mono" style={{ color: "var(--text-muted)", fontSize: "11px" }}>
                  Static Score {analysis.safetyScore}/100
                </span>
              </div>
              <span style={{ color: "var(--text-muted)", display: "flex", alignItems: "center" }}>
                {drawerOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
              </span>
            </div>

            {drawerOpen && (
              <div
                style={{
                  maxHeight: "195px",
                  overflowY: "auto",
                  padding: "10px 20px 14px",
                  borderTop: "1px solid var(--border-hairline)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                }}
              >
                {activeFile.language === "rtl" && rtlReport && (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: "6px", marginBottom: "6px" }}>
                    {rtlReport.stages.map((st) => (
                      <div
                        key={st.stage}
                        title={st.detail}
                        style={{
                          padding: "7px 8px",
                          borderRadius: "7px",
                          backgroundColor: "var(--bg-canvas)",
                          border: "1px solid var(--border-hairline)",
                          fontSize: "10.5px",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>
                          <span>{st.stage.split(".")[1]}</span>
                          <span className="mono" style={{ fontSize: "9.5px", color: "var(--text-primary)" }}>
                            {st.status === "REQUIRES_EDA_TOOL" ? "EDA REQ" : st.status.replace("STATIC_", "")}
                          </span>
                        </div>
                        <div style={{ color: "var(--text-muted)", marginTop: "2px" }}>{st.tool}</div>
                      </div>
                    ))}
                  </div>
                )}

                {analysis.diagnostics.length === 0 ? (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "7px",
                      fontSize: "12px",
                      color: "var(--text-primary)",
                      padding: "4px 0",
                    }}
                  >
                    <Check size={14} /> All {LANGUAGE_META[activeFile.language].name} static rules passed.
                  </div>
                ) : (
                  analysis.diagnostics.map((d) => (
                    <div
                      key={d.id}
                      onClick={() => setActiveLine(d.line)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "12px",
                        padding: "7px 10px",
                        borderRadius: "8px",
                        backgroundColor: "var(--bg-canvas)",
                        border: "1px solid var(--border-hairline)",
                        cursor: "pointer",
                        fontSize: "12px",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
                        <span className="mono" style={{ color: "var(--text-muted)", fontSize: "11px" }}>
                          L{d.line}
                        </span>
                        <span style={{ color: "var(--text-primary)" }}>{d.message}</span>
                      </div>
                      {d.fix && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            applyQuickFix(d);
                          }}
                          style={{
                            flexShrink: 0,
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
                          Fix
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </main>

        <CopilotPane
          language={activeFile.language}
          filename={activeFile.name}
          persona={persona}
          route={route}
          turns={turns}
          isRunning={isCopilotRunning}
          ansaExpression={ansaExpression}
          compareMultiAi={compareMultiAi}
          onToggleCompare={() => setCompareMultiAi((v) => !v)}
          onSendPrompt={handleSendPrompt}
          onApplyPatch={handleApplyPatch}
        />
      </div>

      <RouteInspectorModal
        open={settingsOpen}
        language={selectedLanguage}
        persona={persona}
        taskProfile={taskProfile}
        deploymentPolicy={deploymentPolicy}
        standards={standards}
        route={route}
        llmSettings={llmSettings}
        onChangePersona={setPersona}
        onChangeProfile={setTaskProfile}
        onChangePolicy={setDeploymentPolicy}
        onChangeStandards={setStandards}
        onUpdateLlm={setLlmSettings}
        onClose={() => setSettingsOpen(false)}
      />

      <VibeBridgeModal
        open={vibeOpen}
        activeCode={activeFile.content}
        onClose={() => setVibeOpen(false)}
        onSendToCopilot={handleSendPrompt}
      />

      <ExtensionsModal
        open={extOpen}
        extensions={extensions}
        onToggleExtension={toggleExtension}
        onClose={() => setExtOpen(false)}
      />
    </div>
  );
}

export default App;
