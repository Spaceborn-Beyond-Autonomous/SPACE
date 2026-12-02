export type SystemsLanguage = "c" | "cpp" | "rust" | "fullstack" | "rtl";

export type UserPersona = "student" | "employee";

export type DeploymentPolicy =
  | "frontier-cloud"
  | "air-gapped-onprem"
  | "ultra-long-context";

export type TaskProfileId =
  | "c-baremetal"
  | "c-ub-audit"
  | "c-to-rust"
  | "cpp-modern-raii"
  | "cpp-realtime-simd"
  | "cpp-repo-refactor"
  | "rust-borrow-lifetimes"
  | "rust-async-zerocopy"
  | "rust-unsafe-ffi"
  | "fullstack-end-to-end"
  | "rtl-to-gdsii";

export interface TaskProfileOption {
  id: TaskProfileId;
  language: SystemsLanguage;
  label: string;
  shortDesc: string;
  targetStandard: string;
}

export interface StandardsConfig {
  misraC: boolean;
  cppCoreGuidelines: boolean;
  clippyPedantic: boolean;
  forbidUnsafeRust: boolean;
  compilerFeedbackLoop: boolean;
  tokenCompactor: boolean;
}

export interface ModelRouteSpec {
  language: SystemsLanguage;
  taskProfile: TaskProfileId;
  deploymentPolicy: DeploymentPolicy;
  primaryModel: string;
  provider: string;
  fallbackModel: string;
  contextWindow: string;
  temperature: number;
  maxRepairIterations: number;
  toolchainPipeline: string[];
  systemGuardrails: string[];
  rationale: string;
  benchmarkSignal: string;
}

export type DiagnosticSeverity = "error" | "warning" | "info";

export interface DiagnosticFix {
  label: string;
  find: string;
  replace: string;
}

export interface DiagnosticItem {
  id: string;
  line: number;
  column: number;
  severity: DiagnosticSeverity;
  ruleId: string;
  standard: string;
  message: string;
  suggestion: string;
  fix?: DiagnosticFix;
}

export interface AnalysisSummary {
  diagnostics: DiagnosticItem[];
  safetyScore: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  unsafeCount: number;
  rawPointerCount: number;
  ubRisk: "LOW" | "MODERATE" | "HIGH";
  engineSource: "built-in-static" | "host-compiler";
  compilerCommand?: string;
  rawCompilerOutput?: string;
}

export interface WorkspaceFile {
  id: string;
  name: string;
  path: string;
  language: SystemsLanguage;
  content: string;
  isModified?: boolean;
}

export interface MultiAiResponseItem {
  aiName: string;
  modelId: string;
  status: "live" | "unconfigured" | "error" | "preview";
  verdict: "Recommended" | "Alternative";
  tokenEstimate: number | null;
  latencyMs?: number | null;
  summary: string;
}

export interface TokenCompressionStats {
  rawEstTokens: number;
  compactedEstTokens: number;
  savedPercent: number;
  compactedPayload: string;
  isApproximate: true;
}

export interface ChatTurn {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: string;
  routedModel?: string;
  language?: SystemsLanguage;
  proposedCode?: string;
  proposedLanguage?: SystemsLanguage;
  proposedFilename?: string;
  repairIterations?: number;
  verifiedDiagnostics?: number;
  tokenStats?: TokenCompressionStats;
  comparisons?: MultiAiResponseItem[];
}

export interface LlmConnectionSettings {
  mode: "built-in-copilot" | "live-api";
  provider: "anthropic" | "openai" | "gemini" | "deepseek" | "openai-compatible";
  baseUrl: string;
  apiKey: string;
  overrideModel: string;
}

export interface SpaceExtension {
  id: string;
  name: string;
  category: "Systems" | "Full-Stack" | "Silicon" | "AI Bridge";
  description: string;
  enabled: boolean;
}

export interface RtlStageResult {
  stage: string;
  tool: string;
  status: "STATIC_PASS" | "STATIC_WARN" | "STATIC_FAIL" | "REQUIRES_EDA_TOOL";
  detail: string;
}

export interface RtlStaticReviewReport {
  moduleName: string;
  stages: RtlStageResult[];
  staticLintClean: boolean;
  verificationScope: "static-pattern-review-only";
}
