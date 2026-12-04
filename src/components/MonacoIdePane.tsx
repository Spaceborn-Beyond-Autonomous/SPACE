import React, { Component, useEffect, useMemo, useRef, useState } from "react";
import Editor, { DiffEditor, type OnMount } from "@monaco-editor/react";
import type * as monacoType from "monaco-editor";
import {
  Check,
  ChevronRight,
  Code2,
  GitCompare,
  Save,
  X,
} from "lucide-react";
import {
  diagnosticsToMonacoMarkers,
  ensureMonacoConfigured,
  getMonacoLanguage,
  registerSpaceThemes,
  registerSystemVerilogLanguage,
} from "../core/monacoSetup";

if (typeof window !== "undefined") {
  try {
    ensureMonacoConfigured();
  } catch {
    // Handled by MonacoIdePane fallback state
  }
}
import type { DiagnosticItem, LspDiagnostic, WorkspaceFile } from "../core/types";

export interface MonacoIdePaneProps {
  files: WorkspaceFile[];
  openFileIds?: string[];
  activeFileId: string;
  theme: "noir" | "lunar";
  diagnostics: DiagnosticItem[];
  lspDiagnostics?: LspDiagnostic[];
  activeLine: number | null;
  compareSource?: string | null;
  compareLabel?: string;
  onSelectFile: (fileId: string) => void;
  onCloseTab?: (fileId: string) => void;
  onChangeCode: (nextCode: string, fileId?: string) => void;
  onSelectLine?: (line: number) => void;
  onSaveFile?: (fileId: string) => void;
  onApplyProposedPatch?: () => void;
  onDismissCompare?: () => void;
}

