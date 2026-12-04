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

export interface AgentTraceStep {
  id: string;
  label: string;
  detail?: string;
  status: "done" | "warn" | "running";
  durationMs?: number;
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
  traceSteps?: AgentTraceStep[];
  durationMs?: number;
}

export interface ConversationRecord {
  id: string;
  title: string;
  updatedAt: string;
  language: SystemsLanguage;
  turns: ChatTurn[];
  files: WorkspaceFile[];
  activeFileId: string;
  openFileIds: string[];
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

// ============================================================================
// Additive Full-Stack & Planned Features Types (M1+)
// ============================================================================

export type ExtendedFileLanguage =
  | SystemsLanguage
  | "xml"
  | "kicad_sch"
  | "kicad_pcb"
  | "spice"
  | "json"
  | "yaml"
  | "markdown"
  | "plaintext";

export interface SpaceProject {
  id: string;
  org_id: string | null;
  owner_id: string | null;
  name: string;
  slug?: string;
  track: SystemsLanguage;
  description?: string;
  storage_prefix?: string;
  visibility?: "private" | "org" | "public";
  created_at: string;
  updated_at: string;
}

export interface ProjectFileRecord {
  id: string;
  project_id: string;
  path: string;
  language: string;
  content: string;
  size_bytes: number;
  sha256: string;
  storage_key?: string;
  updated_by?: string;
  updated_at: string;
}

export interface SnapshotManifestItem {
  path: string;
  language: string;
  sha256: string;
  size_bytes: number;
  content?: string;
}

export interface ProjectSnapshot {
  id: string;
  project_id: string;
  label: string;
  git_commit?: string | null;
  file_count: number;
  manifest: SnapshotManifestItem[];
  created_by?: string;
  created_at: string;
}

export type WorkerIsolationMode =
  | "remote-docker-worker"
  | "docker-cli-sandbox"
  | "isolated-subprocess";

export type WorkerJobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "requires_tool";

export interface WorkerCapabilities {
  isolationMode: WorkerIsolationMode;
  tools: Record<string, boolean>;
  limits: {
    memoryMb: number;
    cpus: number;
    timeoutMs: number;
  };
  workerUrlConfigured?: boolean;
}

export interface ExecutionJob {
  id: string;
  project_id: string | null;
  created_by?: string | null;
  kind: string;
  language?: string | null;
  status: WorkerJobStatus;
  isolation_mode: WorkerIsolationMode;
  command?: string | null;
  exit_code?: number | null;
  stdout: string;
  stderr: string;
  artifacts?: unknown[];
  duration_ms?: number | null;
  created_at: string;
  finished_at?: string | null;
}

export interface WorkerJobEvent {
  type: "status" | "stdout" | "stderr" | "done";
  jobId: string;
  data: unknown;
  timestamp: string;
}

export type McpTransport = "builtin" | "http-sse" | "stdio";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpServerRecord {
  id: string;
  org_id: string;
  name: string;
  transport: McpTransport;
  endpoint?: string;
  enabled: boolean;
  capabilities?: Record<string, unknown>;
  created_at: string;
}

export interface McpRpcRequest {
  jsonrpc: "2.0";
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface A2aSkill {
  id: string;
  name: string;
  description: string;
  tags?: string[];
}

export interface A2aAgentCard {
  name: string;
  displayName?: string;
  description: string;
  url: string;
  version: string;
  protocolVersion?: string;
  provider?: { organization: string; url?: string };
  capabilities?: {
    streaming?: boolean;
    pushNotifications?: boolean;
    stateTransitionHistory?: boolean;
  };
  defaultInputModes?: string[];
  defaultOutputModes?: string[];
  skills: A2aSkill[];
}

export interface A2aAgentRecord {
  id: string;
  org_id: string;
  name: string;
  card_url?: string | null;
  agent_card: A2aAgentCard;
  enabled: boolean;
  created_at: string;
}

export type A2aTaskStatus = "submitted" | "working" | "completed" | "failed" | "cancelled";

export interface A2aTaskRecord {
  id: string;
  agent_id?: string | null;
  project_id?: string | null;
  status: A2aTaskStatus;
  input: Record<string, unknown>;
  output?: Record<string, unknown> | null;
  artifacts?: unknown[];
  created_at: string;
  updated_at: string;
}

export type LspProviderMode = "native-lsp" | "space-static-lsp-fallback";

export interface LspStatusInfo {
  language: string;
  provider: LspProviderMode;
  binary?: string | null;
  activeProcesses: number;
  maxProcesses: number;
}

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspDiagnostic {
  range: LspRange;
  severity: number;
  code?: string;
  source?: string;
  message: string;
}

export interface LspSymbolInfo {
  name: string;
  kind: string;
  range: LspRange;
}

export type AgentStageName =
  | "plan"
  | "implement"
  | "static_analyze"
  | "compile_test"
  | "verify";

export interface AgentStageResult {
  stage: AgentStageName;
  status: "passed" | "warn" | "failed" | "skipped" | "requires_tool";
  detail: string;
  durationMs: number;
}

export interface VerificationReceipt {
  runId: string;
  inputSha256: string;
  outputSha256: string;
  stages: AgentStageResult[];
  toolExitCodes: Record<string, number | null>;
  verifiedExecution: boolean;
  verificationScope: "compiler-verified" | "static-only";
  timestamp: string;
}

export interface AgentRunRecord {
  id: string;
  project_id?: string | null;
  created_by?: string | null;
  goal: string;
  track: SystemsLanguage;
  status: string;
  stages: AgentStageResult[];
  verification_receipt: VerificationReceipt;
  created_at: string;
  finished_at?: string | null;
}

export interface GitFileStatus {
  path: string;
  indexStatus: string;
  workTreeStatus: string;
}

export interface GitStatusReport {
  initialized: boolean;
  branch: string;
  clean: boolean;
  files: GitFileStatus[];
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  message: string;
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
}

export interface VcdSignal {
  idCode: string;
  name: string;
  scope: string;
  width: number;
  type: string;
}

export interface VcdTransition {
  time: number;
  signalId: string;
  value: string;
}

export interface VcdParseResult {
  timescale: string;
  endTime: number;
  signals: VcdSignal[];
  transitions: VcdTransition[];
}

export interface EdaSimulationResult {
  executed: boolean;
  status: "SUCCEEDED" | "FAILED" | "REQUIRES_EDA_TOOL";
  tool?: string;
  stdout?: string;
  stderr?: string;
  vcd?: VcdParseResult | null;
  staticReview?: RtlStaticReviewReport;
  artifact?: EdaArtifactRecord | null;
}

export interface EdaSynthesisResult {
  executed: boolean;
  status: "SUCCEEDED" | "FAILED" | "REQUIRES_EDA_TOOL";
  tool?: string;
  generatedScript: string;
  cellStats?: Record<string, number>;
  stdout?: string;
  stderr?: string;
}

export interface PhysicalPlanResult {
  designName: string;
  pdk: string;
  openlaneConfig: Record<string, unknown>;
  sdcConstraints: string;
  valid: boolean;
  warnings: string[];
}

export interface PhysicalRunResult {
  executed: boolean;
  status: "SUCCEEDED" | "FAILED" | "REQUIRES_EDA_TOOL";
  tool?: string;
  generatedConfig: Record<string, unknown>;
  signoffDisclaimer: string;
  stdout?: string;
  stderr?: string;
}

export interface PhysicalReportSummary {
  wnsNs: number | null;
  tnsNs: number | null;
  coreAreaUm2: number | null;
  drcViolations: number | null;
  lvsClean: boolean | null;
  notes: string[];
}

export type EdaArtifactType =
  | "vcd"
  | "netlist"
  | "gdsii"
  | "oasis"
  | "gerber"
  | "bom"
  | "urdf"
  | "report";

export interface EdaArtifactRecord {
  id: string;
  project_id?: string | null;
  job_id?: string | null;
  artifact_type: EdaArtifactType;
  filename: string;
  storage_path: string;
  sha256?: string;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface KicadComponent {
  reference: string;
  value: string;
  footprint: string;
  library?: string;
  quantity?: number;
}

export interface KicadNet {
  name: string;
  nodes: string[];
}

export interface PcbErcIssue {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  reference?: string;
}

export interface PcbErcReport {
  executed: boolean;
  status: "PASS" | "WARN" | "FAIL" | "REQUIRES_EDA_TOOL";
  components: KicadComponent[];
  nets: KicadNet[];
  issues: PcbErcIssue[];
  rawOutput?: string;
}

export interface PcbBomEntry {
  reference: string;
  value: string;
  footprint: string;
  quantity: number;
}

export interface PcbDrcReport {
  executed: boolean;
  status: "PASS" | "FAIL" | "REQUIRES_EDA_TOOL";
  issues: PcbErcIssue[];
  rawOutput?: string;
}

export interface SpiceSimResult {
  executed: boolean;
  status: "SUCCEEDED" | "VALIDATED_STATIC" | "FAILED" | "REQUIRES_EDA_TOOL";
  tool?: string;
  nodes: string[];
  analyses: string[];
  issues?: PcbErcIssue[];
  stdout?: string;
  stderr?: string;
}

export interface UrdfInertial {
  mass: number;
  ixx: number;
  iyy: number;
  izz: number;
}

export interface UrdfLink {
  name: string;
  hasInertial: boolean;
  hasVisual: boolean;
  hasCollision: boolean;
  inertial?: UrdfInertial;
}

export interface UrdfJoint {
  name: string;
  type: string;
  parent: string;
  child: string;
  lowerLimit?: number;
  upperLimit?: number;
  effortLimit?: number;
  velocityLimit?: number;
}

export interface UrdfValidationReport {
  robotName: string;
  valid: boolean;
  links: UrdfLink[];
  joints: UrdfJoint[];
  rootLinks: string[];
  totalMassKg: number;
  issues: Array<{ severity: "error" | "warning"; code: string; message: string }>;
}

export interface Ros2ScaffoldResult {
  packageName: string;
  distro: string;
  files: Array<{ path: string; content: string }>;
}

export interface RoboticsSimResult {
  executed: boolean;
  status: "SUCCEEDED" | "FAILED" | "REQUIRES_SIM_TOOL";
  simulator: string;
  launchCommand: string;
  urdfReport: UrdfValidationReport;
  stdout?: string;
  stderr?: string;
}

export type OrgRole = "owner" | "admin" | "engineer" | "viewer";

export interface OrganizationRecord {
  id: string;
  slug: string;
  name: string;
  owner_id: string;
  deployment_policy: DeploymentPolicy;
  created_at: string;
}

export interface OrgMemberRecord {
  org_id: string;
  user_id: string;
  role: OrgRole;
  email?: string;
  display_name?: string;
  created_at: string;
}

export interface TeamRecord {
  id: string;
  org_id: string;
  name: string;
  description?: string;
  members?: string[];
  created_at: string;
}

export interface AuditLogRecord {
  id: string;
  org_id: string;
  actor_id?: string | null;
  action: string;
  resource_type: string;
  resource_id?: string | null;
  details?: Record<string, unknown>;
  created_at: string;
}

export interface RegistryExtensionManifest {
  id: string;
  name: string;
  version: string;
  category: string;
  description: string;
  author: string;
  permissions: string[];
  entrypoint?: string;
  sha256?: string;
}

export interface RegistryExtensionRecord {
  id: string;
  name: string;
  version: string;
  category: string;
  description: string;
  author: string;
  permissions: string[];
  sha256: string;
  manifest: RegistryExtensionManifest;
  builtin: boolean;
  enabled?: boolean;
  installed?: boolean;
  created_at: string;
}

export interface InstalledExtensionRecord {
  org_id: string;
  extension_id: string;
  enabled: boolean;
  installed_by?: string;
  installed_at: string;
}
