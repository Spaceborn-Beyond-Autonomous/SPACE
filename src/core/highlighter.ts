import type { SystemsLanguage } from "./types";

const KEYWORDS: Record<SystemsLanguage, Set<string>> = {
  c: new Set([
    "auto", "break", "case", "const", "continue", "default", "do", "else",
    "enum", "extern", "for", "goto", "if", "inline", "register", "restrict",
    "return", "sizeof", "static", "struct", "switch", "typedef", "union",
    "volatile", "while",
  ]),
  cpp: new Set([
    "alignas", "alignof", "auto", "break", "case", "catch", "class", "concept",
    "const", "consteval", "constexpr", "constinit", "continue", "co_await",
    "co_return", "co_yield", "decltype", "default", "delete", "do", "else",
    "enum", "explicit", "export", "extern", "false", "final", "for", "friend",
    "if", "inline", "mutable", "namespace", "new", "noexcept", "nullptr",
    "operator", "override", "private", "protected", "public", "requires",
    "return", "sizeof", "static", "static_cast", "reinterpret_cast",
    "const_cast", "struct", "switch", "template", "this", "throw", "true",
    "try", "typedef", "typename", "using", "virtual", "volatile", "while",
  ]),
  rust: new Set([
    "as", "async", "await", "break", "const", "continue", "crate", "dyn",
    "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in",
    "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return",
    "self", "Self", "static", "struct", "super", "trait", "true", "type",
    "unsafe", "use", "where", "while",
  ]),
  fullstack: new Set([
    "async", "await", "const", "export", "from", "function", "if", "else",
    "import", "interface", "let", "return", "try", "catch", "type", "throw",
    "true", "false", "null", "undefined", "new",
  ]),
  rtl: new Set([
    "module", "endmodule", "input", "output", "inout", "logic", "wire", "reg",
    "always_ff", "always_comb", "always", "posedge", "negedge", "begin", "end",
    "if", "else", "case", "endcase", "default", "parameter", "localparam", "assign",
  ]),
};

const TYPES = new Set([
  "void", "int", "char", "float", "double", "long", "short", "unsigned", "signed",
  "bool", "size_t", "ssize_t", "uint8_t", "uint16_t", "uint32_t", "uint64_t",
  "int8_t", "int16_t", "int32_t", "int64_t", "u8", "u16", "u32", "u64", "usize",
  "i8", "i16", "i32", "i64", "isize", "f32", "f64", "str", "String", "Result",
  "Option", "Vec", "Box", "Arc", "Mutex", "std", "core", "NULL", "Promise",
  "Response", "Request", "clk", "rst_n",
]);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function highlightLine(line: string, lang: SystemsLanguage): string {
  const trimmed = line.trimStart();
  if ((lang === "c" || lang === "cpp" || lang === "rtl") && (trimmed.startsWith("#") || trimmed.startsWith("`"))) {
    return `<span class="tok-prep">${escapeHtml(line)}</span>`;
  }
  if (trimmed.startsWith("//")) {
    return `<span class="tok-cmt">${escapeHtml(line)}</span>`;
  }

  const kw = KEYWORDS[lang];
  const tokenRegex =
    /(\/\/.*$|"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|\b\d+'[bhodBHOD][0-9a-fA-F_xzXZ]+|\b0x[0-9a-fA-F_]+|\b\d+(?:\.\d+)?(?:u|U|f|F|L|LL|u32|u64|usize|f32)?\b|\b[A-Za-z_]\w*!?)/g;

  let result = "";
  let lastIndex = 0;

  for (const match of line.matchAll(tokenRegex)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      result += escapeHtml(line.slice(lastIndex, idx));
    }
    const tok = match[0];
    if (tok.startsWith("//")) {
      result += `<span class="tok-cmt">${escapeHtml(tok)}</span>`;
    } else if (tok.startsWith('"') || tok.startsWith("'")) {
      result += `<span class="tok-str">${escapeHtml(tok)}</span>`;
    } else if (/^\d|^0x/.test(tok)) {
      result += `<span class="tok-num">${escapeHtml(tok)}</span>`;
    } else if (tok === "unsafe") {
      result += `<span class="tok-unsafe">${escapeHtml(tok)}</span>`;
    } else if (tok.endsWith("!") && lang === "rust") {
      result += `<span class="tok-macro">${escapeHtml(tok)}</span>`;
    } else if (kw.has(tok)) {
      result += `<span class="tok-kw">${escapeHtml(tok)}</span>`;
    } else if (TYPES.has(tok)) {
      result += `<span class="tok-type">${escapeHtml(tok)}</span>`;
    } else {
      result += escapeHtml(tok);
    }
    lastIndex = idx + tok.length;
  }

  if (lastIndex < line.length) {
    result += escapeHtml(line.slice(lastIndex));
  }
  return result || "&nbsp;";
}
