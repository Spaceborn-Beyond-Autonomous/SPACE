import type {
  AnalysisSummary,
  DiagnosticItem,
  StandardsConfig,
  SystemsLanguage,
} from "./types";

/**
 * Deterministic static & safety analyzer across C, C++, Rust, Full-Stack TS, and Silicon RTL.
 */
export function analyzeSystemsCode(
  code: string,
  language: SystemsLanguage,
  standards: StandardsConfig
): AnalysisSummary {
  const lines = code.split(/\r?\n/);
  const diagnostics: DiagnosticItem[] = [];
  let unsafeCount = 0;
  let rawPointerCount = 0;

  lines.forEach((rawLine, idx) => {
    const lineNum = idx + 1;
    const trimmed = rawLine.trim();
    const isComment =
      trimmed.startsWith("//") ||
      trimmed.startsWith("/*") ||
      trimmed.startsWith("*");

    if (!isComment) {
      if (language === "c" || language === "cpp") {
        const ptrMatches = rawLine.match(/\b[A-Za-z_]\w*\s*\*+/g);
        if (ptrMatches) rawPointerCount += ptrMatches.length;
      } else if (language === "rust") {
        const rawPtrMatches = rawLine.match(/\*(const|mut)\s+/g);
        if (rawPtrMatches) rawPointerCount += rawPtrMatches.length;
      }
    }

    if (language === "c" && !isComment) {
      runCRules(rawLine, lineNum, standards, diagnostics);
    } else if (language === "cpp" && !isComment) {
      runCppRules(rawLine, lineNum, standards, diagnostics);
    } else if (language === "rust") {
      if (!isComment && /\bunsafe\b/.test(rawLine)) unsafeCount += 1;
      runRustRules(lines, idx, rawLine, lineNum, standards, diagnostics);
    } else if (language === "rtl" && !isComment) {
      runRtlRules(lines, idx, rawLine, lineNum, diagnostics);
    } else if (language === "fullstack" && !isComment) {
      runFullstackRules(rawLine, lineNum, diagnostics);
    }
  });

  if (language === "c") {
    const hasMalloc = /\bmalloc\s*\(|\bcalloc\s*\(/.test(code);
    const hasNullCheck = /==\s*NULL|!=\s*NULL|!\s*[a-zA-Z_]\w*\s*\)/.test(code);
    if (hasMalloc && !hasNullCheck) {
      const mallocLine =
        lines.findIndex((l) => /\bmalloc\s*\(|\bcalloc\s*\(/.test(l)) + 1;
      diagnostics.push({
        id: `c-null-check-${mallocLine}`,
        line: Math.max(1, mallocLine),
        column: 1,
        severity: "error",
        ruleId: "CERT-MEM52-C",
        standard: "CERT-C / MISRA Dir 4.12",
        message: "Dynamic allocation detected without an explicit NULL pointer guard.",
        suggestion:
          "Check returned pointer against NULL before dereferencing.",
      });
    }
  }

  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.filter((d) => d.severity === "warning").length;
  const infoCount = diagnostics.filter((d) => d.severity === "info").length;

  const penalty = errorCount * 16 + warningCount * 7 + infoCount * 2;
  const safetyScore = Math.max(12, Math.min(100, 100 - penalty));

  const ubRisk: "LOW" | "MODERATE" | "HIGH" =
    errorCount >= 2 || safetyScore < 65
      ? "HIGH"
      : errorCount === 1 || warningCount >= 2
      ? "MODERATE"
      : "LOW";

  return {
    diagnostics,
    safetyScore,
    errorCount,
    warningCount,
    infoCount,
    unsafeCount,
    rawPointerCount,
    ubRisk,
    engineSource: "built-in-static",
  };
}

function runCRules(
  line: string,
  lineNum: number,
  standards: StandardsConfig,
  out: DiagnosticItem[]
) {
  const strcpyMatch = line.match(/\bstrcpy\s*\(\s*([^,]+),\s*([^)]+)\)/);
  if (strcpyMatch) {
    out.push({
      id: `c-strcpy-${lineNum}`,
      line: lineNum,
      column: line.indexOf("strcpy") + 1,
      severity: "error",
      ruleId: "CERT-STR31-C",
      standard: standards.misraC ? "MISRA-C:2023 R21.6" : "CERT-C",
      message: "Unbounded strcpy() risks stack/heap buffer overflow.",
      suggestion: 'Replace with bounded snprintf(dst, sizeof(dst), "%s", src).',
      fix: {
        label: "Use snprintf",
        find: strcpyMatch[0],
        replace: `snprintf(${strcpyMatch[1].trim()}, sizeof(${strcpyMatch[1].trim()}), "%s", ${strcpyMatch[2].trim()})`,
      },
    });
  }

  const sprintfMatch = line.match(/\bsprintf\s*\(\s*([^,]+),\s*([^)]+)\)/);
  if (sprintfMatch) {
    out.push({
      id: `c-sprintf-${lineNum}`,
      line: lineNum,
      column: line.indexOf("sprintf") + 1,
      severity: "error",
      ruleId: "CERT-STR31-C",
      standard: "CERT-C",
      message: "Unbounded sprintf() cannot guarantee destination bounds.",
      suggestion: "Use snprintf(buf, sizeof(buf), ...) instead.",
      fix: {
        label: "Use snprintf",
        find: sprintfMatch[0],
        replace: `snprintf(${sprintfMatch[1].trim()}, sizeof(${sprintfMatch[1].trim()}), ${sprintfMatch[2].trim()})`,
      },
    });
  }

  if (/\bgets\s*\(/.test(line)) {
    out.push({
      id: `c-gets-${lineNum}`,
      line: lineNum,
      column: line.indexOf("gets") + 1,
      severity: "error",
      ruleId: "C11-REMOVED-GETS",
      standard: "ISO C11",
      message: "gets() was removed in C11 due to guaranteed buffer overflow risk.",
      suggestion: "Replace with fgets(buf, sizeof(buf), stdin).",
    });
  }

  if (/\batoi\s*\(/.test(line)) {
    out.push({
      id: `c-atoi-${lineNum}`,
      line: lineNum,
      column: line.indexOf("atoi") + 1,
      severity: "warning",
      ruleId: "CERT-ERR34-C",
      standard: "CERT-C",
      message: "atoi() exhibits undefined behavior on overflow and silently returns 0 on error.",
      suggestion: "Use strtol() or strtof() with error checking.",
    });
  }
}

function runCppRules(
  line: string,
  lineNum: number,
  standards: StandardsConfig,
  out: DiagnosticItem[]
) {
  if (/\bnew\s+[A-Za-z_][\w:<>]*(\[|\()/.test(line) && !/make_unique|make_shared|placement/.test(line)) {
    out.push({
      id: `cpp-raw-new-${lineNum}`,
      line: lineNum,
      column: line.indexOf("new") + 1,
      severity: "error",
      ruleId: "CPP-R.11",
      standard: standards.cppCoreGuidelines ? "C++ Core Guidelines R.11" : "Modern C++",
      message: "Avoid calling naked new explicitly; manual ownership leaks on throw/return.",
      suggestion: "Use std::make_unique<T>(...).",
    });
  }

  if (/\bdelete(\[\])?\s+[A-Za-z_]\w*/.test(line)) {
    out.push({
      id: `cpp-raw-delete-${lineNum}`,
      line: lineNum,
      column: line.indexOf("delete") + 1,
      severity: "warning",
      ruleId: "CPP-R.11",
      standard: "C++ Core Guidelines",
      message: "Explicit delete indicates manual lifetime management.",
      suggestion: "Delegate destruction to std::unique_ptr.",
    });
  }

  if (/\bNULL\b/.test(line)) {
    out.push({
      id: `cpp-null-${lineNum}`,
      line: lineNum,
      column: line.indexOf("NULL") + 1,
      severity: "warning",
      ruleId: "CPP-ES.47",
      standard: "C++ Core Guidelines ES.47",
      message: "Use nullptr rather than integer macro NULL.",
      suggestion: "Replace NULL with nullptr.",
      fix: {
        label: "Use nullptr",
        find: "NULL",
        replace: "nullptr",
      },
    });
  }

  const cCastMatch = line.match(/\(\s*(uint8_t|uint16_t|uint32_t|int|float|double|char|void)\s*\*?\s*\)\s*([A-Za-z_]\w*)/);
  if (cCastMatch && !line.includes("reinterpret_cast") && !line.includes("static_cast")) {
    out.push({
      id: `cpp-ccast-${lineNum}`,
      line: lineNum,
      column: line.indexOf(cCastMatch[0]) + 1,
      severity: "warning",
      ruleId: "CPP-ES.48",
      standard: "C++ Core Guidelines ES.48",
      message: `C-style cast "${cCastMatch[0]}" bypasses type-safety checks.`,
      suggestion: "Use static_cast<T>(...) or std::bit_cast<T>(...).",
    });
  }

  if (/using\s+namespace\s+std\s*;/.test(line)) {
    out.push({
      id: `cpp-using-ns-${lineNum}`,
      line: lineNum,
      column: 1,
      severity: "warning",
      ruleId: "CPP-SF.7",
      standard: "C++ Core Guidelines SF.7",
      message: "Global 'using namespace std;' pollutes symbol lookup.",
      suggestion: "Qualify std:: symbols explicitly.",
    });
  }
}

function runRustRules(
  lines: string[],
  idx: number,
  line: string,
  lineNum: number,
  standards: StandardsConfig,
  out: DiagnosticItem[]
) {
  const trimmed = line.trim();
  if (trimmed.startsWith("//")) return;

  if (/\bunsafe\s*\{/.test(line)) {
    const prevLine = idx > 0 ? lines[idx - 1].trim() : "";
    const prevTwo = idx > 1 ? lines[idx - 2].trim() : "";
    const hasSafetyComment =
      /\/\/\s*SAFETY:/i.test(prevLine) ||
      /\/\/\s*SAFETY:/i.test(prevTwo) ||
      /\/\/\s*SAFETY:/i.test(line);

    if (standards.forbidUnsafeRust) {
      out.push({
        id: `rs-forbid-unsafe-${lineNum}`,
        line: lineNum,
        column: line.indexOf("unsafe") + 1,
        severity: "error",
        ruleId: "RUST-FORBID-UNSAFE",
        standard: "#![forbid(unsafe_code)]",
        message: "unsafe block violates #![forbid(unsafe_code)] policy.",
        suggestion: "Isolate FFI in an audited crate or use safe abstractions.",
      });
    } else if (!hasSafetyComment) {
      out.push({
        id: `rs-safety-cmt-${lineNum}`,
        line: lineNum,
        column: line.indexOf("unsafe") + 1,
        severity: "error",
        ruleId: "clippy::undocumented_unsafe_blocks",
        standard: standards.clippyPedantic ? "Clippy Pedantic" : "Rust Soundness",
        message: "unsafe block lacks a '// SAFETY:' invariant justification comment.",
        suggestion: "Add a '// SAFETY: <invariants upheld>' comment above unsafe.",
        fix: {
          label: "Add // SAFETY",
          find: line,
          replace: `${line.match(/^\s*/)?.[0] ?? ""}// SAFETY: Caller guarantees valid aligned pointer and initialized length.\n${line}`,
        },
      });
    }
  }

  if (/\.unwrap\(\)/.test(line)) {
    out.push({
      id: `rs-unwrap-${lineNum}`,
      line: lineNum,
      column: line.indexOf(".unwrap()") + 1,
      severity: "warning",
      ruleId: "clippy::unwrap_used",
      standard: "Clippy / Flight Reliability",
      message: ".unwrap() will panic on Err/None and abort execution.",
      suggestion: "Propagate error with '?' or handle explicitly.",
    });
  }

  if (/mem::transmute/.test(line)) {
    out.push({
      id: `rs-transmute-${lineNum}`,
      line: lineNum,
      column: line.indexOf("transmute") + 1,
      severity: "error",
      ruleId: "clippy::transmute_ptr_to_ref",
      standard: "Rust Soundness / Miri",
      message: "std::mem::transmute bypasses alignment and size invariants.",
      suggestion: "Prefer explicit from_le_bytes() or TryFrom.",
    });
  }

  if (/\bstatic\s+mut\b/.test(line)) {
    out.push({
      id: `rs-static-mut-${lineNum}`,
      line: lineNum,
      column: line.indexOf("static mut") + 1,
      severity: "error",
      ruleId: "RUST-2024-STATIC-MUT",
      standard: "Rust 2024 Edition",
      message: "static mut creates global aliasing/data-race UB hazards.",
      suggestion: "Replace with Atomic* or Mutex / OnceLock.",
    });
  }
}

function runRtlRules(
  lines: string[],
  idx: number,
  line: string,
  lineNum: number,
  out: DiagnosticItem[]
) {
  const insideSeq = lines
    .slice(Math.max(0, idx - 5), idx + 1)
    .some((l) => /\balways_ff\b|\balways\s*@\s*\(\s*posedge/.test(l));

  const blockingAssign = line.match(/\b([A-Za-z_]\w*)\s*=\s*([^=][^;]+);/);
  if (insideSeq && blockingAssign && !/\bfor\b|\bint\b|\blocalparam\b/.test(line)) {
    out.push({
      id: `rtl-nonblocking-${lineNum}`,
      line: lineNum,
      column: 1,
      severity: "error",
      ruleId: "RTL-SEQ-BLOCKING",
      standard: "SystemVerilog / Verilator Lint",
      message: `Blocking '=' inside sequential always_ff risks simulation/synthesis mismatch.`,
      suggestion: "Use non-blocking '<=' assignment inside always_ff.",
      fix: {
        label: "Use <=",
        find: blockingAssign[0],
        replace: `${blockingAssign[1]} <= ${blockingAssign[2]};`,
      },
    });
  }

  if (/\balways_comb\b/.test(line)) {
    const block = lines.slice(idx, Math.min(lines.length, idx + 8)).join("\n");
    if (/\bif\s*\(/.test(block) && !/\belse\b/.test(block)) {
      out.push({
        id: `rtl-latch-${lineNum}`,
        line: lineNum,
        column: 1,
        severity: "warning",
        ruleId: "RTL-LATCH-INFER",
        standard: "Clara / Yosys DRC",
        message: "always_comb with if without else may infer an unintended latch.",
        suggestion: "Assign a default value before the if statement or add an else branch.",
      });
    }
  }
}

function runFullstackRules(line: string, lineNum: number, out: DiagnosticItem[]) {
  if (/dangerouslySetInnerHTML/.test(line)) {
    out.push({
      id: `fs-xss-${lineNum}`,
      line: lineNum,
      column: 1,
      severity: "warning",
      ruleId: "SEC-XSS-SINK",
      standard: "Full-Stack Security",
      message: "dangerouslySetInnerHTML requires sanitized input.",
      suggestion: "Prefer declarative JSX rendering or DOMPurify.",
    });
  }
  if (/\bany\b/.test(line) && /:\s*any\b/.test(line)) {
    out.push({
      id: `fs-any-${lineNum}`,
      line: lineNum,
      column: 1,
      severity: "info",
      ruleId: "TS-NO-ANY",
      standard: "TypeScript Strict",
      message: "Explicit 'any' weakens API contract checking across frontend & backend.",
      suggestion: "Use a typed interface or 'unknown' with validation.",
    });
  }
}
