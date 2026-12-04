import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bot,
  CheckCircle2,
  Cpu,
  Play,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Wifi,
  WifiOff,
  Wrench,
  X,
} from "lucide-react";
import {
  apiClient,
  canUseWebSockets,
  resolveApiUrl,
  resolveAuthedWsUrl,
  resolveWsUrl,
} from "../lib/apiClient";
import type {
  A2aAgentCard,
  A2aAgentRecord,
  A2aTaskRecord,
  LspStatusInfo,
  McpRpcResponse,
  McpServerRecord,
  McpToolDefinition,
  McpTransport,
  SystemsLanguage,
  WorkspaceFile,
} from "../core/types";

export interface ProtocolsPanelProps {
  open: boolean;
  onClose: () => void;
  activeFile?: WorkspaceFile;
  projectId?: string | null;
  orgId?: string;
  initialTab?: "mcp" | "a2a" | "lsp";
}

type ProtocolTab = "mcp" | "a2a" | "lsp";
type WsConnState = "disconnected" | "connecting" | "connected" | "http-fallback" | "error";

const DEFAULT_ARGS_BY_TOOL = (
  toolName: string,
  file?: WorkspaceFile,
  projectId?: string | null
): string => {
  const code = file?.content || "int main(void) { return 0; }";
  const lang = file?.language || "c";
  if (toolName === "space.analyze_code") {
    return JSON.stringify({ code, language: lang }, null, 2);
  }
  if (toolName === "space.rtl_static_review") {
    return JSON.stringify(
      {
        code:
          lang === "rtl"
            ? code
            : "module demo(input logic clk, input logic rst_n, output logic q);\n  always_ff @(posedge clk) if (!rst_n) q <= 1'b0; else q <= 1'b1;\nendmodule",
      },
      null,
      2
    );
  }
  if (toolName === "space.compact_context") {
    return JSON.stringify(
      {
        language: lang,
        code: file?.content || "/* Telemetry buffer */\nint main(void) { return 0; }",
      },
      null,
      2
    );
  }
  if (toolName === "space.read_project_file") {
    return JSON.stringify(
      {
        projectId: projectId || "default-workspace",
        path: file?.path || "src/main.c",
      },
      null,
      2
    );
  }
  if (toolName === "space.run_worker_compile") {
    const workerLang = lang === "fullstack" ? "c" : lang;
    return JSON.stringify(
      {
        language: workerLang,
        filename: lang === "fullstack" ? "main.c" : file?.name || "main.c",
        code: lang === "fullstack" ? "int main(void) { return 0; }" : code,
      },
      null,
      2
    );
  }
  return "{}";
};

interface LspLanguageStatusEntry {
  language: string;
  provider: string;
  binary?: string | null;
  expectedBinary?: string;
}

type ExtendedLspStatusInfo = LspStatusInfo & {
  binaries?: Record<string, boolean>;
  languages?: LspLanguageStatusEntry[];
};