interface ErrorBoundaryProps {
  onError: () => void;
  fallback: React.ReactNode;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class MonacoErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(): void {
    this.props.onError();
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

export const MonacoIdePane: React.FC<MonacoIdePaneProps> = ({
  files,
  openFileIds,
  activeFileId,
  theme,
  diagnostics,
  lspDiagnostics = [],
  activeLine,
  compareSource,
  compareLabel,
  onSelectFile,
  onCloseTab,
  onChangeCode,
  onSelectLine,
  onSaveFile,
  onApplyProposedPatch,
  onDismissCompare,
}) => {
  const [internalOpenIds, setInternalOpenIds] = useState<string[]>(() =>
    files.map((f) => f.id)
  );
  const [diffMode, setDiffMode] = useState(false);
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({
    line: 1,
    col: 1,
  });
  const [monacoFailed, setMonacoFailed] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    return false;
  });
  const [savedBaselines, setSavedBaselines] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const f of files) {
      initial[f.id] = f.content;
    }
    return initial;
  });

  const editorRef = useRef<monacoType.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof monacoType | null>(null);
  const cursorDisposableRef = useRef<monacoType.IDisposable | null>(null);
  const diffContentDisposableRef = useRef<monacoType.IDisposable | null>(null);

  useEffect(() => {
    try {
      monacoRef.current = ensureMonacoConfigured();
    } catch {
      setMonacoFailed(true);
    }
  }, []);

  // Keep internal open tabs synchronized when files are added/removed or activeFileId changes
  useEffect(() => {
    const validIds = new Set(files.map((f) => f.id));
    setInternalOpenIds((prev) => {
      const filtered = prev.filter((id) => validIds.has(id));
      if (activeFileId && validIds.has(activeFileId) && !filtered.includes(activeFileId)) {
        filtered.push(activeFileId);
      }
      if (filtered.length === 0 && files.length > 0) {
        return [files[0].id];
      }
      return filtered;
    });

    setSavedBaselines((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const f of files) {
        if (next[f.id] === undefined) {
          next[f.id] = f.content;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [files, activeFileId]);

  // Auto-open diff view if an external compareSource (e.g., ANSA proposed patch) arrives
  useEffect(() => {
    if (typeof compareSource === "string") {
      setDiffMode(true);
    }
  }, [compareSource]);

  const effectiveOpenIds = openFileIds ?? internalOpenIds;
  const openTabs = useMemo(
    () =>
      effectiveOpenIds
        .map((id) => files.find((f) => f.id === id))
        .filter((f): f is WorkspaceFile => Boolean(f)),
    [effectiveOpenIds, files]
  );

  const activeFile = useMemo(
    () => files.find((f) => f.id === activeFileId) ?? files[0],
    [files, activeFileId]
  );

  const monacoLanguage = useMemo(
    () => getMonacoLanguage(activeFile.language, activeFile.path),
    [activeFile.language, activeFile.path]
  );

  const monacoTheme = theme === "lunar" ? "space-lunar" : "space-noir";

  const breadcrumbs = useMemo(
    () => activeFile.path.split("/").filter(Boolean),
    [activeFile.path]
  );

  const baselineContent =
    typeof compareSource === "string"
      ? compareSource
      : savedBaselines[activeFile.id] ?? activeFile.content;

  const baselineTitle =
    typeof compareSource === "string"
      ? compareLabel || "ANSA Proposed Patch"
      : "Saved Snapshot";

  // Sync diagnostics + LSP markers to Monaco model
  useEffect(() => {
    const monacoInstance = monacoRef.current;
    const ed = editorRef.current;
    if (!monacoInstance || !ed) return;
    const model = ed.getModel();
    if (!model) return;

    const markers = diagnosticsToMonacoMarkers(
      diagnostics,
      lspDiagnostics,
      monacoInstance
    );
    monacoInstance.editor.setModelMarkers(model, "space-diagnostics", markers);
  }, [diagnostics, lspDiagnostics, activeFile.id, activeFile.content]);

  // Jump to requested activeLine
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !activeLine || activeLine < 1) return;
    ed.revealLineInCenter(activeLine);
    ed.setPosition({ lineNumber: activeLine, column: 1 });
    setCursorPos({ line: activeLine, col: 1 });
  }, [activeLine]);

  const handleSave = () => {
    setSavedBaselines((prev) => ({
      ...prev,
      [activeFile.id]: activeFile.content,
    }));
    onSaveFile?.(activeFile.id);
  };

  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;

  const activeFileIdRef = useRef(activeFile.id);
  activeFileIdRef.current = activeFile.id;

  const onChangeCodeRef = useRef(onChangeCode);
  onChangeCodeRef.current = onChangeCode;

  const onSelectLineRef = useRef(onSelectLine);
  onSelectLineRef.current = onSelectLine;

  useEffect(() => {
    if (diffMode || monacoFailed) {
      cursorDisposableRef.current?.dispose();
      cursorDisposableRef.current = null;
    }
    if (!diffMode || monacoFailed) {
      diffContentDisposableRef.current?.dispose();
      diffContentDisposableRef.current = null;
    }
  }, [diffMode, monacoFailed]);

  useEffect(() => {
    return () => {
      cursorDisposableRef.current?.dispose();
      cursorDisposableRef.current = null;
      diffContentDisposableRef.current?.dispose();
      diffContentDisposableRef.current = null;
    };
  }, []);

  const handleCloseTab = (fileId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (onCloseTab) {
      onCloseTab(fileId);
      return;
    }
    setInternalOpenIds((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((id) => id !== fileId);
      if (fileId === activeFile.id && next.length > 0) {
        onSelectFile(next[next.length - 1]);
      }
      return next;
    });
  };

  const handleEditorMount: OnMount = (editor, monacoInstance) => {
    editorRef.current = editor;
    monacoRef.current = monacoInstance;
    registerSpaceThemes(monacoInstance);
    registerSystemVerilogLanguage(monacoInstance);
    monacoInstance.editor.setTheme(monacoTheme);

    cursorDisposableRef.current?.dispose();
    cursorDisposableRef.current = editor.onDidChangeCursorPosition((ev) => {
      setCursorPos({
        line: ev.position.lineNumber,
        col: ev.position.column,
      });
      onSelectLineRef.current?.(ev.position.lineNumber);
    });

    editor.addCommand(
      monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyS,
      () => {
        handleSaveRef.current();
      }
    );

    const model = editor.getModel();
    if (model) {
      const markers = diagnosticsToMonacoMarkers(
        diagnostics,
        lspDiagnostics,
        monacoInstance
      );
      monacoInstance.editor.setModelMarkers(model, "space-diagnostics", markers);
    }
  };

  const handleFallbackKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      handleSave();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const updated =
        activeFile.content.slice(0, start) +
        "    " +
        activeFile.content.slice(end);
      onChangeCode(updated, activeFile.id);
      requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = start + 4;
      });
    }
  };

  const updateFallbackCursor = (ta: HTMLTextAreaElement) => {
    const pos = ta.selectionStart || 0;
    const before = ta.value.slice(0, pos);
    const lines = before.split(/\r?\n/);
    const line = lines.length;
    const col = (lines[lines.length - 1]?.length ?? 0) + 1;
    setCursorPos({ line, col });
    onSelectLine?.(line);
  };

  const renderFallbackEditor = () => {
    const lines = activeFile.content.split(/\r?\n/);
    if (diffMode) {
      const origLines = baselineContent.split(/\r?\n/);
      return (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: "1px",
            backgroundColor: "var(--border-hairline)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              backgroundColor: "var(--bg-canvas)",
              minHeight: 0,
              overflow: "auto",
              padding: "12px 16px",
            }}
          >
            <div
              className="mono"
              style={{
                fontSize: "10.5px",
                color: "var(--text-muted)",
                marginBottom: "8px",
              }}
            >
              ORIGINAL ({baselineTitle})
            </div>
            <pre
              className="mono"
              style={{
                margin: 0,
                fontSize: "12.5px",
                lineHeight: "20px",
                color: "var(--text-secondary)",
                whiteSpace: "pre-wrap",
              }}
            >
              {origLines.join("\n")}
            </pre>
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              backgroundColor: "var(--bg-canvas)",
              minHeight: 0,
              overflow: "auto",
              padding: "12px 16px",
            }}
          >
            <div
              className="mono"
              style={{
                fontSize: "10.5px",
                color: "var(--text-muted)",
                marginBottom: "8px",
              }}
            >
              MODIFIED ({activeFile.path})
            </div>
            <textarea
              aria-label={`Code editor for ${activeFile.path}`}
              value={activeFile.content}
              onChange={(e) => onChangeCode(e.target.value, activeFile.id)}
              onKeyDown={handleFallbackKeyDown}
              onClick={(e) => updateFallbackCursor(e.currentTarget)}
              onKeyUp={(e) => updateFallbackCursor(e.currentTarget)}
              spellCheck={false}
              className="mono"
              style={{
                flex: 1,
                width: "100%",
                minHeight: "220px",
                border: "none",
                outline: "none",
                resize: "none",
                backgroundColor: "transparent",
                color: "var(--text-primary)",
                fontSize: "12.5px",
                lineHeight: "20px",
              }}
            />
          </div>
        </div>
      );
    }

    return (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          backgroundColor: "var(--bg-canvas)",
          overflow: "hidden",
        }}
      >
        <div
          aria-hidden="true"
          className="mono"
          style={{
            width: "48px",
            padding: "14px 8px 14px 0",
            textAlign: "right",
            fontSize: "12px",
            lineHeight: "22px",
            color: "var(--text-muted)",
            borderRight: "1px solid var(--border-hairline)",
            userSelect: "none",
            overflow: "hidden",
          }}
        >
          {lines.map((_, i) => (
            <div key={i}>{i + 1}</div>
          ))}
        </div>
        <textarea
          aria-label={`Accessible fallback editor for ${activeFile.path}`}
          value={activeFile.content}
          onChange={(e) => onChangeCode(e.target.value, activeFile.id)}
          onKeyDown={handleFallbackKeyDown}
          onClick={(e) => updateFallbackCursor(e.currentTarget)}
          onKeyUp={(e) => updateFallbackCursor(e.currentTarget)}
          spellCheck={false}
          className="mono"
          style={{
            flex: 1,
            width: "100%",
            height: "100%",
            padding: "14px 18px",
            border: "none",
            outline: "none",
            resize: "none",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-primary)",
            fontSize: "13px",
            lineHeight: "22px",
            tabSize: 4,
          }}
        />
      </div>
    );
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        backgroundColor: "var(--bg-canvas)",
      }}
    >
      {/* Multi-file Open Tabs Bar */}
      <div
        role="tablist"
        aria-label="Open files"
        style={{
          display: "flex",
          alignItems: "center",
          gap: "2px",
          height: "36px",
          padding: "0 10px",
          backgroundColor: "var(--bg-surface)",
          borderBottom: "1px solid var(--border-hairline)",
          overflowX: "auto",
          flexShrink: 0,
        }}
      >
        {openTabs.map((tab) => {
          const isActive = tab.id === activeFile.id;
          return (
            <div
              key={tab.id}
              role="tab"
              tabIndex={0}
              aria-selected={isActive}
              onClick={() => onSelectFile(tab.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectFile(tab.id);
                }
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "7px",
                height: "28px",
                padding: "0 10px",
                borderRadius: "6px",
                cursor: "pointer",
                fontSize: "11.5px",
                flexShrink: 0,
                backgroundColor: isActive ? "var(--bg-elevated)" : "transparent",
                color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
                border: isActive
                  ? "1px solid var(--border-active)"
                  : "1px solid transparent",
              }}
            >
              <span className="mono" style={{ fontWeight: isActive ? 600 : 400 }}>
                {tab.name}
              </span>
              {tab.isModified && (
                <span
                  title="Unsaved changes"
                  style={{
                    fontSize: "12px",
                    fontWeight: 700,
                    color: "var(--text-primary)",
                  }}
                >
                  *
                </span>
              )}
              {openTabs.length > 1 && (
                <button
                  type="button"
                  aria-label={`Close ${tab.name}`}
                  onClick={(e) => handleCloseTab(tab.id, e)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: "16px",
                    height: "16px",
                    borderRadius: "4px",
                    border: "none",
                    background: "transparent",
                    color: "var(--text-muted)",
                    cursor: "pointer",
                    padding: 0,
                  }}
                >
                  <X size={11} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Breadcrumb + Toolbar + Cursor Status */}
      <div
        style={{
          height: "32px",
          padding: "0 14px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          borderBottom: "1px solid var(--border-hairline)",
          backgroundColor: "var(--bg-canvas)",
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "4px",
            minWidth: 0,
            overflow: "hidden",
          }}
        >
          {breadcrumbs.map((seg, idx) => (
            <React.Fragment key={`${seg}-${idx}`}>
              {idx > 0 && (
                <ChevronRight
                  size={12}
                  style={{ color: "var(--text-muted)", flexShrink: 0 }}
                />
              )}
              <span
                className="mono"
                style={{
                  fontSize: "11px",
                  color:
                    idx === breadcrumbs.length - 1
                      ? "var(--text-primary)"
                      : "var(--text-muted)",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {seg}
              </span>
            </React.Fragment>
          ))}
          <span
            className="mono"
            style={{
              marginLeft: "8px",
              fontSize: "10px",
              padding: "1px 6px",
              borderRadius: "999px",
              border: "1px solid var(--border-hairline)",
              color: "var(--text-muted)",
              textTransform: "uppercase",
            }}
          >
            {monacoLanguage}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
          {typeof compareSource === "string" && onApplyProposedPatch && (
            <button
              type="button"
              onClick={onApplyProposedPatch}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                padding: "2px 8px",
                borderRadius: "999px",
                border: "none",
                backgroundColor: "var(--bg-inverted)",
                color: "var(--ink-inverted)",
                fontSize: "10.5px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              <Check size={11} />
              <span>Accept Patch</span>
            </button>
          )}

          {typeof compareSource === "string" && onDismissCompare && (
            <button
              type="button"
              onClick={() => {
                setDiffMode(false);
                onDismissCompare();
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                padding: "2px 8px",
                borderRadius: "999px",
                border: "1px solid var(--border-hairline)",
                backgroundColor: "transparent",
                color: "var(--text-secondary)",
                fontSize: "10.5px",
                cursor: "pointer",
              }}
            >
              <X size={11} />
              <span>Dismiss</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setDiffMode((v) => !v)}
            title={`Toggle split diff (${baselineTitle})`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              padding: "2px 8px",
              borderRadius: "6px",
              border: diffMode
                ? "1px solid var(--border-active)"
                : "1px solid var(--border-hairline)",
              backgroundColor: diffMode ? "var(--bg-elevated)" : "transparent",
              color: diffMode ? "var(--text-primary)" : "var(--text-secondary)",
              fontSize: "10.5px",
              cursor: "pointer",
            }}
          >
            <GitCompare size={11} />
            <span>{diffMode ? `Diff: ${baselineTitle}` : "Split Diff"}</span>
          </button>

          <button
            type="button"
            onClick={handleSave}
            title="Save snapshot baseline (Ctrl/Cmd+S)"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              padding: "2px 8px",
              borderRadius: "6px",
              border: "1px solid var(--border-hairline)",
              backgroundColor: "transparent",
              color: "var(--text-secondary)",
              fontSize: "10.5px",
              cursor: "pointer",
            }}
          >
            <Save size={11} />
            <span>Save</span>
          </button>

          <button
            type="button"
            onClick={() => setMonacoFailed((v) => !v)}
            title="Toggle Monaco / Accessible Textarea Mode"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              padding: "2px 7px",
              borderRadius: "6px",
              border: "1px solid var(--border-hairline)",
              backgroundColor: "transparent",
              color: "var(--text-muted)",
              fontSize: "10px",
              cursor: "pointer",
            }}
          >
            <Code2 size={11} />
            <span>{monacoFailed ? "Fallback" : "Monaco"}</span>
          </button>

          <span
            className="mono"
            style={{ fontSize: "10.5px", color: "var(--text-muted)" }}
          >
            Ln {cursorPos.line}, Col {cursorPos.col}
          </span>
        </div>
      </div>

      {/* Editor Surface */}
      <div style={{ flex: 1, minHeight: 0, position: "relative", display: "flex" }}>
        {monacoFailed ? (
          renderFallbackEditor()
        ) : (
          <MonacoErrorBoundary
            onError={() => setMonacoFailed(true)}
            fallback={renderFallbackEditor()}
          >
            {diffMode ? (
              <DiffEditor
                key={activeFile.id}
                height="100%"
                width="100%"
                theme={monacoTheme}
                language={monacoLanguage}
                original={baselineContent}
                modified={activeFile.content}
                keepCurrentOriginalModel
                keepCurrentModifiedModel
                beforeMount={(monacoInstance) => {
                  registerSpaceThemes(monacoInstance);
                  registerSystemVerilogLanguage(monacoInstance);
                }}
                options={{
                  readOnly: false,
                  renderSideBySide: true,
                  minimap: { enabled: false },
                  fontSize: 13.5,
                  lineHeight: 22,
                  fontFamily:
                    '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                }}
                onMount={(diffEditor, monacoInstance) => {
                  registerSpaceThemes(monacoInstance);
                  monacoInstance.editor.setTheme(monacoTheme);
                  const modEditor = diffEditor.getModifiedEditor();
                  diffContentDisposableRef.current?.dispose();
                  diffContentDisposableRef.current = modEditor.onDidChangeModelContent(() => {
                    onChangeCodeRef.current(modEditor.getValue(), activeFileIdRef.current);
                  });
                }}
                loading={renderFallbackEditor()}
              />
            ) : (
              <Editor
                height="100%"
                width="100%"
                path={activeFile.path}
                theme={monacoTheme}
                language={monacoLanguage}
                value={activeFile.content}
                beforeMount={(monacoInstance) => {
                  registerSpaceThemes(monacoInstance);
                  registerSystemVerilogLanguage(monacoInstance);
                }}
                onChange={(val) => onChangeCode(val ?? "", activeFile.id)}
                onMount={handleEditorMount}
                options={{
                  minimap: { enabled: false },
                  fontSize: 13.5,
                  lineHeight: 22,
                  fontFamily:
                    '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
                  tabSize: 4,
                  insertSpaces: true,
                  smoothScrolling: true,
                  cursorBlinking: "smooth",
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                  padding: { top: 12, bottom: 12 },
                  renderWhitespace: "selection",
                }}
                loading={renderFallbackEditor()}
              />
            )}
          </MonacoErrorBoundary>
        )}
      </div>
    </div>
  );
};
