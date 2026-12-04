import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { apiClient, subscribeJobEventsStream } from "../lib/apiClient";
import type {
  AgentRunRecord,
  ExecutionJob,
  WorkerCapabilities,
  WorkerJobEvent,
  WorkspaceFile,
} from "../core/types";

export interface WorkerJobsDrawerProps {
  open: boolean;
  onClose: () => void;
  projectId?: string | null;
  orgId?: string;
  activeFile: WorkspaceFile;
}

export const WorkerJobsDrawer: React.FC<WorkerJobsDrawerProps> = ({
  open,
  onClose,
  projectId,
  orgId,
  activeFile,
}) => {
  const [activeTab, setActiveTab] = useState<"worker" | "agents">("worker");
  const [capabilities, setCapabilities] = useState<WorkerCapabilities | null>(null);
  const [jobs, setJobs] = useState<ExecutionJob[]>([]);
  const [activeJob, setActiveJob] = useState<ExecutionJob | null>(null);
  const [jobKind, setJobKind] = useState<string>("compile");
  const [jobArgs, setJobArgs] = useState<string>("");
  const [submittingJob, setSubmittingJob] = useState(false);

  const [agentRuns, setAgentRuns] = useState<AgentRunRecord[]>([]);
  const [activeRun, setActiveRun] = useState<AgentRunRecord | null>(null);
  const [agentGoal, setAgentGoal] = useState<string>(
    "Audit bounds, fix static findings, and verify compilation"
  );
  const [runningAgent, setRunningAgent] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const unsubRef = useRef<(() => void) | null>(null);
  const activeJobIdRef = useRef<string | null>(null);
  activeJobIdRef.current = activeJob?.id ?? null;
  const activeRunIdRef = useRef<string | null>(null);
  activeRunIdRef.current = activeRun?.id ?? null;

  const cleanupStream = () => {
    if (unsubRef.current) {
      unsubRef.current();
      unsubRef.current = null;
    }
  };

  useEffect(() => () => cleanupStream(), []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const loadWorkerState = useCallback(async () => {
    try {
      const [capsRes, jobsRes, runsRes] = await Promise.allSettled([
        apiClient.get<WorkerCapabilities>("/api/workers/capabilities", { orgId }),
        apiClient.get<{ jobs?: ExecutionJob[] } | ExecutionJob[]>(
          projectId
            ? `/api/workers/jobs?projectId=${encodeURIComponent(projectId)}`
            : "/api/workers/jobs",
          { orgId }
        ),
        apiClient.get<{ runs?: AgentRunRecord[] } | AgentRunRecord[]>(
          projectId
            ? `/api/agents/runs?projectId=${encodeURIComponent(projectId)}`
            : "/api/agents/runs",
          { orgId }
        ),
      ]);

      if (capsRes.status === "fulfilled") {
        setCapabilities(capsRes.value);
      }
      if (jobsRes.status === "fulfilled") {
        const list = Array.isArray(jobsRes.value)
          ? jobsRes.value
          : jobsRes.value.jobs ?? [];
        setJobs(list);
        if (!activeJobIdRef.current && list.length > 0) {
          setActiveJob(list[0]);
        }
      }
      if (runsRes.status === "fulfilled") {
        const runs = Array.isArray(runsRes.value)
          ? runsRes.value
          : runsRes.value.runs ?? [];
        setAgentRuns(runs);
        if (!activeRunIdRef.current && runs.length > 0) {
          setActiveRun(runs[0]);
        }
      }
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Worker service unreachable"
      );
    }
  }, [orgId, projectId]);

  useEffect(() => {
    if (open) {
      void loadWorkerState();
    }
  }, [open, loadWorkerState]);

  const attachJobStream = (jobId: string) => {
    cleanupStream();
    unsubRef.current = subscribeJobEventsStream(
      jobId,
      (ev: WorkerJobEvent) => {
        setActiveJob((prev) => {
          if (!prev || prev.id !== jobId) return prev;
          if (ev.type === "stdout") {
            return { ...prev, stdout: `${prev.stdout}${String(ev.data ?? "")}` };
          }
          if (ev.type === "stderr") {
            return { ...prev, stderr: `${prev.stderr}${String(ev.data ?? "")}` };
          }
          if (ev.type === "status" && typeof ev.data === "object" && ev.data !== null) {
            const payload = ev.data as Partial<ExecutionJob>;
            return { ...prev, ...payload };
          }
          if (ev.type === "done" && typeof ev.data === "object" && ev.data !== null) {
            const payload = ev.data as Partial<ExecutionJob>;
            return { ...prev, ...payload };
          }
          return prev;
        });

        if (ev.type === "done") {
          cleanupStream();
          void apiClient
            .get<{ job?: ExecutionJob } | ExecutionJob>(
              `/api/workers/jobs/${encodeURIComponent(jobId)}`,
              { orgId }
            )
            .then((res) => {
              const latest = "job" in res && res.job ? res.job : (res as ExecutionJob);
              setActiveJob(latest);
              setJobs((prev) => [latest, ...prev.filter((j) => j.id !== latest.id)]);
            })
            .catch(() => {});
        }
      },
      () => {
        // Stream closed or fallback completed
      },
      orgId
    );
  };

  const handleSubmitJob = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingJob(true);
    setErrorMsg(null);
    try {
      const argsList = jobArgs
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const finalArgs =
        argsList.length > 0
          ? argsList.includes(activeFile.path)
            ? argsList
            : [...argsList, activeFile.path]
          : undefined;
      const res = await apiClient.post<{ job?: ExecutionJob } | ExecutionJob>(
        "/api/workers/jobs",
        {
          projectId: projectId || undefined,
          kind: jobKind,
          language: activeFile.language,
          entryFile: activeFile.path,
          content: activeFile.content,
          args: finalArgs,
          async: true,
        },
        { orgId }
      );
      const created = "job" in res && res.job ? res.job : (res as ExecutionJob);
      setActiveJob(created);
      setJobs((prev) => [created, ...prev.filter((j) => j.id !== created.id)]);

      if (created.status === "queued" || created.status === "running") {
        attachJobStream(created.id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to submit job");
    } finally {
      setSubmittingJob(false);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      const res = await apiClient.post<{ job?: ExecutionJob } | ExecutionJob>(
        `/api/workers/jobs/${encodeURIComponent(jobId)}/cancel`,
        {},
        { orgId }
      );
      const updated = "job" in res && res.job ? res.job : (res as ExecutionJob);
      setActiveJob(updated);
      setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
      cleanupStream();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Cancel failed");
    }
  };

  const handleTriggerAgentRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentGoal.trim()) return;
    setRunningAgent(true);
    setErrorMsg(null);
    try {
      const res = await apiClient.post<{ run?: AgentRunRecord } | AgentRunRecord>(
        "/api/agents/runs",
        {
          projectId: projectId || undefined,
          goal: agentGoal.trim(),
          track: activeFile.language,
          entryFile: activeFile.path,
          code: activeFile.content,
        },
        { orgId }
      );
      const created = "run" in res && res.run ? res.run : (res as AgentRunRecord);
      setActiveRun(created);
      setAgentRuns((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Verified agent run failed"
      );
    } finally {
      setRunningAgent(false);
    }
  };

  if (!open) return null;

  const detectedTools = capabilities
    ? Object.entries(capabilities.tools || {})
    : [];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Isolated Workers and Verified Agent Runs"
      style={{
        position: "fixed",
        right: 0,
        top: "56px",
        bottom: 0,
        width: "min(560px, 100vw)",
        backgroundColor: "var(--bg-surface)",
        borderLeft: "1px solid var(--border-active)",
        zIndex: 55,
        display: "flex",
        flexDirection: "column",
        boxShadow: "-12px 0 32px rgba(0, 0, 0, 0.35)",
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: "12px 16px",
          borderBottom: "1px solid var(--border-hairline)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <Terminal size={15} />
          <span style={{ fontSize: "13px", fontWeight: 600 }}>
            Isolated Workers &amp; Verified Execution
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <button
            type="button"
            onClick={() => void loadWorkerState()}
            title="Refresh worker status"
            style={{
              border: "1px solid var(--border-hairline)",
              borderRadius: "6px",
              padding: "5px",
              background: "transparent",
              color: "var(--text-secondary)",
              cursor: "pointer",
            }}
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close worker drawer"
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
      </div>

      {/* Capabilities Strip */}
      <div
        style={{
          padding: "10px 16px",
          backgroundColor: "var(--bg-canvas)",
          borderBottom: "1px solid var(--border-hairline)",
          display: "flex",
          flexDirection: "column",
          gap: "6px",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "8px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <Cpu size={12} style={{ color: "var(--text-muted)" }} />
            <span className="mono" style={{ fontSize: "11px", fontWeight: 600 }}>
              {capabilities?.isolationMode ?? "isolated-subprocess"}
            </span>
          </div>
          <span className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
            {capabilities
              ? `${capabilities.limits.memoryMb} MB · ${capabilities.limits.cpus} CPU · ${Math.round(capabilities.limits.timeoutMs / 1000)}s limit`
              : "Limits unavailable (offline)"}
          </span>
        </div>

        {detectedTools.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
            {detectedTools.map(([tool, avail]) => (
              <span
                key={tool}
                className="mono"
                style={{
                  fontSize: "10px",
                  padding: "1px 6px",
                  borderRadius: "999px",
                  border: "1px solid var(--border-hairline)",
                  backgroundColor: avail ? "var(--bg-elevated)" : "transparent",
                  color: avail ? "var(--text-primary)" : "var(--text-muted)",
                  opacity: avail ? 1 : 0.55,
                }}
              >
                {tool} {avail ? "✓" : "—"}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Mode Switch Tabs */}
      <div
        style={{
          display: "flex",
          gap: "4px",
          padding: "8px 16px",
          borderBottom: "1px solid var(--border-hairline)",
        }}
      >
        <button
          type="button"
          onClick={() => setActiveTab("worker")}
          style={{
            padding: "5px 12px",
            borderRadius: "999px",
            border: "none",
            backgroundColor:
              activeTab === "worker" ? "var(--bg-inverted)" : "transparent",
            color:
              activeTab === "worker"
                ? "var(--ink-inverted)"
                : "var(--text-secondary)",
            fontSize: "11.5px",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          Execution Worker ({jobs.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("agents")}
          style={{
            padding: "5px 12px",
            borderRadius: "999px",
            border: "none",
            backgroundColor:
              activeTab === "agents" ? "var(--bg-inverted)" : "transparent",
            color:
              activeTab === "agents"
                ? "var(--ink-inverted)"
                : "var(--text-secondary)",
            fontSize: "11.5px",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          Verified Multi-Agent Runs ({agentRuns.length})
        </button>
      </div>

      {errorMsg && (
        <div
          className="mono"
          style={{
            margin: "10px 16px 0",
            padding: "8px 10px",
            borderRadius: "8px",
            backgroundColor: "var(--bg-elevated)",
            border: "1px solid var(--border-active)",
            fontSize: "11px",
            color: "var(--text-primary)",
          }}
        >
          {errorMsg}
        </div>
      )}

      {/* Content */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "14px 16px",
          display: "flex",
          flexDirection: "column",
          gap: "14px",
        }}
      >
        {activeTab === "worker" ? (
          <>
            <form
              onSubmit={(e) => void handleSubmitJob(e)}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                padding: "12px",
                borderRadius: "10px",
                backgroundColor: "var(--bg-canvas)",
                border: "1px solid var(--border-hairline)",
              }}
            >
              <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                Active target: <span className="mono">{activeFile.path}</span> ({activeFile.language})
              </div>
              <div style={{ display: "flex", gap: "6px" }}>
                <select
                  aria-label="Job Kind"
                  value={jobKind}
                  onChange={(e) => setJobKind(e.target.value)}
                  style={{
                    padding: "6px 8px",
                    borderRadius: "6px",
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-hairline)",
                    color: "var(--text-primary)",
                    fontSize: "12px",
                  }}
                >
                  <option value="compile" style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}>Compile / Check</option>
                  <option value="lint" style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}>Static Lint</option>
                  <option value="test" style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}>Run Tests</option>
                  <option value="simulate" style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}>RTL Simulate</option>
                </select>
                <input
                  value={jobArgs}
                  onChange={(e) => setJobArgs(e.target.value)}
                  placeholder="Safe flags (e.g. -O2 -Wall)"
                  className="mono"
                  style={{
                    flex: 1,
                    padding: "6px 8px",
                    borderRadius: "6px",
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-hairline)",
                    fontSize: "11.5px",
                  }}
                />
                <button
                  type="submit"
                  disabled={submittingJob}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "6px 12px",
                    borderRadius: "6px",
                    border: "none",
                    backgroundColor: "var(--bg-inverted)",
                    color: "var(--ink-inverted)",
                    fontSize: "11.5px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  <Play size={12} />
                  <span>{submittingJob ? "Running..." : "Run"}</span>
                </button>
              </div>
            </form>

            {activeJob && (
              <div
                style={{
                  borderRadius: "10px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-active)",
                  padding: "12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span
                      className="mono"
                      style={{
                        fontSize: "10.5px",
                        padding: "2px 7px",
                        borderRadius: "999px",
                        backgroundColor: "var(--bg-inverted)",
                        color: "var(--ink-inverted)",
                        fontWeight: 600,
                        textTransform: "uppercase",
                      }}
                    >
                      {activeJob.status}
                    </span>
                    <span className="mono" style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
                      exit={activeJob.exit_code ?? "—"}
                    </span>
                    {typeof activeJob.duration_ms === "number" && (
                      <span className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                        {activeJob.duration_ms}ms
                      </span>
                    )}
                  </div>

                  {(activeJob.status === "queued" || activeJob.status === "running") && (
                    <button
                      type="button"
                      onClick={() => void handleCancelJob(activeJob.id)}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                        padding: "3px 8px",
                        borderRadius: "6px",
                        border: "1px solid var(--border-active)",
                        background: "transparent",
                        color: "var(--text-primary)",
                        fontSize: "11px",
                        cursor: "pointer",
                      }}
                    >
                      <Square size={10} />
                      <span>Cancel</span>
                    </button>
                  )}
                </div>

                {activeJob.command && (
                  <div className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                    $ {activeJob.command}
                  </div>
                )}

                <pre
                  className="mono"
                  style={{
                    margin: 0,
                    padding: "10px",
                    borderRadius: "6px",
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-hairline)",
                    fontSize: "11px",
                    lineHeight: 1.5,
                    maxHeight: "200px",
                    overflow: "auto",
                    whiteSpace: "pre-wrap",
                    color: "var(--text-primary)",
                  }}
                >
                  {activeJob.stdout || activeJob.stderr
                    ? `${activeJob.stdout ? activeJob.stdout : ""}${
                        activeJob.stderr ? `\n[stderr]\n${activeJob.stderr}` : ""
                      }`
                    : "(no output yet)"}
                </pre>
              </div>
            )}

            {/* Job History */}
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <div style={{ fontSize: "10.5px", fontWeight: 700, color: "var(--text-muted)", letterSpacing: "0.08em" }}>
                RECENT JOBS
              </div>
              {jobs.length === 0 ? (
                <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                  No worker jobs executed yet.
                </div>
              ) : (
                jobs.map((job) => (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => setActiveJob(job)}
                    style={{
                      textAlign: "left",
                      padding: "8px 10px",
                      borderRadius: "8px",
                      backgroundColor:
                        activeJob?.id === job.id
                          ? "var(--bg-elevated)"
                          : "var(--bg-canvas)",
                      border:
                        activeJob?.id === job.id
                          ? "1px solid var(--border-active)"
                          : "1px solid var(--border-hairline)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      cursor: "pointer",
                    }}
                  >
                    <div className="mono" style={{ fontSize: "11px" }}>
                      {job.kind} · {job.language || "auto"}
                    </div>
                    <div className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                      {job.status} (exit {job.exit_code ?? "—"})
                    </div>
                  </button>
                ))
              )}
            </div>
          </>
        ) : (
          <>
            <form
              onSubmit={(e) => void handleTriggerAgentRun(e)}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                padding: "12px",
                borderRadius: "10px",
                backgroundColor: "var(--bg-canvas)",
                border: "1px solid var(--border-hairline)",
              }}
            >
              <label style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                5-Stage Pipeline Goal ({activeFile.path})
              </label>
              <textarea
                value={agentGoal}
                onChange={(e) => setAgentGoal(e.target.value)}
                rows={2}
                style={{
                  width: "100%",
                  padding: "7px 9px",
                  borderRadius: "6px",
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-hairline)",
                  fontSize: "12px",
                  resize: "vertical",
                }}
              />
              <button
                type="submit"
                disabled={runningAgent}
                style={{
                  alignSelf: "flex-end",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "6px 12px",
                  borderRadius: "6px",
                  border: "none",
                  backgroundColor: "var(--bg-inverted)",
                  color: "var(--ink-inverted)",
                  fontSize: "11.5px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <ShieldCheck size={13} />
                <span>
                  {runningAgent ? "Executing 5 Stages..." : "Run Verified Pipeline"}
                </span>
              </button>
            </form>

            {activeRun && (
              <div
                style={{
                  padding: "12px",
                  borderRadius: "10px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-active)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                {/* Verification Receipt Badge */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    {activeRun.verification_receipt?.verifiedExecution ? (
                      <ShieldCheck size={15} />
                    ) : (
                      <ShieldAlert size={15} />
                    )}
                    <span
                      className="mono"
                      style={{
                        fontSize: "11px",
                        fontWeight: 700,
                        padding: "2px 8px",
                        borderRadius: "999px",
                        backgroundColor: activeRun.verification_receipt?.verifiedExecution
                          ? "var(--bg-inverted)"
                          : "var(--bg-elevated)",
                        color: activeRun.verification_receipt?.verifiedExecution
                          ? "var(--ink-inverted)"
                          : "var(--text-primary)",
                        border: "1px solid var(--border-active)",
                      }}
                    >
                      {activeRun.verification_receipt?.verifiedExecution
                        ? "VERIFIED EXECUTION"
                        : "STATIC-ONLY (UNVERIFIED)"}
                    </span>
                  </div>
                  <span className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                    scope: {activeRun.verification_receipt?.verificationScope}
                  </span>
                </div>

                {/* 5 Stages */}
                <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
                  {(activeRun.stages ?? []).map((st) => (
                    <div
                      key={st.stage}
                      style={{
                        padding: "7px 9px",
                        borderRadius: "6px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <CheckCircle2 size={12} />
                          <span className="mono" style={{ fontSize: "11.5px", fontWeight: 600 }}>
                            {st.stage}
                          </span>
                        </div>
                        <div style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px" }}>
                          {st.detail}
                        </div>
                      </div>
                      <div style={{ textAlign: "right", flexShrink: 0 }}>
                        <div className="mono" style={{ fontSize: "10px", fontWeight: 600 }}>
                          {st.status.toUpperCase()}
                        </div>
                        <div className="mono" style={{ fontSize: "9.5px", color: "var(--text-muted)" }}>
                          {st.durationMs}ms
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* SHA-256 Receipt */}
                {activeRun.verification_receipt && (
                  <div
                    className="mono"
                    style={{
                      padding: "8px 10px",
                      borderRadius: "6px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "10px",
                      lineHeight: 1.55,
                      color: "var(--text-secondary)",
                      wordBreak: "break-all",
                    }}
                  >
                    <div>RECEIPT ID: {activeRun.verification_receipt.runId}</div>
                    <div>INPUT SHA-256: {activeRun.verification_receipt.inputSha256}</div>
                    <div>OUTPUT SHA-256: {activeRun.verification_receipt.outputSha256}</div>
                    <div>
                      EXIT CODES:{" "}
                      {JSON.stringify(activeRun.verification_receipt.toolExitCodes)}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Agent Run History */}
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <div style={{ fontSize: "10.5px", fontWeight: 700, color: "var(--text-muted)", letterSpacing: "0.08em" }}>
                VERIFICATION HISTORY
              </div>
              {agentRuns.map((run) => (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => setActiveRun(run)}
                  style={{
                    textAlign: "left",
                    padding: "8px 10px",
                    borderRadius: "8px",
                    backgroundColor:
                      activeRun?.id === run.id
                        ? "var(--bg-elevated)"
                        : "var(--bg-canvas)",
                    border:
                      activeRun?.id === run.id
                        ? "1px solid var(--border-active)"
                        : "1px solid var(--border-hairline)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    cursor: "pointer",
                  }}
                >
                  <span style={{ fontSize: "11.5px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {run.goal}
                  </span>
                  <span className="mono" style={{ fontSize: "10px", color: "var(--text-muted)", flexShrink: 0 }}>
                    {run.verification_receipt?.verifiedExecution ? "VERIFIED" : "STATIC"}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
