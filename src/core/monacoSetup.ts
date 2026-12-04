import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import type { editor as MonacoEditor } from "monaco-editor";
import editorWorker from "monaco-editor/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/language/json/json.worker?worker";
import tsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import type { DiagnosticItem, LspDiagnostic } from "./types";

export type DiagnosticFinding = DiagnosticItem;

export const SPACE_LANGUAGE_MAP: Record<string, string> = {
  c: "c",
  cpp: "cpp",
  rust: "rust",
  fullstack: "typescript",
  typescript: "typescript",
  javascript: "javascript",
  rtl: "systemverilog",
  systemverilog: "systemverilog",
  verilog: "systemverilog",
  urdf: "xml",
  xml: "xml",
  json: "json",
  yaml: "yaml",
  markdown: "markdown",
  kicad_sch: "plaintext",
  kicad_pcb: "plaintext",
  spice: "plaintext",
  plaintext: "plaintext",
};

let monacoConfigured = false;

export function getMonacoLanguage(language: string, filePath?: string): string {
  if (filePath) {
    const lower = filePath.toLowerCase();
    if (lower.endsWith(".c") || lower.endsWith(".h")) return "c";
    if (
      lower.endsWith(".cpp") ||
      lower.endsWith(".cc") ||
      lower.endsWith(".cxx") ||
      lower.endsWith(".hpp") ||
      lower.endsWith(".hh")
    ) {
      return "cpp";
    }
    if (lower.endsWith(".rs")) return "rust";
    if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return "typescript";
    if (lower.endsWith(".js") || lower.endsWith(".jsx") || lower.endsWith(".mjs")) {
      return "javascript";
    }
    if (
      lower.endsWith(".sv") ||
      lower.endsWith(".svh") ||
      lower.endsWith(".v") ||
      lower.endsWith(".vh")
    ) {
      return "systemverilog";
    }
    if (lower.endsWith(".urdf") || lower.endsWith(".xacro") || lower.endsWith(".xml")) {
      return "xml";
    }
    if (lower.endsWith(".json")) return "json";
    if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "yaml";
    if (lower.endsWith(".md")) return "markdown";
    if (
      lower.endsWith(".kicad_sch") ||
      lower.endsWith(".kicad_pcb") ||
      lower.endsWith(".sp") ||
      lower.endsWith(".cir") ||
      lower.endsWith(".txt")
    ) {
      return "plaintext";
    }
  }

  return SPACE_LANGUAGE_MAP[language.toLowerCase()] ?? "plaintext";
}

export function registerSpaceThemes(monacoInstance: typeof monaco = monaco): void {
  monacoInstance.editor.defineTheme("space-noir", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "", foreground: "f1f5f9", background: "0d1017" },
      { token: "keyword", foreground: "7dd3fc", fontStyle: "bold" },
      { token: "type", foreground: "c4b5fd" },
      { token: "string", foreground: "86efac" },
      { token: "number", foreground: "fcd34d" },
      { token: "comment", foreground: "64748b", fontStyle: "italic" },
      { token: "delimiter", foreground: "94a3b8" },
      { token: "identifier", foreground: "f1f5f9" },
      { token: "preprocessor", foreground: "f472b6" },
    ],
    colors: {
      "editor.background": "#0d1017",
      "editor.foreground": "#f1f5f9",
      "editorLineNumber.foreground": "#64748b",
      "editorLineNumber.activeForeground": "#f1f5f9",
      "editor.lineHighlightBackground": "#171c28",
      "editor.selectionBackground": "#263248",
      "editor.inactiveSelectionBackground": "#1a2232",
      "editorCursor.foreground": "#38bdf8",
      "editorWidget.background": "#11141c",
      "editorWidget.border": "#2a3142",
      "editorGutter.background": "#0d1017",
      "diffEditor.insertedTextBackground": "#22c55e22",
      "diffEditor.removedTextBackground": "#ef444422",
    },
  });

  monacoInstance.editor.defineTheme("space-lunar", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "", foreground: "09090b", background: "f6f6f7" },
      { token: "keyword", foreground: "09090b", fontStyle: "bold" },
      { token: "type", foreground: "27272a" },
      { token: "string", foreground: "52525b" },
      { token: "number", foreground: "3f3f46" },
      { token: "comment", foreground: "a1a1aa", fontStyle: "italic" },
      { token: "delimiter", foreground: "52525b" },
      { token: "identifier", foreground: "18181b" },
      { token: "preprocessor", foreground: "71717a" },
    ],
    colors: {
      "editor.background": "#f6f6f7",
      "editor.foreground": "#09090b",
      "editorLineNumber.foreground": "#71717a",
      "editorLineNumber.activeForeground": "#09090b",
      "editor.lineHighlightBackground": "#ededef",
      "editor.selectionBackground": "#e4e4e7",
      "editor.inactiveSelectionBackground": "#ededef",
      "editorCursor.foreground": "#09090b",
      "editorWidget.background": "#ffffff",
      "editorWidget.border": "#d4d4d8",
      "editorGutter.background": "#f6f6f7",
      "diffEditor.insertedTextBackground": "#09090b16",
      "diffEditor.removedTextBackground": "#09090b0e",
    },
  });
}

