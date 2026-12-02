import React, { useMemo, useRef } from "react";
import { highlightLine } from "../core/highlighter";
import type { DiagnosticItem, SystemsLanguage } from "../core/types";

interface CodeEditorProps {
  code: string;
  language: SystemsLanguage;
  diagnostics: DiagnosticItem[];
  activeLine: number | null;
  onChange: (nextCode: string) => void;
  onSelectLine: (line: number) => void;
}

export const CodeEditor: React.FC<CodeEditorProps> = ({
  code,
  language,
  diagnostics,
  activeLine,
  onChange,
  onSelectLine,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLDivElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  const lines = useMemo(() => code.split(/\r?\n/), [code]);

  const diagByLine = useMemo(() => {
    const map = new Map<number, DiagnosticItem[]>();
    for (const d of diagnostics) {
      const list = map.get(d.line) ?? [];
      list.push(d);
      map.set(d.line, list);
    }
    return map;
  }, [diagnostics]);

  const syncScroll = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const updated = code.slice(0, start) + "    " + code.slice(end);
      onChange(updated);
      requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = start + 4;
      });
    }
  };

  return (
    <div
      style={{
        position: "relative",
        display: "flex",
        flex: 1,
        minHeight: 0,
        backgroundColor: "var(--bg-canvas)",
        overflow: "hidden",
      }}
    >
      {/* Monochrome line gutter */}
      <div
        ref={gutterRef}
        style={{
          width: "54px",
          flexShrink: 0,
          overflow: "hidden",
          padding: "20px 0",
          userSelect: "none",
          fontFamily: "var(--font-mono)",
          fontSize: "12px",
          lineHeight: "24px",
        }}
      >
        {lines.map((_, idx) => {
          const ln = idx + 1;
          const lineDiags = diagByLine.get(ln);
          const hasDiag = Boolean(lineDiags && lineDiags.length > 0);
          const isErr = lineDiags?.some((d) => d.severity === "error");
          const isActive = activeLine === ln;

          return (
            <div
              key={ln}
              onClick={() => onSelectLine(ln)}
              title={lineDiags?.map((d) => d.message).join("\n")}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "flex-end",
                gap: "8px",
                paddingRight: "14px",
                height: "24px",
                cursor: "pointer",
                fontWeight: hasDiag || isActive ? 700 : 400,
                color: isActive || hasDiag ? "var(--text-primary)" : "var(--text-muted)",
              }}
            >
              {hasDiag && (
                <span
                  style={{
                    width: isErr ? "6px" : "5px",
                    height: isErr ? "6px" : "5px",
                    borderRadius: "50%",
                    backgroundColor: isErr ? "var(--text-primary)" : "transparent",
                    border: "1.5px solid var(--text-primary)",
                  }}
                />
              )}
              <span>{ln}</span>
            </div>
          );
        })}
      </div>

      {/* Code canvas */}
      <div style={{ position: "relative", flex: 1, minWidth: 0, overflow: "hidden" }}>
        <div
          ref={preRef}
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            padding: "20px 24px 20px 4px",
            margin: 0,
            overflow: "hidden",
            pointerEvents: "none",
            fontFamily: "var(--font-mono)",
            fontSize: "13px",
            lineHeight: "24px",
            whiteSpace: "pre",
          }}
        >
          {lines.map((line, idx) => {
            const ln = idx + 1;
            const lineDiags = diagByLine.get(ln);
            const hasDiag = Boolean(lineDiags && lineDiags.length > 0);
            const isActive = activeLine === ln;

            return (
              <div
                key={ln}
                style={{
                  height: "24px",
                  backgroundColor: hasDiag
                    ? "var(--bg-elevated)"
                    : isActive
                    ? "var(--bg-hover)"
                    : "transparent",
                }}
                dangerouslySetInnerHTML={{ __html: highlightLine(line, language) }}
              />
            );
          })}
        </div>

        <textarea
          ref={textareaRef}
          value={code}
          onChange={(e) => onChange(e.target.value)}
          onScroll={syncScroll}
          onKeyDown={handleKeyDown}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            padding: "20px 24px 20px 4px",
            margin: 0,
            border: "none",
            outline: "none",
            resize: "none",
            background: "transparent",
            color: "transparent",
            caretColor: "var(--text-primary)",
            fontFamily: "var(--font-mono)",
            fontSize: "13px",
            lineHeight: "24px",
            whiteSpace: "pre",
            overflow: "auto",
            tabSize: 4,
          }}
        />
      </div>
    </div>
  );
};
