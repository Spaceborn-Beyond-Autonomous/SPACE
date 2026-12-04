import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Blocks,
  Bot,
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  CircuitBoard,
  Cpu,
  FolderTree,
  GitBranch,
  Moon,
  Package,
  Plus,
  Repeat,
  RotateCcw,
  Server,
  SlidersHorizontal,
  Sun,
  Terminal,
  X,
} from "lucide-react";
import { OrbitLogo, type AnsaExpression } from "./components/AnsaMascot";
import { CopilotPane } from "./components/CopilotPane";
import { ExtensionsModal } from "./components/ExtensionsModal";
import { FileExplorerSidebar } from "./components/FileExplorerSidebar";
import { GitWorkflowPanel } from "./components/GitWorkflowPanel";
import { MonacoIdePane } from "./components/MonacoIdePane";
import { OrgCollabModal } from "./components/OrgCollabModal";
import { PcbElectronicsPanel } from "./components/PcbElectronicsPanel";
import { ProtocolsPanel } from "./components/ProtocolsPanel";
import { RegistryExtensionsModal } from "./components/RegistryExtensionsModal";
import { RoboticsSimPanel } from "./components/RoboticsSimPanel";
import { RouteInspectorModal } from "./components/RouteInspectorModal";
import { SiliconEdaPanel } from "./components/SiliconEdaPanel";
import { VibeBridgeModal } from "./components/VibeBridgeModal";
import { WorkerJobsDrawer } from "./components/WorkerJobsDrawer";
import { analyzeSystemsCode } from "./core/analyzer";
import { runLanguageRoutedCopilot } from "./core/copilot";
import { LANGUAGE_META, resolveModelRoute } from "./core/router";
import { runRtlStaticReview } from "./core/rtlPipeline";
import { STARTER_FILES } from "./core/starterFiles";
import type {
  AgentTraceStep,
  ChatTurn,
  ConversationRecord,
  DeploymentPolicy,
  DiagnosticItem,
  LlmConnectionSettings,
  LspDiagnostic,
  OrganizationRecord,
  ProjectFileRecord,
  RegistryExtensionRecord,
  SpaceExtension,
  SpaceProject,
  StandardsConfig,
  SystemsLanguage,
  TaskProfileId,
  UserPersona,
  WorkspaceFile,
} from "./core/types";
import { apiClient } from "./lib/apiClient";
import { getSupabaseClient } from "./lib/supabaseClient";

const STORAGE_KEY = "space.studio.workspace.v1";
const CONVERSATIONS_KEY = "space.studio.conversations.v1";
const ORG_STORAGE_KEY = "space.studio.activeOrgId";
const DEFAULT_ORG_ID = "00000000-0000-4000-8000-000000000010";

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

function loadSavedOrgId(): string {
  try {
    const raw = localStorage.getItem(ORG_STORAGE_KEY)?.trim();
    return raw || DEFAULT_ORG_ID;
  } catch {
    return DEFAULT_ORG_ID;
  }
}