export function registerSystemVerilogLanguage(monacoInstance: typeof monaco = monaco): void {
  const exists = monacoInstance.languages
    .getLanguages()
    .some((lang) => lang.id === "systemverilog");

  if (!exists) {
    monacoInstance.languages.register({
      id: "systemverilog",
      extensions: [".sv", ".svh", ".v", ".vh"],
      aliases: ["SystemVerilog", "Verilog", "rtl"],
    });
  }

  monacoInstance.languages.setLanguageConfiguration("systemverilog", {
    comments: {
      lineComment: "//",
      blockComment: ["/*", "*/"],
    },
    brackets: [
      ["{", "}"],
      ["[", "]"],
      ["(", ")"],
      ["begin", "end"],
    ],
    autoClosingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"' },
    ],
  });

  monacoInstance.languages.setMonarchTokensProvider("systemverilog", {
    defaultToken: "",
    tokenPostfix: ".sv",
    keywords: [
      "module",
      "endmodule",
      "input",
      "output",
      "inout",
      "ref",
      "parameter",
      "localparam",
      "always",
      "always_ff",
      "always_comb",
      "always_latch",
      "initial",
      "assign",
      "begin",
      "end",
      "if",
      "else",
      "case",
      "casex",
      "casez",
      "endcase",
      "default",
      "for",
      "while",
      "generate",
      "endgenerate",
      "genvar",
      "posedge",
      "negedge",
      "or",
      "and",
      "typedef",
      "struct",
      "packed",
      "enum",
      "union",
      "interface",
      "endinterface",
      "modport",
      "package",
      "endpackage",
      "import",
      "export",
      "function",
      "endfunction",
      "task",
      "endtask",
      "return",
      "assert",
      "property",
      "endproperty",
      "sequence",
      "endsequence",
      "unique",
      "priority",
    ],
    typeKeywords: [
      "logic",
      "bit",
      "byte",
      "shortint",
      "int",
      "longint",
      "integer",
      "wire",
      "reg",
      "tri",
      "signed",
      "unsigned",
      "void",
      "string",
      "real",
      "time",
    ],
    operators: [
      "<=",
      ">=",
      "==",
      "!=",
      "===",
      "!==",
      "&&",
      "||",
      "<<",
      ">>",
      "<<<",
      ">>>",
      "=",
      "+",
      "-",
      "*",
      "/",
      "%",
      "&",
      "|",
      "^",
      "~",
      "!",
      "?",
      ":",
    ],
    symbols: /[=><!~?:&|+\-*/^%]+/,
    tokenizer: {
      root: [
        [/`[a-zA-Z_]\w*/, "preprocessor"],
        [/\$[a-zA-Z_]\w*/, "keyword"],
        [
          /[a-zA-Z_]\w*/,
          {
            cases: {
              "@keywords": "keyword",
              "@typeKeywords": "type",
              "@default": "identifier",
            },
          },
        ],
        { include: "@whitespace" },
        [/\d*'[bdhoBDHO][0-9a-fA-FxXzZ_?]+/, "number"],
        [/\d+/, "number"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/[{}()[\]]/, "delimiter"],
        [/@symbols/, "delimiter"],
      ],
      whitespace: [
        [/[ \t\r\n]+/, "white"],
        [/\/\*/, "comment", "@comment"],
        [/\/\/.*$/, "comment"],
      ],
      comment: [
        [/[^/*]+/, "comment"],
        [/\*\//, "comment", "@pop"],
        [/[/*]/, "comment"],
      ],
    },
  });
}

export function ensureMonacoConfigured(): typeof monaco {
  if (monacoConfigured) {
    return monaco;
  }

  if (typeof self !== "undefined") {
    const globalSelf = self as unknown as {
      MonacoEnvironment?: {
        getWorker: (_moduleId: string, label: string) => Worker;
      };
    };

    if (!globalSelf.MonacoEnvironment) {
      globalSelf.MonacoEnvironment = {
        getWorker(_moduleId: string, label: string) {
          if (label === "json") {
            return new jsonWorker();
          }
          if (label === "typescript" || label === "javascript") {
            return new tsWorker();
          }
          return new editorWorker();
        },
      };
    }
  }

  loader.config({ monaco });
  registerSpaceThemes(monaco);
  registerSystemVerilogLanguage(monaco);
  monacoConfigured = true;
  return monaco;
}

function mapStaticSeverity(
  severity: DiagnosticItem["severity"],
  monacoInstance: typeof monaco
): monaco.MarkerSeverity {
  if (severity === "error") return monacoInstance.MarkerSeverity.Error;
  if (severity === "warning") return monacoInstance.MarkerSeverity.Warning;
  return monacoInstance.MarkerSeverity.Info;
}

function mapLspSeverity(
  severity: number,
  monacoInstance: typeof monaco
): monaco.MarkerSeverity {
  switch (severity) {
    case 1:
      return monacoInstance.MarkerSeverity.Error;
    case 2:
      return monacoInstance.MarkerSeverity.Warning;
    case 3:
      return monacoInstance.MarkerSeverity.Info;
    default:
      return monacoInstance.MarkerSeverity.Hint;
  }
}

export function diagnosticsToMonacoMarkers(
  diagnostics: DiagnosticItem[],
  lspDiagnostics: LspDiagnostic[] = [],
  monacoInstance: typeof monaco = monaco
): MonacoEditor.IMarkerData[] {
  const staticMarkers: MonacoEditor.IMarkerData[] = diagnostics.map((d) => {
    const startLine = Math.max(1, d.line || 1);
    const startCol = Math.max(1, d.column || 1);
    return {
      severity: mapStaticSeverity(d.severity, monacoInstance),
      startLineNumber: startLine,
      startColumn: startCol,
      endLineNumber: startLine,
      endColumn: startCol + 16,
      message: `${d.message}${d.suggestion ? ` — ${d.suggestion}` : ""}`,
      source: d.standard || "SPACE Static",
      code: d.ruleId,
    };
  });

  const lspMarkers: MonacoEditor.IMarkerData[] = lspDiagnostics.map((d) => {
    const startLine = Math.max(1, (d.range?.start?.line ?? 0) + 1);
    const startCol = Math.max(1, (d.range?.start?.character ?? 0) + 1);
    const endLine = Math.max(startLine, (d.range?.end?.line ?? d.range?.start?.line ?? 0) + 1);
    const endCol = Math.max(
      endLine === startLine ? startCol + 1 : 1,
      (d.range?.end?.character ?? 0) + 1
    );
    return {
      severity: mapLspSeverity(d.severity, monacoInstance),
      startLineNumber: startLine,
      startColumn: startCol,
      endLineNumber: endLine,
      endColumn: endCol,
      message: d.message,
      source: d.source || "LSP",
      code: d.code,
    };
  });

  return [...staticMarkers, ...lspMarkers];
}
