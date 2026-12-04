import type {
  DeploymentPolicy,
  ModelRouteSpec,
  StandardsConfig,
  SystemsLanguage,
  TaskProfileId,
  TaskProfileOption,
} from "./types";

export const LANGUAGE_META: Record<
  SystemsLanguage,
  {
    name: string;
    edition: string;
    accent: string;
    badgeBg: string;
    extensions: string[];
    defaultProfile: TaskProfileId;
  }
> = {
  c: {
    name: "C",
    edition: "ISO C11 / C23",
    accent: "#38bdf8",
    badgeBg: "rgba(56, 189, 248, 0.14)",
    extensions: [".c", ".h"],
    defaultProfile: "c-baremetal",
  },
  cpp: {
    name: "C++",
    edition: "ISO C++20 / C++23",
    accent: "#a78bfa",
    badgeBg: "rgba(167, 139, 250, 0.14)",
    extensions: [".cpp", ".hpp", ".cc"],
    defaultProfile: "cpp-modern-raii",
  },
  rust: {
    name: "Rust",
    edition: "Rust 2024 Edition",
    accent: "#fb923c",
    badgeBg: "rgba(251, 146, 60, 0.14)",
    extensions: [".rs"],
    defaultProfile: "rust-borrow-lifetimes",
  },
  fullstack: {
    name: "Full-Stack",
    edition: "React + Node / Vercel",
    accent: "#34d399",
    badgeBg: "rgba(52, 211, 153, 0.14)",
    extensions: [".ts", ".tsx", ".js"],
    defaultProfile: "fullstack-end-to-end",
  },
  rtl: {
    name: "Chip / RTL",
    edition: "SystemVerilog → GDSII",
    accent: "#f472b6",
    badgeBg: "rgba(244, 114, 182, 0.14)",
    extensions: [".sv", ".v"],
    defaultProfile: "rtl-to-gdsii",
  },
};

export const TASK_PROFILES: TaskProfileOption[] = [
  {
    id: "c-baremetal",
    language: "c",
    label: "Bare-Metal & Flight Firmware",
    shortDesc: "Deterministic memory, zero dynamic allocation, MISRA-C compliance.",
    targetStandard: "MISRA-C:2023 / C11",
  },
  {
    id: "c-ub-audit",
    language: "c",
    label: "UB & Buffer Safety Audit",
    shortDesc: "Detect pointer aliasing, integer overflow, and unsafe libc calls.",
    targetStandard: "CERT-C / ASan + UBSan",
  },
  {
    id: "c-to-rust",
    language: "c",
    label: "C → Safe Rust Migration",
    shortDesc: "Divide-transpile-reconstruct C modules into idiomatic safe Rust.",
    targetStandard: "FFI-Safe Rust 2024",
  },
  {
    id: "cpp-modern-raii",
    language: "cpp",
    label: "Modern RAII & C++20/23",
    shortDesc: "Replace raw owning pointers with smart pointers, std::span, concepts.",
    targetStandard: "C++ Core Guidelines",
  },
  {
    id: "cpp-realtime-simd",
    language: "cpp",
    label: "Low-Latency & Lock-Free",
    shortDesc: "Deterministic frame budgets, cache-aligned structs, zero-alloc paths.",
    targetStandard: "C++20 / Clang-Tidy Perf",
  },
  {
    id: "cpp-repo-refactor",
    language: "cpp",
    label: "Multi-File Architecture Refactor",
    shortDesc: "Cross-header symbol resolution, template cleanup, ABI stability.",
    targetStandard: "clangd + Clang-Tidy",
  },
  {
    id: "rust-borrow-lifetimes",
    language: "rust",
    label: "Borrow-Checker & Lifetimes",
    shortDesc: "Compiler-guided lifetime repair, zero-copy slices, trait bounds.",
    targetStandard: "rustc + Clippy Pedantic",
  },
  {
    id: "rust-async-zerocopy",
    language: "rust",
    label: "Async & Zero-Copy Telemetry",
    shortDesc: "Pin/Send bounds, lock-free channels, bounded ring buffers.",
    targetStandard: "Clippy + Tokio/Embassy",
  },
  {
    id: "rust-unsafe-ffi",
    language: "rust",
    label: "Unsafe FFI & Soundness Audit",
    shortDesc: "Enforce // SAFETY invariants, isolate raw pointers, Miri checks.",
    targetStandard: "Miri + Clippy Undocumented Unsafe",
  },
  {
    id: "fullstack-end-to-end",
    language: "fullstack",
    label: "Unified Frontend + Backend",
    shortDesc: "Single-place UI, API handler, and Vercel deployment synthesis.",
    targetStandard: "TypeScript Strict + ESM API",
  },
  {
    id: "rtl-to-gdsii",
    language: "rtl",
    label: "RTL → Sim → Clara/DRC → GDSII",
    shortDesc: "Automated SystemVerilog synthesis, simulation, timing & tapeout flow.",
    targetStandard: "RTLLM / VerilogEval / OpenLane",
  },
];