function loadSavedConversations(
  fallbackTurns: ChatTurn[],
  fallbackFiles: WorkspaceFile[],
  fallbackActiveFileId: string,
  fallbackLanguage: SystemsLanguage
): ConversationRecord[] {
  try {
    const raw = localStorage.getItem(CONVERSATIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ConversationRecord[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // Ignore storage parse failure
  }
  return [
    {
      id: `conv-${Date.now()}`,
      title: "Initial Workspace",
      updatedAt: new Date().toISOString(),
      language: fallbackLanguage,
      turns: fallbackTurns,
      files: fallbackFiles,
      activeFileId: fallbackActiveFileId,
      openFileIds: fallbackFiles.map((f) => f.id),
    },
  ];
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
  const [openFileIds, setOpenFileIds] = useState<string[]>(() =>
    (saved.files && saved.files.length > 0 ? saved.files : STARTER_FILES).map((f) => f.id)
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

  useEffect(() => {
    let cancelled = false;
    fetch("/api/health")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.envConfigured) return;
        const env = data.envConfigured as Record<string, boolean>;
        const configuredProvider = env.gemini
          ? "gemini"
          : env.anthropic
          ? "anthropic"
          : env.openai
          ? "openai"
          : env.deepseek
          ? "deepseek"
          : null;
        if (configuredProvider) {
          setLlmSettings((prev) =>
            prev.mode === "built-in-copilot" && !prev.apiKey
              ? { ...prev, mode: "live-api", provider: configuredProvider }
              : prev
          );
        }
      })
      .catch(() => {
        // Ignore offline health check failure
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const [extensions, setExtensions] = useState<SpaceExtension[]>(INITIAL_EXTENSIONS);
  const [compareMultiAi, setCompareMultiAi] = useState(true);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [vibeOpen, setVibeOpen] = useState(false);
  const [extOpen, setExtOpen] = useState(false);
  const [verifyBanner, setVerifyBanner] = useState<string | null>(null);
  const [isCopilotRunning, setIsCopilotRunning] = useState(false);
  const [liveTraceSteps, setLiveTraceSteps] = useState<AgentTraceStep[]>([]);
  const [turns, setTurns] = useState<ChatTurn[]>(
    saved.turns && saved.turns.length > 0 ? saved.turns : WELCOME_TURNS
  );
  const [conversations, setConversations] = useState<ConversationRecord[]>(() =>
    loadSavedConversations(
      saved.turns && saved.turns.length > 0 ? saved.turns : WELCOME_TURNS,
      saved.files && saved.files.length > 0 ? saved.files : STARTER_FILES,
      saved.activeFileId || STARTER_FILES[0].id,
      saved.selectedLanguage || "c"
    )
  );
  const [activeConversationId, setActiveConversationId] = useState<string>(
    () => conversations[0]?.id || "conv-default"
  );

  // Full-Stack M4/M5 Integration State
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [copilotOpen, setCopilotOpen] = useState(true);
  const [explorerWidth, setExplorerWidth] = useState(260);
  const [copilotWidth, setCopilotWidth] = useState(430);
  const [drawerHeight, setDrawerHeight] = useState(210);

  const startDragResize = (
    axis: "x-left" | "x-right" | "y-bottom",
    e: React.MouseEvent
  ) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const initial =
      axis === "x-left"
        ? explorerWidth
        : axis === "x-right"
        ? copilotWidth
        : drawerHeight;

    const onMove = (ev: MouseEvent) => {
      if (axis === "x-left") {
        setExplorerWidth(Math.max(180, Math.min(480, initial + (ev.clientX - startX))));
      } else if (axis === "x-right") {
        setCopilotWidth(Math.max(280, Math.min(720, initial - (ev.clientX - startX))));
      } else {
        setDrawerHeight(Math.max(110, Math.min(460, initial - (ev.clientY - startY))));
      }
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
  const [activeOrg, setActiveOrg] = useState<OrganizationRecord | null>(null);
  const [activeOrgId, setActiveOrgId] = useState<string>(loadSavedOrgId);
  const [activeProject, setActiveProject] = useState<SpaceProject | null>(null);
  const activeOrgIdRef = useRef<string>(activeOrgId);
  const orgResolveInFlightRef = useRef<Promise<void> | null>(null);
  const [lspDiagnostics, setLspDiagnostics] = useState<LspDiagnostic[]>([]);
  const [comparePatch, setComparePatch] = useState<{
    code: string;
    label: string;
    turn: ChatTurn;
  } | null>(null);

  const [workersOpen, setWorkersOpen] = useState(false);
  const [gitOpen, setGitOpen] = useState(false);
  const [protocolsOpen, setProtocolsOpen] = useState(false);
  const [protocolsTab, setProtocolsTab] = useState<"mcp" | "a2a" | "lsp">("mcp");
  const [siliconOpen, setSiliconOpen] = useState(false);
  const [pcbOpen, setPcbOpen] = useState(false);
  const [roboticsOpen, setRoboticsOpen] = useState(false);
  const [orgModalOpen, setOrgModalOpen] = useState(false);
  const [registryModalOpen, setRegistryModalOpen] = useState(false);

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

  useEffect(() => {
    activeOrgIdRef.current = activeOrgId;
    try {
      if (activeOrgId && activeOrgId !== DEFAULT_ORG_ID) {
        localStorage.setItem(ORG_STORAGE_KEY, activeOrgId);
      } else {
        localStorage.removeItem(ORG_STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [activeOrgId]);

  const resolveOrgForSession = useCallback(async () => {
    if (orgResolveInFlightRef.current) {
      return orgResolveInFlightRef.current;
    }

    const task = (async () => {
      try {
        const res = await apiClient.get<
          { orgs?: OrganizationRecord[] } | OrganizationRecord[]
        >("/api/orgs");
        const list = Array.isArray(res) ? res : res.orgs ?? [];
        if (list.length === 0) return;

        const currentId = activeOrgIdRef.current;
        const currentMatch =
          currentId !== DEFAULT_ORG_ID
            ? list.find((o) => o.id === currentId)
            : undefined;
        const chosen =
          currentMatch ??
          list.find((o) => o.id !== DEFAULT_ORG_ID) ??
          list[0];

        if (chosen) {
          setActiveOrg(chosen);
          if (chosen.id !== currentId) {
            setActiveOrgId(chosen.id);
            setActiveProject(null);
          }
          if (chosen.deployment_policy) {
            setDeploymentPolicy(chosen.deployment_policy);
          }
        }
      } catch {
        // Offline or unconfigured backend fallback
      } finally {
        orgResolveInFlightRef.current = null;
      }
    })();

    orgResolveInFlightRef.current = task;
    return task;
  }, []);

  // Auto-resolve user's organization on mount & Supabase Auth state changes
  useEffect(() => {
    const supabaseClient = getSupabaseClient();
    if (!supabaseClient) return;
    let cancelled = false;

    const syncSessionOrg = async (
      session: { user?: { id?: string } | null } | null
    ) => {
      if (cancelled) return;
      if (session?.user) {
        await resolveOrgForSession();
      } else {
        setActiveOrg(null);
        setActiveOrgId(DEFAULT_ORG_ID);
        setActiveProject(null);
      }
    };

    void supabaseClient.auth.getSession().then(({ data }) => {
      void syncSessionOrg(data.session ?? null);
    });

    const { data: authListener } = supabaseClient.auth.onAuthStateChange(
      (_event, session) => {
        void syncSessionOrg(session ?? null);
      }
    );

    return () => {
      cancelled = true;
      authListener?.subscription?.unsubscribe();
    };
  }, [resolveOrgForSession]);

  // Starter & localStorage backend hydration on mount / active org change (non-blocking offline fallback)
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiClient.get<{ projects?: SpaceProject[] }>(
          "/api/projects?hydrate=1",
          { orgId: activeOrgId }
        );
        if (cancelled) return;
        const list = res.projects ?? [];
        if (
          list.length > 0 &&
          (!activeProject || activeProject.org_id !== activeOrgId)
        ) {
          setActiveProject(list[0]);
        }
      } catch {
        // Offline / localStorage-only mode remains seamlessly active
      }
    })();
    return () => {
      cancelled = true;
    };
    // Re-run hydration when resolved activeOrgId changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOrgId]);

  const activeFile = useMemo(
    () => files.find((f) => f.id === activeFileId) ?? files[0],
    [files, activeFileId]
  );

  // Sync open tabs when files list changes
  useEffect(() => {
    const validIds = new Set(files.map((f) => f.id));
    setOpenFileIds((prev) => {
      const filtered = prev.filter((id) => validIds.has(id));
      if (activeFile?.id && !filtered.includes(activeFile.id)) {
        filtered.push(activeFile.id);
      }
      if (filtered.length === 0 && files.length > 0) {
        return [files[0].id];
      }
      return filtered;
    });
  }, [files, activeFile?.id]);

  // Fetch LSP static/native diagnostics for active file (debounced, optional)
  useEffect(() => {
    if (!activeFile) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await apiClient.post<{ diagnostics?: LspDiagnostic[] }>(
            "/api/lsp/request",
            {
              language: activeFile.language,
              projectId: activeProject?.id,
              method: "textDocument/publishDiagnostics",
              uri: `file:///workspace/${activeFile.path}`,
              code: activeFile.content,
            },
            { orgId: activeOrgId }
          );
          if (!cancelled && Array.isArray(res.diagnostics)) {
            setLspDiagnostics(res.diagnostics);
          }
        } catch {
          if (!cancelled) setLspDiagnostics([]);
        }
      })();
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeFile?.id, activeFile?.content, activeFile?.language, activeFile?.path, activeProject?.id, activeOrgId]);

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
      setOpenFileIds((prev) => (prev.includes(matching.id) ? prev : [...prev, matching.id]));
      setActiveLine(null);
    }
  };

  const selectFile = (fileId: string) => {
    const file = files.find((f) => f.id === fileId);
    if (!file) return;
    setActiveFileId(file.id);
    setOpenFileIds((prev) => (prev.includes(file.id) ? prev : [...prev, file.id]));
    setActiveLine(null);
    if (file.language !== selectedLanguage) {
      setSelectedLanguage(file.language);
      setTaskProfile(LANGUAGE_META[file.language].defaultProfile);
    }
  };

  const handleCloseTab = (fileId: string) => {
    setOpenFileIds((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((id) => id !== fileId);
      if (fileId === activeFile.id && next.length > 0) {
        selectFile(next[next.length - 1]);
      }
      return next;
    });
  };

  const updateCodeForFile = (nextCode: string, fileId?: string) => {
    const targetId = fileId || activeFile.id;
    setFiles((prev) =>
      prev.map((f) =>
        f.id === targetId ? { ...f, content: nextCode, isModified: true } : f
      )
    );
  };

  const handleSaveFile = async (fileId: string) => {
    const target = files.find((f) => f.id === fileId);
    if (!target) return;
    setFiles((prev) =>
      prev.map((f) => (f.id === fileId ? { ...f, isModified: false } : f))
    );
    if (activeProject?.id) {
      try {
        await apiClient.put(
          `/api/projects/${encodeURIComponent(activeProject.id)}/files`,
          {
            path: target.path,
            language: target.language,
            content: target.content,
          },
          { orgId: activeOrgId }
        );
        setVerifyBanner(`Saved ${target.path}`);
      } catch {
        setVerifyBanner(`Saved ${target.path} locally`);
      }
    } else {
      setVerifyBanner(`Saved ${target.path} locally`);
    }
  };

  const handleFilesChangeFromSidebar = useCallback(
    (nextFiles: WorkspaceFile[], nextActiveId?: string) => {
      setFiles(nextFiles);
      if (nextActiveId) {
        setActiveFileId(nextActiveId);
        setOpenFileIds((prev) =>
          prev.includes(nextActiveId) ? prev : [...prev, nextActiveId]
        );
        const found = nextFiles.find((f) => f.id === nextActiveId);
        if (found && found.language !== selectedLanguage) {
          setSelectedLanguage(found.language);
          setTaskProfile(LANGUAGE_META[found.language].defaultProfile);
        }
      }
    },
    [selectedLanguage]
  );

  const refreshActiveProject = useCallback(async () => {
    if (!activeProject?.id) return;
    try {
      const detail = await apiClient.get<{ files?: ProjectFileRecord[] }>(
        `/api/projects/${encodeURIComponent(activeProject.id)}`,
        { orgId: activeOrgId }
      );
      if (detail.files && detail.files.length > 0) {
        const mapped: WorkspaceFile[] = detail.files.map((rec) => ({
          id: rec.id || `file-${rec.path}`,
          name: rec.path.split("/").pop() || rec.path,
          path: rec.path,
          language: (["c", "cpp", "rust", "fullstack", "rtl"].includes(rec.language)
            ? rec.language
            : "c") as SystemsLanguage,
          content: rec.content ?? "",
          isModified: false,
        }));
        setFiles(mapped);
        setActiveFileId(mapped[0].id);
      }
    } catch {
      // ignore offline refresh error
    }
  }, [activeProject?.id, activeOrgId]);

  const applyQuickFix = (diag: DiagnosticItem) => {
    if (!diag.fix) return;
    updateCodeForFile(activeFile.content.replace(diag.fix.find, diag.fix.replace));
  };

  const resetWorkspace = () => {
    localStorage.removeItem(STORAGE_KEY);
    setFiles(STARTER_FILES);
    setActiveFileId(STARTER_FILES[0].id);
    setOpenFileIds(STARTER_FILES.map((f) => f.id));
    setSelectedLanguage("c");
    setTaskProfile("c-baremetal");
    setTurns(WELCOME_TURNS);
    setComparePatch(null);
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
    setOpenFileIds((prev) => [...prev, next.id]);
    setActiveFileId(next.id);
  };

  const runVerify = async () => {
    setVerifyBanner("Checking host tools...");
    try {
      const data = await apiClient.post<{
        available?: boolean;
        exitCode?: number;
        command?: string;
      }>(
        "/api/analyze/compile",
        {
          language: activeFile.language,
          code: activeFile.content,
          filename: activeFile.name,
        },
        { orgId: activeOrgId }
      );
      if (data?.available) {
        setVerifyBanner(
          data.exitCode === 0
            ? `Host verified (${data.command})`
            : `Host check exited ${data.exitCode}`
        );
        setDrawerOpen(true);
        return;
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

  // Keep active conversation snapshot (turns + working codebase) synced & persisted
  useEffect(() => {
    setConversations((prev) => {
      const firstUserMsg = turns.find((t) => t.role === "user")?.content?.trim();
      const autoTitle = firstUserMsg
        ? firstUserMsg.slice(0, 48) + (firstUserMsg.length > 48 ? "…" : "")
        : null;

      let found = false;
      const next = prev.map((c) => {
        if (c.id !== activeConversationId) return c;
        found = true;
        const nextTitle =
          (c.title === "Initial Workspace" || c.title === "New Conversation") && autoTitle
            ? autoTitle
            : c.title;
        return {
          ...c,
          title: nextTitle,
          updatedAt: new Date().toISOString(),
          language: selectedLanguage,
          turns,
          files,
          activeFileId,
          openFileIds,
        };
      });

      if (!found) {
        next.unshift({
          id: activeConversationId,
          title: autoTitle || "New Conversation",
          updatedAt: new Date().toISOString(),
          language: selectedLanguage,
          turns,
          files,
          activeFileId,
          openFileIds,
        });
      }

      try {
        localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(next));
      } catch {
        // Ignore quota errors
      }
      return next;
    });
  }, [activeConversationId, turns, files, activeFileId, openFileIds, selectedLanguage]);

  const handleNewConversation = () => {
    const newId = `conv-${Date.now()}`;
    const starterClone = STARTER_FILES.map((f) => ({ ...f }));
    const nextConv: ConversationRecord = {
      id: newId,
      title: "New Conversation",
      updatedAt: new Date().toISOString(),
      language: "c",
      turns: WELCOME_TURNS,
      files: starterClone,
      activeFileId: starterClone[0].id,
      openFileIds: starterClone.map((f) => f.id),
    };
    setConversations((prev) => [nextConv, ...prev]);
    setActiveConversationId(newId);
    setTurns(WELCOME_TURNS);
    setFiles(starterClone);
    setActiveFileId(starterClone[0].id);
    setOpenFileIds(starterClone.map((f) => f.id));
    setSelectedLanguage("c");
    setComparePatch(null);
  };

  const handleSelectConversation = (convId: string) => {
    const target = conversations.find((c) => c.id === convId);
    if (!target) return;
    setActiveConversationId(target.id);
    setTurns(target.turns.length > 0 ? target.turns : WELCOME_TURNS);
    const targetFiles = target.files.length > 0 ? target.files : STARTER_FILES;
    setFiles(targetFiles);
    setActiveFileId(
      targetFiles.some((f) => f.id === target.activeFileId)
        ? target.activeFileId
        : targetFiles[0].id
    );
    setOpenFileIds(
      target.openFileIds && target.openFileIds.length > 0
        ? target.openFileIds
        : targetFiles.map((f) => f.id)
    );
    setSelectedLanguage(target.language || targetFiles[0].language);
    setComparePatch(null);
  };

  const handleDeleteConversation = (convId: string) => {
    setConversations((prev) => {
      const remaining = prev.filter((c) => c.id !== convId);
      if (remaining.length === 0) {
        const freshId = `conv-${Date.now()}`;
        const starterClone = STARTER_FILES.map((f) => ({ ...f }));
        const fresh: ConversationRecord = {
          id: freshId,
          title: "New Conversation",
          updatedAt: new Date().toISOString(),
          language: "c",
          turns: WELCOME_TURNS,
          files: starterClone,
          activeFileId: starterClone[0].id,
          openFileIds: starterClone.map((f) => f.id),
        };
        setActiveConversationId(freshId);
        setTurns(WELCOME_TURNS);
        setFiles(starterClone);
        setActiveFileId(starterClone[0].id);
        setOpenFileIds(starterClone.map((f) => f.id));
        setSelectedLanguage("c");
        return [fresh];
      }
      if (convId === activeConversationId) {
        const nextActive = remaining[0];
        setActiveConversationId(nextActive.id);
        setTurns(nextActive.turns.length > 0 ? nextActive.turns : WELCOME_TURNS);
        const nextFiles = nextActive.files.length > 0 ? nextActive.files : STARTER_FILES;
        setFiles(nextFiles);
        setActiveFileId(nextFiles[0].id);
        setOpenFileIds(nextFiles.map((f) => f.id));
        setSelectedLanguage(nextActive.language || nextFiles[0].language);
      }
      return remaining;
    });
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
    setLiveTraceSteps([]);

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
      workspaceFiles: files.map((f) => ({
        name: f.name,
        path: f.path,
        language: f.language,
      })),
      onProgress: setLiveTraceSteps,
    });

    setTurns((prev) => [...prev, reply]);
    setIsCopilotRunning(false);
    setLiveTraceSteps([]);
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
            f.id === existing.id ? { ...f, content: turn.proposedCode!, isModified: true } : f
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
          isModified: true,
        };
        setFiles((prev) => [...prev, migrated]);
        setOpenFileIds((prev) => [...prev, migrated.id]);
        setActiveFileId(migrated.id);
        setSelectedLanguage(migrated.language);
        setTaskProfile(LANGUAGE_META[migrated.language].defaultProfile);
      }
      setComparePatch(null);
      return;
    }
    updateCodeForFile(turn.proposedCode);
    setComparePatch(null);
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

  const handleRegistryUpdated = (regList: RegistryExtensionRecord[]) => {
    const map = new Map(regList.map((r) => [r.id, Boolean(r.enabled)]));
    setExtensions((prev) =>
      prev.map((ext) =>
        map.has(ext.id) ? { ...ext, enabled: map.get(ext.id)! } : ext
      )
    );
  };

  return (
    <div className="space-app-shell">
      {/* Top Bar */}
      <header className="space-header">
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
        <div style={{ display: "flex", alignItems: "center", gap: "7px", flexWrap: "wrap" }}>
          <button
            onClick={() => setVibeOpen(true)}
            className="space-pill-btn"
          >
            <Repeat size={12} />
            <span>Vibe Bridge</span>
          </button>

          <button
            onClick={() => setExtOpen(true)}
            className="space-pill-btn"
          >
            <Blocks size={12} />
            <span>Extensions</span>
          </button>

          <button
            onClick={() => setSettingsOpen(true)}
            className="space-pill-btn"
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

      {/* Secondary Full-Stack Workbench Rail */}
      <nav aria-label="Full-Stack Workbench Controls" className="space-workbench-bar">
        <div className="space-rail-group">
          <button
            type="button"
            onClick={() => setExplorerOpen((v) => !v)}
            className={`space-pill-btn${explorerOpen ? " space-pill-btn--active" : ""}`}
          >
            <FolderTree size={12} />
            <span>Explorer</span>
          </button>

          <button
            type="button"
            onClick={() => setWorkersOpen((v) => !v)}
            className={`space-pill-btn${workersOpen ? " space-pill-btn--active" : ""}`}
          >
            <Terminal size={12} />
            <span>Workers &amp; Agents</span>
          </button>

          <button
            type="button"
            onClick={() => setGitOpen((v) => !v)}
            className={`space-pill-btn${gitOpen ? " space-pill-btn--active" : ""}`}
          >
            <GitBranch size={12} />
            <span>Git</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setProtocolsTab("mcp");
              setProtocolsOpen(true);
            }}
            className={`space-pill-btn${protocolsOpen ? " space-pill-btn--active" : ""}`}
          >
            <Server size={12} />
            <span>Protocols</span>
            <span className="space-domain-badge">MCP·A2A·LSP</span>
          </button>
        </div>

        <div className="space-rail-group">
          <button
            type="button"
            onClick={() => setSiliconOpen(true)}
            className={`space-pill-btn${siliconOpen ? " space-pill-btn--active" : ""}`}
          >
            <Cpu size={12} />
            <span>Silicon / EDA</span>
          </button>

          <button
            type="button"
            onClick={() => setPcbOpen(true)}
            className={`space-pill-btn${pcbOpen ? " space-pill-btn--active" : ""}`}
          >
            <CircuitBoard size={12} />
            <span>PCB / KiCad</span>
          </button>

          <button
            type="button"
            onClick={() => setRoboticsOpen(true)}
            className={`space-pill-btn${roboticsOpen ? " space-pill-btn--active" : ""}`}
          >
            <Bot size={12} />
            <span>Robotics / ROS2</span>
          </button>

          <button
            type="button"
            onClick={() => setOrgModalOpen(true)}
            className={`space-pill-btn${orgModalOpen ? " space-pill-btn--active" : ""}`}
          >
            <Building2 size={12} />
            <span>{activeOrg ? activeOrg.name : "Org & Auth"}</span>
          </button>

          <button
            type="button"
            onClick={() => setRegistryModalOpen(true)}
            className={`space-pill-btn${registryModalOpen ? " space-pill-btn--active" : ""}`}
          >
            <Package size={12} />
            <span>Registry</span>
          </button>

          <button
            type="button"
            onClick={() => setCopilotOpen((v) => !v)}
            className={`space-pill-btn${copilotOpen ? " space-pill-btn--active" : ""}`}
            title="Toggle ANSA side panel"
          >
            <span>ANSA</span>
          </button>
        </div>
      </nav>

      {/* Main Split: Explorer + Monaco IDE + ANSA Copilot */}
      <div className="space-main-split">
        {explorerOpen && (
          <>
            <FileExplorerSidebar
              files={files}
              activeFileId={activeFile.id}
              selectedLanguage={selectedLanguage}
              orgId={activeOrgId}
              activeProjectId={activeProject?.id}
              width={explorerWidth}
              onSelectFile={selectFile}
              onFilesChange={handleFilesChangeFromSidebar}
              onProjectChange={(proj) => setActiveProject(proj)}
            />
            <div
              className="space-resizer-x"
              title="Drag to resize Explorer"
              onMouseDown={(e) => startDragResize("x-left", e)}
            />
          </>
        )}

        <main className="space-editor-column">
          <div
            style={{
              height: "42px",
              padding: "0 16px",
              borderBottom: "1px solid var(--border-hairline)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexShrink: 0,
              backgroundColor: "var(--bg-surface)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <select
                aria-label="Active file selector"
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
                aria-label="New file"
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
                aria-label="Reset workspace to starter files"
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

              {activeProject && (
                <span className="space-domain-badge" title={`Synced project: ${activeProject.id}`}>
                  {activeProject.name}
                </span>
              )}
            </div>

            {verifyBanner && (
              <span className="mono" style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
                {verifyBanner}
              </span>
            )}
          </div>

          <MonacoIdePane
            files={files}
            openFileIds={openFileIds}
            activeFileId={activeFile.id}
            theme={theme}
            diagnostics={analysis.diagnostics}
            lspDiagnostics={lspDiagnostics}
            activeLine={activeLine}
            compareSource={comparePatch?.code ?? null}
            compareLabel={comparePatch?.label}
            onSelectFile={selectFile}
            onCloseTab={handleCloseTab}
            onChangeCode={updateCodeForFile}
            onSelectLine={setActiveLine}
            onSaveFile={(id) => void handleSaveFile(id)}
            onApplyProposedPatch={
              comparePatch ? () => handleApplyPatch(comparePatch.turn) : undefined
            }
            onDismissCompare={() => setComparePatch(null)}
          />

          {/* Collapsible & Resizable Static Review / Console Strip */}
          <div style={{ borderTop: "1px solid var(--border-hairline)", backgroundColor: "var(--bg-surface)" }}>
            {drawerOpen && (
              <div
                className="space-resizer-y"
                title="Drag to resize console"
                onMouseDown={(e) => startDragResize("y-bottom", e)}
              />
            )}
            <div
              onClick={() => setDrawerOpen((v) => !v)}
              style={{
                height: "40px",
                padding: "0 20px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                cursor: "pointer",
                fontSize: "13px",
                fontWeight: 600,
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
                {lspDiagnostics.length > 0 && (
                  <span className="space-domain-badge">
                    LSP {lspDiagnostics.length}
                  </span>
                )}
              </div>
              <span style={{ color: "var(--text-muted)", display: "flex", alignItems: "center" }}>
                {drawerOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
              </span>
            </div>

            {drawerOpen && (
              <div
                style={{
                  height: `${drawerHeight}px`,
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

        {copilotOpen && (
          <>
            <div
              className="space-resizer-x"
              title="Drag to resize ANSA panel"
              onMouseDown={(e) => startDragResize("x-right", e)}
            />
            <CopilotPane
              language={activeFile.language}
              filename={activeFile.name}
              persona={persona}
              route={route}
              turns={turns}
              isRunning={isCopilotRunning}
              liveTraceSteps={liveTraceSteps}
              width={copilotWidth}
              ansaExpression={ansaExpression}
              compareMultiAi={compareMultiAi}
              conversations={conversations}
              activeConversationId={activeConversationId}
              onNewConversation={handleNewConversation}
              onSelectConversation={handleSelectConversation}
              onDeleteConversation={handleDeleteConversation}
              onToggleCompare={() => setCompareMultiAi((v) => !v)}
              onSendPrompt={handleSendPrompt}
              onApplyPatch={handleApplyPatch}
            />
          </>
        )}
      </div>

      {/* Git Workflow Drawer */}
      {gitOpen && (
        <div
          role="dialog"
          aria-label="Git Repository Workflows"
          className="space-git-drawer"
        >
          <div
            style={{
              padding: "12px 16px",
              borderBottom: "1px solid var(--border-hairline)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <GitBranch size={15} />
              <span style={{ fontSize: "13px", fontWeight: 600 }}>
                Git &amp; Repository Workflows
              </span>
            </div>
            <button
              type="button"
              onClick={() => setGitOpen(false)}
              aria-label="Close Git drawer"
              style={{
                border: "1px solid var(--border-hairline)",
                borderRadius: "6px",
                padding: "5px",
                background: "transparent",
                color: "var(--text-secondary)",
                cursor: "pointer",
              }}
            >
              <X size={13} />
            </button>
          </div>
          <div style={{ flex: 1, minHeight: 0 }}>
            <GitWorkflowPanel
              projectId={activeProject?.id ?? null}
              orgId={activeOrgId}
              onRefreshProject={() => void refreshActiveProject()}
            />
          </div>
        </div>
      )}

      {/* Workers & Verified Multi-Agent Drawer */}
      <WorkerJobsDrawer
        open={workersOpen}
        onClose={() => setWorkersOpen(false)}
        projectId={activeProject?.id ?? null}
        orgId={activeOrgId}
        activeFile={activeFile}
      />

      {/* Protocols Hub (MCP / A2A / LSP) */}
      <ProtocolsPanel
        open={protocolsOpen}
        onClose={() => setProtocolsOpen(false)}
        activeFile={activeFile}
        projectId={activeProject?.id ?? null}
        orgId={activeOrgId}
        initialTab={protocolsTab}
      />

      {/* Domain Workbenches */}
      <SiliconEdaPanel
        open={siliconOpen}
        onClose={() => setSiliconOpen(false)}
        activeFile={activeFile}
        projectId={activeProject?.id ?? null}
        orgId={activeOrgId}
      />

      <PcbElectronicsPanel
        open={pcbOpen}
        onClose={() => setPcbOpen(false)}
        activeFile={activeFile}
        projectId={activeProject?.id ?? null}
        orgId={activeOrgId}
      />

      <RoboticsSimPanel
        open={roboticsOpen}
        onClose={() => setRoboticsOpen(false)}
        activeFile={activeFile}
        projectId={activeProject?.id ?? null}
        orgId={activeOrgId}
      />

      {/* Organization, RBAC & Supabase Auth Modal */}
      <OrgCollabModal
        open={orgModalOpen}
        activeOrgId={activeOrgId}
        deploymentPolicy={deploymentPolicy}
        onSelectOrg={(org) => {
          setActiveOrg(org);
          setActiveOrgId(org.id);
          if (org.deployment_policy) {
            setDeploymentPolicy(org.deployment_policy);
          }
        }}
        onChangeDeploymentPolicy={setDeploymentPolicy}
        onClose={() => setOrgModalOpen(false)}
      />

      {/* Production Extension Registry Modal */}
      <RegistryExtensionsModal
        open={registryModalOpen}
        orgId={activeOrgId}
        onClose={() => setRegistryModalOpen(false)}
        onExtensionsUpdated={handleRegistryUpdated}
      />

      {/* Existing Core Modals */}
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
