import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  GitBranch,
  GitCommit,
  Plus,
  RefreshCw,
} from "lucide-react";
import { apiClient } from "../lib/apiClient";
import type {
  GitBranchInfo,
  GitCommitInfo,
  GitFileStatus,
  GitStatusReport,
} from "../core/types";

export interface GitWorkflowPanelProps {
  projectId: string | null;
  orgId?: string;
  onRefreshProject?: () => void;
}

export const GitWorkflowPanel: React.FC<GitWorkflowPanelProps> = ({
  projectId,
  orgId,
  onRefreshProject,
}) => {
  const [status, setStatus] = useState<GitStatusReport | null>(null);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [commits, setCommits] = useState<GitCommitInfo[]>([]);
  const [diffText, setDiffText] = useState<string>("");
  const [commitMessage, setCommitMessage] = useState<string>("");
  const [newBranchName, setNewBranchName] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadGitState = useCallback(async () => {
    if (!projectId) {
      setStatus(null);
      setBranches([]);
      setCommits([]);
      setDiffText("");
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const base = `/api/projects/${encodeURIComponent(projectId)}/git`;
      const statusRes = await apiClient.get<GitStatusReport>(`${base}/status`, {
        orgId,
      });
      setStatus(statusRes);

      if (statusRes.initialized) {
        const [diffRes, logRes, branchRes] = await Promise.allSettled([
          apiClient.get<{ diff?: string } | string>(`${base}/diff`, { orgId }),
          apiClient.get<{ commits?: GitCommitInfo[] } | GitCommitInfo[]>(
            `${base}/log`,
            { orgId }
          ),
          apiClient.get<{ branches?: GitBranchInfo[] } | GitBranchInfo[]>(
            `${base}/branches`,
            { orgId }
          ),
        ]);

        if (diffRes.status === "fulfilled") {
          const val = diffRes.value;
          setDiffText(typeof val === "string" ? val : val.diff ?? "");
        }
        if (logRes.status === "fulfilled") {
          const val = logRes.value;
          setCommits(Array.isArray(val) ? val : val.commits ?? []);
        }
        if (branchRes.status === "fulfilled") {
          const val = branchRes.value;
          setBranches(Array.isArray(val) ? val : val.branches ?? []);
        }
      } else {
        setBranches([]);
        setCommits([]);
        setDiffText("");
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to load Git status"
      );
    } finally {
      setLoading(false);
    }
  }, [projectId, orgId]);

  useEffect(() => {
    void loadGitState();
  }, [loadGitState]);

  const handleInitRepo = async () => {
    if (!projectId) return;
    try {
      await apiClient.post(
        `/api/projects/${encodeURIComponent(projectId)}/git/init`,
        {},
        { orgId }
      );
      await loadGitState();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "git init failed");
    }
  };

  const handleStage = async (paths?: string[]) => {
    if (!projectId) return;
    try {
      await apiClient.post(
        `/api/projects/${encodeURIComponent(projectId)}/git/stage`,
        paths ? { paths } : { all: true },
        { orgId }
      );
      await loadGitState();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "git stage failed");
    }
  };

  const handleCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectId || !commitMessage.trim()) return;
    try {
      await apiClient.post(
        `/api/projects/${encodeURIComponent(projectId)}/git/commit`,
        { message: commitMessage.trim() },
        { orgId }
      );
      setCommitMessage("");
      await loadGitState();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "git commit failed");
    }
  };

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newBranchName.trim();
    if (!projectId || !name) return;
    try {
      await apiClient.post(
        `/api/projects/${encodeURIComponent(projectId)}/git/branch`,
        { name, checkout: true },
        { orgId }
      );
      setNewBranchName("");
      await loadGitState();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Create branch failed");
    }
  };

  const handleCheckout = async (branch: string) => {
    if (!projectId || !branch) return;
    try {
      await apiClient.post(
        `/api/projects/${encodeURIComponent(projectId)}/git/checkout`,
        { branch },
        { orgId }
      );
      await loadGitState();
      onRefreshProject?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Checkout failed");
    }
  };

  if (!projectId) {
    return (
      <div
        style={{
          padding: "20px",
          fontSize: "12.5px",
          color: "var(--text-muted)",
        }}
      >
        Sync or select a backend project in the File Explorer to enable Git workflows.
      </div>
    );
  }

  const files: GitFileStatus[] = status?.files ?? [];
  const stagedFiles = files.filter(
    (f) => f.indexStatus !== " " && f.indexStatus !== "?"
  );
  const unstagedFiles = files.filter(
    (f) => f.workTreeStatus !== " " && f.indexStatus !== "?"
  );
  const untrackedFiles = files.filter(
    (f) => f.indexStatus === "?" || f.workTreeStatus === "?"
  );

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "14px",
        padding: "16px",
        height: "100%",
        overflowY: "auto",
        backgroundColor: "var(--bg-canvas)",
      }}
    >
      {/* Top Bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <GitBranch size={15} />
          <span style={{ fontSize: "13px", fontWeight: 600 }}>
            Git Repository Workflow
          </span>
          {status?.initialized && (
            <span
              className="mono"
              style={{
                fontSize: "10.5px",
                padding: "2px 8px",
                borderRadius: "999px",
                backgroundColor: "var(--bg-elevated)",
                border: "1px solid var(--border-active)",
              }}
            >
              {status.branch || "main"}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => void loadGitState()}
          disabled={loading}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "5px",
            padding: "5px 10px",
            borderRadius: "6px",
            border: "1px solid var(--border-hairline)",
            backgroundColor: "var(--bg-surface)",
            color: "var(--text-secondary)",
            fontSize: "11px",
            cursor: "pointer",
          }}
        >
          <RefreshCw size={11} />
          <span>{loading ? "Refreshing..." : "Refresh"}</span>
        </button>
      </div>

      {errorMsg && (
        <div
          className="mono"
          style={{
            padding: "8px 10px",
            borderRadius: "8px",
            backgroundColor: "var(--bg-elevated)",
            border: "1px solid var(--border-active)",
            fontSize: "11px",
          }}
        >
          {errorMsg}
        </div>
      )}

      {status && !status.initialized ? (
        <div
          style={{
            padding: "16px",
            borderRadius: "10px",
            backgroundColor: "var(--bg-surface)",
            border: "1px solid var(--border-hairline)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
          }}
        >
          <div>
            <div style={{ fontSize: "13px", fontWeight: 600 }}>
              Git is not initialized for this project
            </div>
            <div style={{ fontSize: "11.5px", color: "var(--text-muted)", marginTop: "2px" }}>
              Initialize a sandboxed local repository to track commits, branches, and diffs.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleInitRepo()}
            style={{
              padding: "7px 14px",
              borderRadius: "8px",
              border: "none",
              backgroundColor: "var(--bg-inverted)",
              color: "var(--ink-inverted)",
              fontSize: "12px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Initialize Git
          </button>
        </div>
      ) : (
        <>
          {/* Branch Selector & Creator */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "10px",
            }}
          >
            <div
              style={{
                padding: "10px 12px",
                borderRadius: "10px",
                backgroundColor: "var(--bg-surface)",
                border: "1px solid var(--border-hairline)",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
              }}
            >
              <label style={{ fontSize: "10.5px", color: "var(--text-muted)", fontWeight: 700 }}>
                CHECKOUT BRANCH
              </label>
              <select
                aria-label="Checkout Git Branch"
                value={
                  branches.find((b) => b.current)?.name || status?.branch || ""
                }
                onChange={(e) => void handleCheckout(e.target.value)}
                className="mono"
                style={{
                  padding: "6px 8px",
                  borderRadius: "6px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  color: "var(--text-primary)",
                  fontSize: "11.5px",
                }}
              >
                {branches.length === 0 ? (
                  <option
                    value={status?.branch || "main"}
                    style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                  >
                    {status?.branch || "main"}
                  </option>
                ) : (
                  branches.map((b) => (
                    <option
                      key={b.name}
                      value={b.name}
                      style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                    >
                      {b.name}
                    </option>
                  ))
                )}
              </select>
            </div>

            <form
              onSubmit={(e) => void handleCreateBranch(e)}
              style={{
                padding: "10px 12px",
                borderRadius: "10px",
                backgroundColor: "var(--bg-surface)",
                border: "1px solid var(--border-hairline)",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
              }}
            >
              <label style={{ fontSize: "10.5px", color: "var(--text-muted)", fontWeight: 700 }}>
                NEW BRANCH
              </label>
              <div style={{ display: "flex", gap: "6px" }}>
                <input
                  value={newBranchName}
                  onChange={(e) => setNewBranchName(e.target.value)}
                  placeholder="feat/bounds-fix"
                  className="mono"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: "6px 8px",
                    borderRadius: "6px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    fontSize: "11.5px",
                  }}
                />
                <button
                  type="submit"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    padding: "6px 10px",
                    borderRadius: "6px",
                    border: "1px solid var(--border-active)",
                    backgroundColor: "var(--bg-elevated)",
                    fontSize: "11px",
                    cursor: "pointer",
                  }}
                >
                  <Plus size={11} />
                  <span>Create</span>
                </button>
              </div>
            </form>
          </div>

          {/* Working Tree Status + Stage & Commit */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "12px",
            }}
          >
            <div
              style={{
                padding: "12px",
                borderRadius: "10px",
                backgroundColor: "var(--bg-surface)",
                border: "1px solid var(--border-hairline)",
                display: "flex",
                flexDirection: "column",
                gap: "10px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <span style={{ fontSize: "11px", fontWeight: 700, color: "var(--text-muted)" }}>
                  CHANGES ({files.length})
                </span>
                <button
                  type="button"
                  onClick={() => void handleStage()}
                  style={{
                    padding: "3px 8px",
                    borderRadius: "5px",
                    border: "1px solid var(--border-hairline)",
                    background: "transparent",
                    color: "var(--text-primary)",
                    fontSize: "10.5px",
                    cursor: "pointer",
                  }}
                >
                  Stage All
                </button>
              </div>

              {files.length === 0 ? (
                <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                  Working tree clean.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  {[
                    { title: "Staged", items: stagedFiles, stageable: false },
                    { title: "Unstaged", items: unstagedFiles, stageable: true },
                    { title: "Untracked", items: untrackedFiles, stageable: true },
                  ].map(
                    (group) =>
                      group.items.length > 0 && (
                        <div key={group.title} style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                          <div style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: 600 }}>
                            {group.title.toUpperCase()} ({group.items.length})
                          </div>
                          {group.items.map((f) => (
                            <div
                              key={`${group.title}-${f.path}`}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: "6px",
                                padding: "4px 7px",
                                borderRadius: "6px",
                                backgroundColor: "var(--bg-canvas)",
                                border: "1px solid var(--border-hairline)",
                              }}
                            >
                              <span className="mono" style={{ fontSize: "11px", overflow: "hidden", textOverflow: "ellipsis" }}>
                                {f.indexStatus}
                                {f.workTreeStatus} {f.path}
                              </span>
                              {group.stageable && (
                                <button
                                  type="button"
                                  onClick={() => void handleStage([f.path])}
                                  style={{
                                    border: "none",
                                    background: "transparent",
                                    color: "var(--text-secondary)",
                                    fontSize: "10px",
                                    cursor: "pointer",
                                  }}
                                >
                                  + Stage
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )
                  )}
                </div>
              )}

              <form
                onSubmit={(e) => void handleCommit(e)}
                style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "4px" }}
              >
                <input
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  placeholder="Commit message..."
                  style={{
                    padding: "7px 9px",
                    borderRadius: "6px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    fontSize: "12px",
                  }}
                />
                <button
                  type="submit"
                  disabled={!commitMessage.trim()}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "5px",
                    padding: "7px 12px",
                    borderRadius: "6px",
                    border: "none",
                    backgroundColor: "var(--bg-inverted)",
                    color: "var(--ink-inverted)",
                    fontSize: "11.5px",
                    fontWeight: 600,
                    cursor: "pointer",
                    opacity: commitMessage.trim() ? 1 : 0.5,
                  }}
                >
                  <Check size={12} />
                  <span>Commit Staged</span>
                </button>
              </form>
            </div>

            {/* Commit Log History */}
            <div
              style={{
                padding: "12px",
                borderRadius: "10px",
                backgroundColor: "var(--bg-surface)",
                border: "1px solid var(--border-hairline)",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                maxHeight: "320px",
                overflowY: "auto",
              }}
            >
              <div style={{ fontSize: "11px", fontWeight: 700, color: "var(--text-muted)" }}>
                COMMIT LOG ({commits.length})
              </div>
              {commits.length === 0 ? (
                <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                  No commits yet.
                </div>
              ) : (
                commits.map((c) => (
                  <div
                    key={c.hash}
                    style={{
                      padding: "7px 9px",
                      borderRadius: "6px",
                      backgroundColor: "var(--bg-canvas)",
                      border: "1px solid var(--border-hairline)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      <GitCommit size={12} />
                      <span className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                        {c.shortHash}
                      </span>
                      <span style={{ fontSize: "12px", fontWeight: 500 }}>
                        {c.message}
                      </span>
                    </div>
                    <div className="mono" style={{ fontSize: "10px", color: "var(--text-muted)", marginTop: "3px" }}>
                      {c.author} · {c.date}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Unified Diff Viewer */}
          <div
            style={{
              padding: "12px",
              borderRadius: "10px",
              backgroundColor: "var(--bg-surface)",
              border: "1px solid var(--border-hairline)",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div style={{ fontSize: "11px", fontWeight: 700, color: "var(--text-muted)" }}>
              UNIFIED DIFF
            </div>
            {diffText.trim() ? (
              <div
                className="mono"
                style={{
                  padding: "10px",
                  borderRadius: "6px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  fontSize: "11px",
                  lineHeight: 1.55,
                  maxHeight: "240px",
                  overflow: "auto",
                }}
              >
                {diffText.split(/\r?\n/).map((line, i) => {
                  const isAdd = line.startsWith("+") && !line.startsWith("+++");
                  const isDel = line.startsWith("-") && !line.startsWith("---");
                  const isHunk = line.startsWith("@@");
                  return (
                    <div
                      key={i}
                      style={{
                        whiteSpace: "pre",
                        backgroundColor: isAdd
                          ? "var(--bg-elevated)"
                          : isDel
                          ? "var(--bg-surface)"
                          : "transparent",
                        color: isHunk
                          ? "var(--text-primary)"
                          : isDel
                          ? "var(--text-muted)"
                          : "var(--text-secondary)",
                        fontWeight: isAdd || isHunk ? 600 : 400,
                      }}
                    >
                      {line || " "}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                No unstaged diff changes.
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