export function getProfilesForLanguage(lang: SystemsLanguage): TaskProfileOption[] {
  return TASK_PROFILES.filter((p) => p.language === lang);
}

export function resolveModelRoute(
  language: SystemsLanguage,
  taskProfile: TaskProfileId,
  policy: DeploymentPolicy,
  standards: StandardsConfig
): ModelRouteSpec {
  const loopMax = standards.compilerFeedbackLoop ? 3 : 1;

  if (policy === "air-gapped-onprem") {
    const isRustOrRtl =
      language === "rust" ||
      language === "rtl" ||
      taskProfile === "c-to-rust" ||
      taskProfile === "cpp-repo-refactor";

    return {
      language,
      taskProfile,
      deploymentPolicy: policy,
      primaryModel: isRustOrRtl
        ? "DeepSeek V4 Pro (Self-Hosted)"
        : "Qwen 3.8 Coder-32B (On-Prem)",
      provider: "Space Internal Cluster (Air-Gapped)",
      fallbackModel: "GLM-5.2 Agentic (On-Prem)",
      contextWindow: "128K tokens",
      temperature: 0.1,
      maxRepairIterations: Math.max(loopMax, 3),
      toolchainPipeline: buildPipeline(language, standards),
      systemGuardrails: buildGuardrails(language, taskProfile, standards),
      rationale:
        "Keeps all proprietary code and silicon RTL inside internal clusters while using 3-pass compiler/simulator repair to match frontier quality.",
      benchmarkSignal:
        "LLMLingua-style compaction + feedback loops cut token cost up to 75% while preserving accuracy.",
    };
  }

  if (policy === "ultra-long-context") {
    return {
      language,
      taskProfile,
      deploymentPolicy: policy,
      primaryModel: "Gemini 3.8 Flash (1M+ Context)",
      provider: "Google Cloud Vertex AI",
      fallbackModel: "Claude Opus 5.5",
      contextWindow: "1,000,000+ tokens",
      temperature: 0.15,
      maxRepairIterations: loopMax,
      toolchainPipeline: buildPipeline(language, standards),
      systemGuardrails: buildGuardrails(language, taskProfile, standards),
      rationale:
        "Best for full-repository header graphs, full-stack projects, and multi-module RTL datasheets.",
      benchmarkSignal: "1M+ context retains cross-file symbol visibility.",
    };
  }

  if (language === "rtl") {
    return {
      language,
      taskProfile,
      deploymentPolicy: policy,
      primaryModel: "ChipNeMo / DeepSeek V4 RTL",
      provider: "Space Silicon Pipeline",
      fallbackModel: "Claude Opus 5.5",
      contextWindow: "128K tokens",
      temperature: 0.1,
      maxRepairIterations: loopMax,
      toolchainPipeline: buildPipeline("rtl", standards),
      systemGuardrails: buildGuardrails("rtl", taskProfile, standards),
      rationale:
        "Routed for synthesizable SystemVerilog/Verilog generation paired with Verilator simulation, Clara/Calibre DRC lint, and OpenLane GDSII checks.",
      benchmarkSignal:
        "Grounded in ChipNeMo, RTLLM, and VerilogEval iterative testbench feedback.",
    };
  }

  if (language === "fullstack") {
    return {
      language,
      taskProfile,
      deploymentPolicy: policy,
      primaryModel: "Gemini 3.8 Flash",
      provider: "Google AI / Vertex",
      fallbackModel: "Claude Opus 5.5",
      contextWindow: "1,000,000+ tokens",
      temperature: 0.15,
      maxRepairIterations: loopMax,
      toolchainPipeline: buildPipeline("fullstack", standards),
      systemGuardrails: buildGuardrails("fullstack", taskProfile, standards),
      rationale:
        "Unifies React UI, Node serverless API handlers, and Vercel configuration in a single pass.",
      benchmarkSignal: "End-to-end schema + UI consistency across frontend and backend.",
    };
  }

  if (language === "c") {
    if (taskProfile === "c-to-rust") {
      return {
        language,
        taskProfile,
        deploymentPolicy: policy,
        primaryModel: "Claude Opus 5.5",
        provider: "Anthropic",
        fallbackModel: "DeepSeek V4 Pro",
        contextWindow: "200K tokens",
        temperature: 0.1,
        maxRepairIterations: loopMax,
        toolchainPipeline: ["clang AST", "Dependency Graph", "rustc", "clippy::pedantic"],
        systemGuardrails: buildGuardrails(language, taskProfile, standards),
        rationale:
          "Divide-Transpile-Reconstruct C-to-Rust migration replacing raw pointers with safe ownership and Result<T, E>.",
        benchmarkSignal: "Top SWE-bench Pro multi-file translation rate.",
      };
    }

    return {
      language,
      taskProfile,
      deploymentPolicy: policy,
      primaryModel: "GPT-6 Systems / Codex",
      provider: "OpenAI",
      fallbackModel: "Claude Opus 5.5",
      contextWindow: "256K tokens",
      temperature: 0.05,
      maxRepairIterations: loopMax,
      toolchainPipeline: buildPipeline("c", standards),
      systemGuardrails: buildGuardrails(language, taskProfile, standards),
      rationale:
        "Deterministic C11/C23 bit manipulation, strict integer overflow checks, and MISRA-C compliance.",
      benchmarkSignal: "Leading precision on low-level C pointer & CERT-C remediation.",
    };
  }

  if (language === "cpp") {
    return {
      language,
      taskProfile,
      deploymentPolicy: policy,
      primaryModel: "Claude Opus 5.5",
      provider: "Anthropic",
      fallbackModel: "Gemini 3.8 Flash",
      contextWindow: "200K tokens",
      temperature: 0.1,
      maxRepairIterations: loopMax,
      toolchainPipeline: buildPipeline("cpp", standards),
      systemGuardrails: buildGuardrails("cpp", taskProfile, standards),
      rationale:
        "Complex C++20/23 templates, RAII refactoring, and clangd diagnostic repair.",
      benchmarkSignal: "Top SWE-bench Pro multi-file C++ refactoring accuracy.",
    };
  }

  return {
    language,
    taskProfile,
    deploymentPolicy: policy,
    primaryModel: "Claude Fable 5.2 / Opus 5.5",
    provider: "Anthropic",
    fallbackModel: "DeepSeek V4 Pro",
    contextWindow: "200K tokens",
    temperature: 0.1,
    maxRepairIterations: loopMax,
    toolchainPipeline: buildPipeline("rust", standards),
    systemGuardrails: buildGuardrails("rust", taskProfile, standards),
    rationale:
      "Rust borrow-checker negotiation, lifetime tracking, and // SAFETY invariant enforcement.",
    benchmarkSignal: "Highest pass@k on Rust lifetimes with rustc feedback.",
  };
}