export const ProtocolsPanel: React.FC<ProtocolsPanelProps> = ({
  open,
  onClose,
  activeFile,
  projectId,
  orgId,
  initialTab = "mcp",
}) => {
  const [tab, setTab] = useState<ProtocolTab>(initialTab);

  // ---------------- MCP State ----------------
  const [mcpServers, setMcpServers] = useState<McpServerRecord[]>([]);
  const [selectedServerId, setSelectedServerId] = useState<string>("__builtin__");
  const [newServerName, setNewServerName] = useState("");
  const [newServerTransport, setNewServerTransport] = useState<McpTransport>("http-sse");
  const [newServerEndpoint, setNewServerEndpoint] = useState("");
  const [mcpTools, setMcpTools] = useState<McpToolDefinition[]>([]);
  const [selectedToolName, setSelectedToolName] = useState("space.analyze_code");
  const [toolArgsText, setToolArgsText] = useState(() =>
    DEFAULT_ARGS_BY_TOOL("space.analyze_code", activeFile, projectId)
  );
  const [mcpResult, setMcpResult] = useState<string>("");
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);

  // ---------------- A2A State ----------------
  const [ansaCard, setAnsaCard] = useState<A2aAgentCard | null>(null);
  const [a2aAgents, setA2aAgents] = useState<A2aAgentRecord[]>([]);
  const [newAgentName, setNewAgentName] = useState("");
  const [newAgentUrl, setNewAgentUrl] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [taskSkill, setTaskSkill] = useState("systems-audit");
  const [taskPrompt, setTaskPrompt] = useState(
    "Audit active buffer/module for memory safety and determinism."
  );
  const [a2aTasks, setA2aTasks] = useState<A2aTaskRecord[]>([]);
  const [activeTask, setActiveTask] = useState<A2aTaskRecord | null>(null);
  const [a2aBusy, setA2aBusy] = useState(false);
  const [a2aError, setA2aError] = useState<string | null>(null);

  // ---------------- LSP State ----------------
  const [lspLanguage, setLspLanguage] = useState<SystemsLanguage>(
    activeFile?.language || "c"
  );
  const [lspStatus, setLspStatus] = useState<ExtendedLspStatusInfo | null>(null);
  const [lspLine, setLspLine] = useState<number>(0);
  const [lspChar, setLspChar] = useState<number>(4);
  const [lspProbeOutput, setLspProbeOutput] = useState<string>("");
  const [lspBusy, setLspBusy] = useState(false);
  const [lspError, setLspError] = useState<string | null>(null);
  const [wsState, setWsState] = useState<WsConnState>(() =>
    canUseWebSockets() ? "disconnected" : "http-fallback"
  );
  const [wsLog, setWsLog] = useState<string[]>([]);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (activeFile?.language) {
      setLspLanguage(activeFile.language);
    }
  }, [activeFile?.language]);

  useEffect(() => {
    if (!open) {
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
      return;
    }

    if (tab === "mcp") {
      void loadMcpServers();
      void discoverMcpTools("__builtin__");
    } else if (tab === "a2a") {
      void loadA2aData();
    } else if (tab === "lsp") {
      void fetchLspStatus(lspLanguage);
    }

    return () => {
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab]);

  // ---------------- MCP Actions ----------------
  const loadMcpServers = async () => {
    setMcpError(null);
    try {
      const res = await apiClient.get<{ servers?: McpServerRecord[] } | McpServerRecord[]>(
        "/api/mcp/servers",
        { orgId }
      );
      const list = Array.isArray(res) ? res : res.servers || [];
      setMcpServers(list);
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : "Failed to load MCP servers");
    }
  };

  const registerMcpServer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newServerName.trim()) return;
    setMcpBusy(true);
    setMcpError(null);
    try {
      await apiClient.post(
        "/api/mcp/servers",
        {
          name: newServerName.trim(),
          transport: newServerTransport,
          endpoint: newServerEndpoint.trim() || undefined,
          orgId,
        },
        { orgId }
      );
      setNewServerName("");
      setNewServerEndpoint("");
      await loadMcpServers();
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : "Failed to register MCP server");
    } finally {
      setMcpBusy(false);
    }
  };

  const deleteMcpServer = async (id: string) => {
    setMcpBusy(true);
    setMcpError(null);
    try {
      await apiClient.del(`/api/mcp/servers/${encodeURIComponent(id)}`, { orgId });
      if (selectedServerId === id) {
        setSelectedServerId("__builtin__");
      }
      await loadMcpServers();
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : "Failed to delete MCP server");
    } finally {
      setMcpBusy(false);
    }
  };

  const discoverMcpTools = async (serverId = selectedServerId) => {
    setMcpBusy(true);
    setMcpError(null);
    try {
      let tools: McpToolDefinition[] = [];
      if (serverId === "__builtin__") {
        const rpc = await apiClient.post<McpRpcResponse>(
          "/api/mcp/rpc",
          {
            jsonrpc: "2.0",
            id: `tools-${Date.now()}`,
            method: "tools/list",
            params: {},
          },
          { orgId }
        );
        if (rpc.error) throw new Error(rpc.error.message);
        const resultObj = rpc.result as { tools?: McpToolDefinition[] } | undefined;
        tools = resultObj?.tools || [];
      } else {
        const res = await apiClient.post<{
          tools?: McpToolDefinition[];
          result?: { tools?: McpToolDefinition[] };
        }>(`/api/mcp/servers/${encodeURIComponent(serverId)}/tools`, {}, { orgId });
        tools = res.tools || res.result?.tools || [];
      }
      setMcpTools(tools);
      if (tools.length > 0 && !tools.some((t) => t.name === selectedToolName)) {
        setSelectedToolName(tools[0].name);
        setToolArgsText(DEFAULT_ARGS_BY_TOOL(tools[0].name, activeFile, projectId));
      }
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : "Failed to list MCP tools");
    } finally {
      setMcpBusy(false);
    }
  };

  const invokeMcpTool = async () => {
    setMcpBusy(true);
    setMcpError(null);
    try {
      let parsedArgs: Record<string, unknown> = {};
      if (toolArgsText.trim()) {
        parsedArgs = JSON.parse(toolArgsText) as Record<string, unknown>;
      }

      if (selectedServerId === "__builtin__") {
        const rpc = await apiClient.post<McpRpcResponse>(
          "/api/mcp/rpc",
          {
            jsonrpc: "2.0",
            id: `call-${Date.now()}`,
            method: "tools/call",
            params: {
              name: selectedToolName,
              arguments: parsedArgs,
            },
          },
          { orgId }
        );
        setMcpResult(JSON.stringify(rpc, null, 2));
      } else {
        const res = await apiClient.post<unknown>(
          `/api/mcp/servers/${encodeURIComponent(selectedServerId)}/call`,
          { name: selectedToolName, arguments: parsedArgs },
          { orgId }
        );
        setMcpResult(JSON.stringify(res, null, 2));
      }
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : "Failed to invoke MCP tool");
    } finally {
      setMcpBusy(false);
    }
  };

  // ---------------- A2A Actions ----------------
  const loadA2aData = async () => {
    setA2aError(null);
    try {
      const cardUrl = resolveApiUrl("/.well-known/agent.json");
      const [cardRes, agentsRes] = await Promise.allSettled([
        fetch(cardUrl).then(async (r) => {
          if (!r.ok) throw new Error(`Agent card HTTP ${r.status}`);
          return (await r.json()) as A2aAgentCard;
        }),
        apiClient.get<{ agents?: A2aAgentRecord[] } | A2aAgentRecord[]>("/api/a2a/agents", {
          orgId,
        }),
      ]);

      if (cardRes.status === "fulfilled") {
        setAnsaCard(cardRes.value);
        if (cardRes.value.skills?.length && !taskSkill) {
          setTaskSkill(cardRes.value.skills[0].id);
        }
      }
      if (agentsRes.status === "fulfilled") {
        const list = Array.isArray(agentsRes.value)
          ? agentsRes.value
          : agentsRes.value.agents || [];
        setA2aAgents(list);
      }
    } catch (err) {
      setA2aError(err instanceof Error ? err.message : "Failed to load A2A discovery");
    }
  };

  const registerA2aAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAgentName.trim() || !newAgentUrl.trim()) return;
    setA2aBusy(true);
    setA2aError(null);
    try {
      await apiClient.post(
        "/api/a2a/agents",
        {
          name: newAgentName.trim(),
          cardUrl: newAgentUrl.trim(),
          orgId,
        },
        { orgId }
      );
      setNewAgentName("");
      setNewAgentUrl("");
      await loadA2aData();
    } catch (err) {
      setA2aError(err instanceof Error ? err.message : "Failed to register A2A agent");
    } finally {
      setA2aBusy(false);
    }
  };

  const submitA2aTask = async () => {
    setA2aBusy(true);
    setA2aError(null);
    try {
      const res = await apiClient.post<{ task?: A2aTaskRecord } | A2aTaskRecord>(
        "/api/a2a/tasks",
        {
          agentId: selectedAgentId || undefined,
          projectId: projectId || undefined,
          input: {
            skill: taskSkill,
            prompt: taskPrompt,
            language: activeFile?.language || "c",
            filename: activeFile?.name,
            code: activeFile?.content,
          },
        },
        { orgId }
      );
      const task = "task" in res && res.task ? res.task : (res as A2aTaskRecord);
      setActiveTask(task);
      setA2aTasks((prev) => [task, ...prev.filter((t) => t.id !== task.id)].slice(0, 10));
    } catch (err) {
      setA2aError(err instanceof Error ? err.message : "Failed to submit A2A task");
    } finally {
      setA2aBusy(false);
    }
  };

  const inspectA2aTask = async (taskId: string) => {
    setA2aBusy(true);
    setA2aError(null);
    try {
      const res = await apiClient.get<{ task?: A2aTaskRecord } | A2aTaskRecord>(
        `/api/a2a/tasks/${encodeURIComponent(taskId)}`,
        { orgId }
      );
      const task = "task" in res && res.task ? res.task : (res as A2aTaskRecord);
      setActiveTask(task);
      setA2aTasks((prev) => prev.map((t) => (t.id === task.id ? task : t)));
    } catch (err) {
      setA2aError(err instanceof Error ? err.message : "Failed to fetch task status");
    } finally {
      setA2aBusy(false);
    }
  };

  const cancelA2aTask = async (taskId: string) => {
    setA2aBusy(true);
    setA2aError(null);
    try {
      const res = await apiClient.post<{ task?: A2aTaskRecord } | A2aTaskRecord>(
        `/api/a2a/tasks/${encodeURIComponent(taskId)}/cancel`,
        {},
        { orgId }
      );
      const task = "task" in res && res.task ? res.task : (res as A2aTaskRecord);
      setActiveTask(task);
      setA2aTasks((prev) => prev.map((t) => (t.id === task.id ? task : t)));
    } catch (err) {
      setA2aError(err instanceof Error ? err.message : "Failed to cancel task");
    } finally {
      setA2aBusy(false);
    }
  };

  // ---------------- LSP Actions ----------------
  const fetchLspStatus = async (lang: SystemsLanguage = lspLanguage) => {
    setLspError(null);
    try {
      const status = await apiClient.get<ExtendedLspStatusInfo>(
        `/api/lsp/status?language=${encodeURIComponent(lang)}`,
        { orgId }
      );
      setLspStatus(status);
    } catch (err) {
      setLspError(err instanceof Error ? err.message : "Failed to check LSP status");
    }
  };

  const runLspProbe = async (
    method:
      | "textDocument/publishDiagnostics"
      | "textDocument/hover"
      | "textDocument/completion"
      | "textDocument/documentSymbol"
  ) => {
    setLspBusy(true);
    setLspError(null);
    try {
      const uri = `file:///workspace/${activeFile?.path || "src/main.c"}`;
      const res = await apiClient.post<unknown>(
        "/api/lsp/request",
        {
          language: lspLanguage,
          projectId: projectId || undefined,
          method,
          params: {
            textDocument: {
              uri,
              languageId: lspLanguage,
              text: activeFile?.content || "",
            },
            position: { line: lspLine, character: lspChar },
          },
        },
        { orgId }
      );
      setLspProbeOutput(JSON.stringify(res, null, 2));
      await fetchLspStatus(lspLanguage);
    } catch (err) {
      setLspError(err instanceof Error ? err.message : "LSP probe failed");
    } finally {
      setLspBusy(false);
    }
  };

  const lspWsPath = useMemo(
    () =>
      `/ws/lsp?language=${encodeURIComponent(lspLanguage)}${
        projectId ? `&projectId=${encodeURIComponent(projectId)}` : ""
      }`,
    [lspLanguage, projectId]
  );

  const wsEndpointPreview = useMemo(() => resolveWsUrl(lspWsPath), [lspWsPath]);

  const toggleLspWebSocket = async () => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
      setWsState(canUseWebSockets() ? "disconnected" : "http-fallback");
      return;
    }

    if (!wsEndpointPreview || typeof WebSocket === "undefined") {
      setWsState("http-fallback");
      setWsLog((prev) => [
        `[${new Date().toISOString()}] WebSocket unavailable on this host; using HTTP RPC /api/lsp/request fallback.`,
        ...prev.slice(0, 12),
      ]);
      return;
    }

    setWsState("connecting");
    try {
      const authedWsUrl = await resolveAuthedWsUrl(lspWsPath, orgId);
      if (!authedWsUrl) {
        setWsState("http-fallback");
        return;
      }
      const ws = new WebSocket(authedWsUrl);
      wsRef.current = ws;
      ws.onopen = () => {
        setWsState("connected");
        setWsLog((prev) => [
          `[${new Date().toISOString()}] Connected to ${wsEndpointPreview}`,
          ...prev.slice(0, 12),
        ]);
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { processId: null, rootUri: "file:///workspace", capabilities: {} },
          })
        );
      };
      ws.onmessage = (evt) => {
        setWsLog((prev) => [
          `[${new Date().toISOString()}] <- ${String(evt.data).slice(0, 240)}`,
          ...prev.slice(0, 12),
        ]);
      };
      ws.onerror = () => {
        setWsState("error");
        setWsLog((prev) => [
          `[${new Date().toISOString()}] WebSocket error (server may not be running or WS blocked).`,
          ...prev.slice(0, 12),
        ]);
      };
      ws.onclose = () => {
        wsRef.current = null;
        setWsState((prev) => (prev === "error" ? "error" : "disconnected"));
      };
    } catch {
      setWsState("error");
    }
  };

  const selectedLspEntry = lspStatus?.languages?.find((l) => l.language === lspLanguage);
  const detectedLspBinaries = Object.entries(lspStatus?.binaries || {})
    .filter(([, available]) => Boolean(available))
    .map(([name]) => name);
  const resolvedLspBinary = selectedLspEntry
    ? selectedLspEntry.binary || "static-fallback"
    : lspStatus?.binary ||
      (detectedLspBinaries.length > 0 ? detectedLspBinaries.join(", ") : "static-fallback");

  if (!open) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0,0,0,0.75)",
        backdropFilter: "blur(8px)",
        zIndex: 65,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "20px",
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Open Protocols Hub"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(960px, 100%)",
          maxHeight: "90vh",
          display: "flex",
          flexDirection: "column",
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-active)",
          borderRadius: "14px",
          overflow: "hidden",
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: "16px 20px",
            borderBottom: "1px solid var(--border-hairline)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <Server size={18} />
            <div>
              <div style={{ fontSize: "15px", fontWeight: 600 }}>
                Open Protocols Hub (MCP · A2A · LSP)
              </div>
              <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                Model Context Protocol, Agent-to-Agent discovery &amp; Language Server diagnostics.
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <div
              style={{
                display: "inline-flex",
                padding: "3px",
                borderRadius: "999px",
                backgroundColor: "var(--bg-canvas)",
                border: "1px solid var(--border-hairline)",
              }}
            >
              {(
                [
                  { id: "mcp", label: "MCP" },
                  { id: "a2a", label: "A2A" },
                  { id: "lsp", label: "LSP" },
                ] as { id: ProtocolTab; label: string }[]
              ).map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => setTab(item.id)}
                    style={{
                      padding: "5px 14px",
                      borderRadius: "999px",
                      border: "none",
                      backgroundColor: active ? "var(--bg-inverted)" : "transparent",
                      color: active ? "var(--ink-inverted)" : "var(--text-secondary)",
                      fontSize: "12px",
                      fontWeight: active ? 600 : 500,
                      cursor: "pointer",
                    }}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <button
              onClick={onClose}
              aria-label="Close Protocols Panel"
              style={{
                background: "transparent",
                border: "1px solid var(--border-hairline)",
                borderRadius: "8px",
                padding: "6px",
                cursor: "pointer",
                color: "var(--text-secondary)",
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div style={{ padding: "18px 20px", overflowY: "auto", flex: 1 }}>
          {/* ================= MCP TAB ================= */}
          {tab === "mcp" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              {mcpError && (
                <div
                  className="mono"
                  style={{
                    padding: "9px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--border-active)",
                    backgroundColor: "var(--bg-elevated)",
                    fontSize: "11.5px",
                  }}
                >
                  {mcpError}
                </div>
              )}

              {/* Server List + Registration */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
                <div
                  style={{
                    padding: "12px",
                    borderRadius: "10px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "11px", color: "var(--text-muted)", letterSpacing: "0.08em" }}>
                      MCP SERVERS
                    </span>
                    <button
                      onClick={() => void loadMcpServers()}
                      style={{
                        background: "transparent",
                        border: "1px solid var(--border-hairline)",
                        borderRadius: "6px",
                        padding: "3px 8px",
                        fontSize: "11px",
                        cursor: "pointer",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                      }}
                    >
                      <RefreshCw size={11} /> Refresh
                    </button>
                  </div>

                  {/* Built-in SPACE MCP Server */}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setSelectedServerId("__builtin__");
                      void discoverMcpTools("__builtin__");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedServerId("__builtin__");
                        void discoverMcpTools("__builtin__");
                      }
                    }}
                    style={{
                      padding: "8px 10px",
                      borderRadius: "8px",
                      cursor: "pointer",
                      backgroundColor:
                        selectedServerId === "__builtin__" ? "var(--bg-elevated)" : "transparent",
                      border:
                        selectedServerId === "__builtin__"
                          ? "1px solid var(--border-active)"
                          : "1px solid var(--border-hairline)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <div>
                      <div style={{ fontSize: "12.5px", fontWeight: 600 }}>SPACE Built-in MCP</div>
                      <div className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                        builtin · /api/mcp/rpc
                      </div>
                    </div>
                    <span
                      className="mono"
                      style={{
                        fontSize: "10px",
                        padding: "2px 7px",
                        borderRadius: "999px",
                        backgroundColor: "var(--bg-inverted)",
                        color: "var(--ink-inverted)",
                      }}
                    >
                      ACTIVE
                    </span>
                  </div>

                  {mcpServers.map((srv) => {
                    const selected = selectedServerId === srv.id;
                    return (
                      <div
                        key={srv.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          setSelectedServerId(srv.id);
                          void discoverMcpTools(srv.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                            e.preventDefault();
                            setSelectedServerId(srv.id);
                            void discoverMcpTools(srv.id);
                          }
                        }}
                        style={{
                          padding: "8px 10px",
                          borderRadius: "8px",
                          cursor: "pointer",
                          backgroundColor: selected ? "var(--bg-elevated)" : "transparent",
                          border: selected
                            ? "1px solid var(--border-active)"
                            : "1px solid var(--border-hairline)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "8px",
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: "12.5px", fontWeight: 600 }}>{srv.name}</div>
                          <div
                            className="mono"
                            style={{
                              fontSize: "10.5px",
                              color: "var(--text-muted)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {srv.transport} · {srv.endpoint || "local"}
                          </div>
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            void deleteMcpServer(srv.id);
                          }}
                          title="Delete MCP server"
                          style={{
                            background: "transparent",
                            border: "1px solid var(--border-hairline)",
                            borderRadius: "6px",
                            padding: "4px",
                            cursor: "pointer",
                            color: "var(--text-muted)",
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Register New MCP Server */}
                <form
                  onSubmit={(e) => void registerMcpServer(e)}
                  style={{
                    padding: "12px",
                    borderRadius: "10px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "9px",
                  }}
                >
                  <div style={{ fontSize: "11px", color: "var(--text-muted)", letterSpacing: "0.08em" }}>
                    REGISTER MCP SERVER
                  </div>
                  <input
                    type="text"
                    value={newServerName}
                    onChange={(e) => setNewServerName(e.target.value)}
                    placeholder="Server name (e.g. foundry-eda-mcp)"
                    style={{
                      padding: "7px 10px",
                      borderRadius: "7px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "12px",
                    }}
                  />
                  <div style={{ display: "grid", gridTemplateColumns: "130px 1fr", gap: "8px" }}>
                    <select
                      value={newServerTransport}
                      onChange={(e) => setNewServerTransport(e.target.value as McpTransport)}
                      style={{
                        padding: "7px 9px",
                        borderRadius: "7px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "12px",
                      }}
                    >
                      <option
                        value="http-sse"
                        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        http-sse
                      </option>
                      <option
                        value="builtin"
                        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        builtin
                      </option>
                      <option
                        value="stdio"
                        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        stdio (admin)
                      </option>
                    </select>
                    <input
                      type="text"
                      value={newServerEndpoint}
                      onChange={(e) => setNewServerEndpoint(e.target.value)}
                      placeholder={
                        newServerTransport === "stdio"
                          ? "npx @modelcontextprotocol/server"
                          : "https://mcp.example.com/sse"
                      }
                      className="mono"
                      style={{
                        padding: "7px 10px",
                        borderRadius: "7px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "11.5px",
                      }}
                    />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                      SSRF &amp; stdio allowlist enforced server-side.
                    </span>
                    <button
                      type="submit"
                      disabled={mcpBusy}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        padding: "6px 12px",
                        borderRadius: "999px",
                        border: "none",
                        backgroundColor: "var(--bg-inverted)",
                        color: "var(--ink-inverted)",
                        fontSize: "11.5px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      <Plus size={12} /> Add Server
                    </button>
                  </div>
                </form>
              </div>

              {/* Tool Discovery & Invocation */}
              <div
                style={{
                  padding: "14px",
                  borderRadius: "10px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <Wrench size={14} />
                    <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                      Discovered Tools ({mcpTools.length})
                    </span>
                  </div>
                  <button
                    onClick={() => void discoverMcpTools(selectedServerId)}
                    disabled={mcpBusy}
                    style={{
                      padding: "5px 11px",
                      borderRadius: "999px",
                      border: "1px solid var(--border-hairline)",
                      backgroundColor: "transparent",
                      fontSize: "11.5px",
                      cursor: "pointer",
                    }}
                  >
                    tools/list
                  </button>
                </div>

                {mcpTools.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    {mcpTools.map((tool) => {
                      const active = selectedToolName === tool.name;
                      return (
                        <button
                          key={tool.name}
                          onClick={() => {
                            setSelectedToolName(tool.name);
                            setToolArgsText(DEFAULT_ARGS_BY_TOOL(tool.name, activeFile, projectId));
                          }}
                          title={tool.description}
                          className="mono"
                          style={{
                            padding: "5px 10px",
                            borderRadius: "999px",
                            fontSize: "11px",
                            cursor: "pointer",
                            backgroundColor: active ? "var(--bg-inverted)" : "var(--bg-surface)",
                            color: active ? "var(--ink-inverted)" : "var(--text-secondary)",
                            border: "1px solid var(--border-hairline)",
                          }}
                        >
                          {tool.name}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <input
                        type="text"
                        value={selectedToolName}
                        onChange={(e) => setSelectedToolName(e.target.value)}
                        className="mono"
                        style={{
                          flex: 1,
                          padding: "6px 9px",
                          borderRadius: "7px",
                          backgroundColor: "var(--bg-surface)",
                          border: "1px solid var(--border-hairline)",
                          fontSize: "11.5px",
                          marginRight: "8px",
                        }}
                      />
                      <button
                        onClick={() => void invokeMcpTool()}
                        disabled={mcpBusy}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "5px",
                          padding: "6px 14px",
                          borderRadius: "999px",
                          border: "none",
                          backgroundColor: "var(--bg-inverted)",
                          color: "var(--ink-inverted)",
                          fontSize: "11.5px",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        <Play size={11} /> tools/call
                      </button>
                    </div>
                    <textarea
                      value={toolArgsText}
                      onChange={(e) => setToolArgsText(e.target.value)}
                      rows={8}
                      className="mono"
                      style={{
                        padding: "9px",
                        borderRadius: "8px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "11px",
                        resize: "vertical",
                      }}
                    />
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                      LIVE JSON-RPC RESULT
                    </span>
                    <pre
                      className="mono"
                      style={{
                        margin: 0,
                        padding: "9px",
                        borderRadius: "8px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "11px",
                        lineHeight: 1.45,
                        height: "178px",
                        overflow: "auto",
                        whiteSpace: "pre-wrap",
                      }}
                    >
                      {mcpResult || "// Run tools/call to inspect JSON-RPC response"}
                    </pre>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ================= A2A TAB ================= */}
          {tab === "a2a" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              {a2aError && (
                <div
                  className="mono"
                  style={{
                    padding: "9px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--border-active)",
                    backgroundColor: "var(--bg-elevated)",
                    fontSize: "11.5px",
                  }}
                >
                  {a2aError}
                </div>
              )}

              {/* ANSA Agent Card */}
              <div
                style={{
                  padding: "14px",
                  borderRadius: "10px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <Bot size={15} />
                    <span style={{ fontSize: "13px", fontWeight: 600 }}>
                      ANSA Agent Card ({"/.well-known/agent.json"})
                    </span>
                  </div>
                  <button
                    onClick={() => void loadA2aData()}
                    style={{
                      background: "transparent",
                      border: "1px solid var(--border-hairline)",
                      borderRadius: "6px",
                      padding: "4px 9px",
                      fontSize: "11px",
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                    }}
                  >
                    <RefreshCw size={11} /> Reload Card
                  </button>
                </div>

                {ansaCard ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", fontSize: "12px" }}>
                      <span>
                        <strong>{ansaCard.displayName || ansaCard.name}</strong>{" "}
                        <span className="mono" style={{ color: "var(--text-muted)" }}>
                          v{ansaCard.version}
                        </span>
                      </span>
                      {ansaCard.protocolVersion && (
                        <span className="mono" style={{ color: "var(--text-muted)" }}>
                          A2A {ansaCard.protocolVersion}
                        </span>
                      )}
                      <span className="mono" style={{ color: "var(--text-secondary)" }}>
                        {ansaCard.url}
                      </span>
                    </div>
                    <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                      {ansaCard.description}
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                      {ansaCard.skills?.map((sk) => (
                        <button
                          key={sk.id}
                          onClick={() => setTaskSkill(sk.id)}
                          title={sk.description}
                          className="mono"
                          style={{
                            padding: "4px 9px",
                            borderRadius: "999px",
                            fontSize: "10.5px",
                            cursor: "pointer",
                            backgroundColor:
                              taskSkill === sk.id ? "var(--bg-inverted)" : "var(--bg-surface)",
                            color:
                              taskSkill === sk.id ? "var(--ink-inverted)" : "var(--text-secondary)",
                            border: "1px solid var(--border-hairline)",
                          }}
                        >
                          {sk.id}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Agent card not loaded yet (start SPACE server or Vercel deployment).
                  </div>
                )}
              </div>

              {/* Register External Agent + Submit Task */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
                <form
                  onSubmit={(e) => void registerA2aAgent(e)}
                  style={{
                    padding: "12px",
                    borderRadius: "10px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <div style={{ fontSize: "11px", color: "var(--text-muted)", letterSpacing: "0.08em" }}>
                    EXTERNAL A2A AGENTS ({a2aAgents.length})
                  </div>
                  <input
                    type="text"
                    value={newAgentName}
                    onChange={(e) => setNewAgentName(e.target.value)}
                    placeholder="Remote Agent Name"
                    style={{
                      padding: "7px 10px",
                      borderRadius: "7px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "12px",
                    }}
                  />
                  <input
                    type="url"
                    value={newAgentUrl}
                    onChange={(e) => setNewAgentUrl(e.target.value)}
                    placeholder="https://agent.example.com/.well-known/agent.json"
                    className="mono"
                    style={{
                      padding: "7px 10px",
                      borderRadius: "7px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "11.5px",
                    }}
                  />
                  <button
                    type="submit"
                    disabled={a2aBusy}
                    style={{
                      alignSelf: "flex-end",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      padding: "6px 12px",
                      borderRadius: "999px",
                      border: "none",
                      backgroundColor: "var(--bg-inverted)",
                      color: "var(--ink-inverted)",
                      fontSize: "11.5px",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    <Plus size={12} /> Register Agent
                  </button>

                  <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "4px" }}>
                    <button
                      type="button"
                      onClick={() => setSelectedAgentId("")}
                      style={{
                        textAlign: "left",
                        padding: "7px 9px",
                        borderRadius: "7px",
                        cursor: "pointer",
                        backgroundColor: !selectedAgentId ? "var(--bg-elevated)" : "transparent",
                        border: !selectedAgentId
                          ? "1px solid var(--border-active)"
                          : "1px solid var(--border-hairline)",
                        fontSize: "11.5px",
                      }}
                    >
                      Local ANSA Agent (default)
                    </button>
                    {a2aAgents.map((ag) => (
                      <button
                        type="button"
                        key={ag.id}
                        onClick={() => setSelectedAgentId(ag.id)}
                        style={{
                          textAlign: "left",
                          padding: "7px 9px",
                          borderRadius: "7px",
                          cursor: "pointer",
                          backgroundColor:
                            selectedAgentId === ag.id ? "var(--bg-elevated)" : "transparent",
                          border:
                            selectedAgentId === ag.id
                              ? "1px solid var(--border-active)"
                              : "1px solid var(--border-hairline)",
                          fontSize: "11.5px",
                        }}
                      >
                        <div style={{ fontWeight: 600 }}>{ag.name}</div>
                        <div className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                          {ag.card_url || ag.agent_card?.url}
                        </div>
                      </button>
                    ))}
                  </div>
                </form>

                {/* Task Submission & Lifecycle */}
                <div
                  style={{
                    padding: "12px",
                    borderRadius: "10px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <div style={{ fontSize: "11px", color: "var(--text-muted)", letterSpacing: "0.08em" }}>
                    SUBMIT &amp; INSPECT A2A TASK
                  </div>
                  <input
                    type="text"
                    value={taskSkill}
                    onChange={(e) => setTaskSkill(e.target.value)}
                    placeholder="Skill ID"
                    className="mono"
                    style={{
                      padding: "7px 10px",
                      borderRadius: "7px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "11.5px",
                    }}
                  />
                  <textarea
                    value={taskPrompt}
                    onChange={(e) => setTaskPrompt(e.target.value)}
                    rows={3}
                    style={{
                      padding: "8px 10px",
                      borderRadius: "7px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "12px",
                      resize: "vertical",
                    }}
                  />
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                      Target: {selectedAgentId ? "External Agent" : "ANSA"}
                    </span>
                    <button
                      onClick={() => void submitA2aTask()}
                      disabled={a2aBusy}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        padding: "6px 13px",
                        borderRadius: "999px",
                        border: "none",
                        backgroundColor: "var(--bg-inverted)",
                        color: "var(--ink-inverted)",
                        fontSize: "11.5px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      <Play size={11} /> Submit Task
                    </button>
                  </div>

                  {a2aTasks.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "4px" }}>
                      {a2aTasks.map((t) => (
                        <div
                          key={t.id}
                          style={{
                            padding: "7px 9px",
                            borderRadius: "7px",
                            backgroundColor: "var(--bg-surface)",
                            border:
                              activeTask?.id === t.id
                                ? "1px solid var(--border-active)"
                                : "1px solid var(--border-hairline)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "8px",
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => setActiveTask(t)}
                            style={{
                              background: "transparent",
                              border: "none",
                              padding: 0,
                              textAlign: "left",
                              color: "inherit",
                              cursor: "pointer",
                              minWidth: 0,
                              flex: 1,
                            }}
                          >
                            <div className="mono" style={{ fontSize: "11px", fontWeight: 600 }}>
                              {t.id.slice(0, 12)} · {t.status.toUpperCase()}
                            </div>
                          </button>
                          <div style={{ display: "flex", gap: "5px" }}>
                            <button
                              onClick={() => void inspectA2aTask(t.id)}
                              style={{
                                padding: "3px 8px",
                                borderRadius: "6px",
                                border: "1px solid var(--border-hairline)",
                                background: "transparent",
                                fontSize: "10.5px",
                                cursor: "pointer",
                              }}
                            >
                              Poll
                            </button>
                            {t.status !== "cancelled" && t.status !== "completed" && (
                              <button
                                onClick={() => void cancelA2aTask(t.id)}
                                style={{
                                  padding: "3px 8px",
                                  borderRadius: "6px",
                                  border: "1px solid var(--border-hairline)",
                                  background: "transparent",
                                  fontSize: "10.5px",
                                  cursor: "pointer",
                                }}
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {activeTask && (
                    <pre
                      className="mono"
                      style={{
                        margin: 0,
                        padding: "8px",
                        borderRadius: "7px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "10.5px",
                        maxHeight: "150px",
                        overflow: "auto",
                        whiteSpace: "pre-wrap",
                      }}
                    >
                      {JSON.stringify(activeTask, null, 2)}
                    </pre>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ================= LSP TAB ================= */}
          {tab === "lsp" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              {lspError && (
                <div
                  className="mono"
                  style={{
                    padding: "9px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--border-active)",
                    backgroundColor: "var(--bg-elevated)",
                    fontSize: "11.5px",
                  }}
                >
                  {lspError}
                </div>
              )}

              {/* LSP Status + WS State */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
                <div
                  style={{
                    padding: "12px",
                    borderRadius: "10px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "7px" }}>
                      <Cpu size={14} />
                      <span style={{ fontSize: "12px", fontWeight: 600 }}>LSP Provider Status</span>
                    </div>
                    <select
                      value={lspLanguage}
                      onChange={(e) => {
                        const lang = e.target.value as SystemsLanguage;
                        setLspLanguage(lang);
                        void fetchLspStatus(lang);
                      }}
                      className="mono"
                      style={{
                        padding: "4px 8px",
                        borderRadius: "6px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "11px",
                      }}
                    >
                      <option
                        value="c"
                        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        c (clangd)
                      </option>
                      <option
                        value="cpp"
                        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        cpp (clangd)
                      </option>
                      <option
                        value="rust"
                        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        rust (rust-analyzer)
                      </option>
                      <option
                        value="fullstack"
                        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        fullstack (ts-ls)
                      </option>
                      <option
                        value="rtl"
                        style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        rtl (verible-verilog-ls)
                      </option>
                    </select>
                  </div>

                  {lspStatus ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "12px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ color: "var(--text-muted)" }}>Provider Mode</span>
                        <span
                          className="mono"
                          style={{
                            padding: "2px 8px",
                            borderRadius: "999px",
                            fontSize: "10.5px",
                            backgroundColor:
                              lspStatus.provider === "native-lsp"
                                ? "var(--bg-inverted)"
                                : "var(--bg-elevated)",
                            color:
                              lspStatus.provider === "native-lsp"
                                ? "var(--ink-inverted)"
                                : "var(--text-primary)",
                            border: "1px solid var(--border-hairline)",
                          }}
                        >
                          {lspStatus.provider}
                        </span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ color: "var(--text-muted)" }}>Binary</span>
                        <span className="mono" style={{ fontSize: "11px" }}>
                          {resolvedLspBinary}
                        </span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ color: "var(--text-muted)" }}>Active / Max Processes</span>
                        <span className="mono" style={{ fontSize: "11px" }}>
                          {lspStatus.activeProcesses} / {lspStatus.maxProcesses}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                      Loading `/api/lsp/status`...
                    </div>
                  )}
                </div>

                {/* WebSocket Bridge Monitor */}
                <div
                  style={{
                    padding: "12px",
                    borderRadius: "10px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "7px" }}>
                      {wsState === "connected" ? <Wifi size={14} /> : <WifiOff size={14} />}
                      <span style={{ fontSize: "12px", fontWeight: 600 }}>LSP WebSocket Bridge</span>
                    </div>
                    <button
                      onClick={() => void toggleLspWebSocket()}
                      style={{
                        padding: "4px 11px",
                        borderRadius: "999px",
                        border: "1px solid var(--border-hairline)",
                        backgroundColor:
                          wsState === "connected" ? "var(--bg-inverted)" : "transparent",
                        color:
                          wsState === "connected" ? "var(--ink-inverted)" : "var(--text-primary)",
                        fontSize: "11px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {wsState === "connected" ? "Disconnect" : "Connect WS"}
                    </button>
                  </div>
                  <div className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                    State: <strong style={{ color: "var(--text-primary)" }}>{wsState}</strong> ·{" "}
                    {wsEndpointPreview || "HTTP RPC fallback mode"}
                  </div>
                  <pre
                    className="mono"
                    style={{
                      margin: 0,
                      padding: "7px",
                      borderRadius: "7px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "10px",
                      height: "68px",
                      overflow: "auto",
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {wsLog.length > 0
                      ? wsLog.join("\n")
                      : "// Click 'Connect WS' to test /ws/lsp JSON-RPC framing."}
                  </pre>
                </div>
              </div>

              {/* HTTP RPC Probes */}
              <div
                style={{
                  padding: "14px",
                  borderRadius: "10px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "7px" }}>
                    <Activity size={14} />
                    <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                      LSP Probes ({activeFile?.path || "active buffer"})
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <label style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                      Line
                      <input
                        type="number"
                        min={0}
                        value={lspLine}
                        onChange={(e) => setLspLine(Math.max(0, Number(e.target.value)))}
                        className="mono"
                        style={{
                          width: "52px",
                          marginLeft: "5px",
                          padding: "3px 6px",
                          borderRadius: "6px",
                          backgroundColor: "var(--bg-surface)",
                          border: "1px solid var(--border-hairline)",
                          fontSize: "11px",
                        }}
                      />
                    </label>
                    <label style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                      Col
                      <input
                        type="number"
                        min={0}
                        value={lspChar}
                        onChange={(e) => setLspChar(Math.max(0, Number(e.target.value)))}
                        className="mono"
                        style={{
                          width: "52px",
                          marginLeft: "5px",
                          padding: "3px 6px",
                          borderRadius: "6px",
                          backgroundColor: "var(--bg-surface)",
                          border: "1px solid var(--border-hairline)",
                          fontSize: "11px",
                        }}
                      />
                    </label>
                  </div>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: "7px" }}>
                  {(
                    [
                      { method: "textDocument/publishDiagnostics", label: "Diagnostics" },
                      { method: "textDocument/hover", label: "Hover" },
                      { method: "textDocument/completion", label: "Completion" },
                      { method: "textDocument/documentSymbol", label: "Document Symbols" },
                    ] as const
                  ).map((probe) => (
                    <button
                      key={probe.method}
                      onClick={() => void runLspProbe(probe.method)}
                      disabled={lspBusy}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        padding: "6px 12px",
                        borderRadius: "999px",
                        border: "1px solid var(--border-hairline)",
                        backgroundColor: "var(--bg-surface)",
                        fontSize: "11.5px",
                        cursor: "pointer",
                      }}
                    >
                      <CheckCircle2 size={12} /> {probe.label}
                    </button>
                  ))}
                </div>

                <pre
                  className="mono"
                  style={{
                    margin: 0,
                    padding: "10px",
                    borderRadius: "8px",
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-hairline)",
                    fontSize: "11px",
                    lineHeight: 1.45,
                    height: "190px",
                    overflow: "auto",
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {lspProbeOutput || "// Run an LSP probe above to inspect diagnostics, hover, completions, or symbols."}
                </pre>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