function buildPipeline(language: SystemsLanguage, standards: StandardsConfig): string[] {
  if (language === "c") {
    const steps = ["Tree-sitter C", "clang -Wall -Wextra -Werror"];
    if (standards.misraC) steps.push("MISRA-C:2023 Gate");
    steps.push("ASan / UBSan");
    return steps;
  }
  if (language === "cpp") {
    const steps = ["Tree-sitter C++", "clangd LSP"];
    if (standards.cppCoreGuidelines) steps.push("clang-tidy (Core Guidelines)");
    steps.push("ASan / TSan");
    return steps;
  }
  if (language === "fullstack") {
    return ["TypeScript Strict", "Vite Build", "Vercel Serverless /api", "Node Test Gate"];
  }
  if (language === "rtl") {
    return ["RTLLM Parse", "Verilator Sim", "Clara / Calibre DRC", "OpenLane P&R", "GDSII Tapeout"];
  }
  const steps = ["Tree-sitter Rust", "rustc / rust-analyzer"];
  if (standards.clippyPedantic) steps.push("clippy::pedantic");
  if (standards.forbidUnsafeRust) steps.push("#![forbid(unsafe_code)]");
  steps.push("Miri UB Check");
  return steps;
}

function buildGuardrails(
  language: SystemsLanguage,
  taskProfile: TaskProfileId,
  standards: StandardsConfig
): string[] {
  const rules: string[] = [];
  if (language === "c") {
    rules.push("Ban gets, strcpy, strcat, sprintf; require bounded snprintf/memcpy_s.");
    rules.push("Every malloc/calloc must have an explicit NULL check.");
    if (standards.misraC) {
      rules.push("Enforce MISRA-C:2023 fixed-width types (uint32_t).");
    }
    if (taskProfile === "c-to-rust") {
      rules.push("Translate raw (ptr, len) pairs into &[T] slices and Result<T, E>.");
    }
  } else if (language === "cpp") {
    rules.push("Prefer std::unique_ptr / std::span over raw owning pointers.");
    rules.push("Use static_cast and nullptr; forbid C-style casts and NULL.");
  } else if (language === "fullstack") {
    rules.push("Keep frontend UI, API contracts, and Vercel deployment aligned in one repo.");
  } else if (language === "rtl") {
    rules.push("Use non-blocking '<=' in always_ff and avoid latch inference in always_comb.");
    rules.push("Validate reset polarity and DRC/LVS cleanliness before GDSII signoff.");
  } else {
    rules.push("Propagate errors via Result<T, E> and ?; avoid .unwrap() in flight code.");
    rules.push("Every unsafe block requires a // SAFETY: invariant comment.");
  }
  if (standards.tokenCompactor) {
    rules.push("Token Saver Active: compact boilerplate before inference.");
  }
  return rules;
}
