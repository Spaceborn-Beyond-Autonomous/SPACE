import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudOff,
  Edit3,
  FileCode2,
  Folder,
  FolderOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
} from "lucide-react";
import { apiClient } from "../lib/apiClient";
import type {
  ProjectFileRecord,
  ProjectSnapshot,
  SpaceProject,
  SystemsLanguage,
  WorkspaceFile,
} from "../core/types";

export interface FileExplorerSidebarProps {
  files: WorkspaceFile[];
  activeFileId: string;
  selectedLanguage: SystemsLanguage;
  orgId?: string;
  activeProjectId?: string | null;
  width?: number;
  onSelectFile: (fileId: string) => void;
  onFilesChange: (nextFiles: WorkspaceFile[], nextActiveId?: string) => void;
  onProjectChange?: (project: SpaceProject | null) => void;
}

interface TreeFolderNode {
  kind: "folder";
  name: string;
  path: string;
  children: TreeNode[];
}

interface TreeFileNode {
  kind: "file";
  name: string;
  path: string;
  file: WorkspaceFile;
}

type TreeNode = TreeFolderNode | TreeFileNode;

function inferLanguageFromPath(filePath: string, fallback: SystemsLanguage): SystemsLanguage {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".c") || lower.endsWith(".h")) return "c";
  if (
    lower.endsWith(".cpp") ||
    lower.endsWith(".cc") ||
    lower.endsWith(".hpp")
  ) {
    return "cpp";
  }
  if (lower.endsWith(".rs")) return "rust";
  if (lower.endsWith(".sv") || lower.endsWith(".v") || lower.endsWith(".svh")) {
    return "rtl";
  }
  if (
    lower.endsWith(".ts") ||
    lower.endsWith(".tsx") ||
    lower.endsWith(".js") ||
    lower.endsWith(".json")
  ) {
    return "fullstack";
  }
  return fallback;
}

function buildFileTree(files: WorkspaceFile[]): TreeNode[] {
  const root: TreeFolderNode = {
    kind: "folder",
    name: "",
    path: "",
    children: [],
  };

  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    if (parts.length === 0) continue;

    let current = root;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      const isLeaf = i === parts.length - 1;
      const currentPath = parts.slice(0, i + 1).join("/");

      if (isLeaf) {
        current.children.push({
          kind: "file",
          name: part,
          path: currentPath,
          file,
        });
      } else {
        let existing = current.children.find(
          (c): c is TreeFolderNode => c.kind === "folder" && c.name === part
        );
        if (!existing) {
          existing = {
            kind: "folder",
            name: part,
            path: currentPath,
            children: [],
          };
          current.children.push(existing);
        }
        current = existing;
      }
    }
  }

  const sortNodes = (nodes: TreeNode[]): TreeNode[] =>
    nodes
      .map((n) =>
        n.kind === "folder" ? { ...n, children: sortNodes(n.children) } : n
      )
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

  return sortNodes(root.children);
}

function normalizeWorkspaceFile(record: ProjectFileRecord): WorkspaceFile {
  const path = record.path;
  const name = path.split("/").pop() || path;
  return {
    id: record.id || `file-${path}`,
    name,
    path,
    language: inferLanguageFromPath(path, (record.language as SystemsLanguage) || "c"),
    content: record.content ?? "",
    isModified: false,
  };
}

export const FileExplorerSidebar: React.FC<FileExplorerSidebarProps> = ({
  files,
  activeFileId,
  selectedLanguage,
  orgId,
  activeProjectId,
  width = 260,
  onSelectFile,
  onFilesChange,
  onProjectChange,
}) => {
  const [projects, setProjects] = useState<SpaceProject[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    activeProjectId || ""
  );
  const [snapshots, setSnapshots] = useState<ProjectSnapshot[]>([]);
  const [backendConnected, setBackendConnected] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>("Local workspace");
  const [syncing, setSyncing] = useState<boolean>(false);

  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({
    src: true,
    rtl: true,
    api: true,
    pcb: true,
    robotics: true,
  });

  const [showNewProject, setShowNewProject] = useState<boolean>(false);
  const [newProjectName, setNewProjectName] = useState<string>("");
  const [showNewFile, setShowNewFile] = useState<boolean>(false);
  const [newFilePath, setNewFilePath] = useState<string>("");
  const [renamingFileId, setRenamingFileId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>("");
  const [snapshotLabel, setSnapshotLabel] = useState<string>("");

  const tree = useMemo(() => buildFileTree(files), [files]);

  const loadSnapshots = useCallback(
    async (projectId: string) => {
      if (!projectId) {
        setSnapshots([]);
        return;
      }
      try {
        const res = await apiClient.get<{ snapshots?: ProjectSnapshot[] } | ProjectSnapshot[]>(
          `/api/projects/${encodeURIComponent(projectId)}/snapshots`,
          { orgId }
        );
        const list = Array.isArray(res) ? res : res.snapshots ?? [];
        setSnapshots(list);
      } catch {
        setSnapshots([]);
      }
    },
    [orgId]
  );

  const loadProjects = useCallback(async () => {
    try {
      const res = await apiClient.get<{ projects?: SpaceProject[] } | SpaceProject[]>(
        "/api/projects",
        { orgId }
      );
      const list = Array.isArray(res) ? res : res.projects ?? [];
      setProjects(list);
      setBackendConnected(true);

      if (list.length > 0) {
        const chosen =
          list.find((p) => p.id === (selectedProjectId || activeProjectId)) ??
          list[0];
        setSelectedProjectId(chosen.id);
        onProjectChange?.(chosen);
        await loadSnapshots(chosen.id);
        setStatusMessage("Synced with backend");
      } else {
        setStatusMessage("Backend ready (local files)");
      }
    } catch {
      setBackendConnected(false);
      setStatusMessage("Local fallback mode");
    }
  }, [orgId, selectedProjectId, activeProjectId, loadSnapshots, onProjectChange]);

  useEffect(() => {
    if (activeProjectId) {
      setSelectedProjectId(activeProjectId);
    }
  }, [activeProjectId]);

  useEffect(() => {
    void loadProjects();
    // Initial hydration only on orgId mount/change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId]);

  const handleSelectProject = async (projectId: string) => {
    setSelectedProjectId(projectId);
    const proj = projects.find((p) => p.id === projectId) ?? null;
    onProjectChange?.(proj);
    if (!projectId) {
      setSnapshots([]);
      return;
    }

    try {
      const detail = await apiClient.get<{
        project?: SpaceProject;
        files?: ProjectFileRecord[];
      }>(`/api/projects/${encodeURIComponent(projectId)}`, { orgId });
      const fetchedFiles = (detail.files ?? []).map(normalizeWorkspaceFile);
      if (fetchedFiles.length > 0) {
        onFilesChange(fetchedFiles, fetchedFiles[0].id);
      }
      await loadSnapshots(projectId);
      setBackendConnected(true);
      setStatusMessage("Project loaded");
    } catch {
      setBackendConnected(false);
      setStatusMessage("Local fallback mode");
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newProjectName.trim();
    if (!name) return;

    try {
      const res = await apiClient.post<{ project?: SpaceProject } | SpaceProject>(
        "/api/projects",
        { name, track: selectedLanguage, orgId },
        { orgId }
      );
      const created = "project" in res && res.project ? res.project : (res as SpaceProject);
      setProjects((prev) => [created, ...prev]);
      setSelectedProjectId(created.id);
      onProjectChange?.(created);
      setSnapshots([]);
      await loadSnapshots(created.id);
      setNewProjectName("");
      setShowNewProject(false);
      setBackendConnected(true);
      setStatusMessage(`Created ${created.name}`);
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : "Failed to create project"
      );
    }
  };

  const handleDeleteProject = async () => {
    if (!selectedProjectId) return;
    try {
      await apiClient.del(`/api/projects/${encodeURIComponent(selectedProjectId)}`, {
        orgId,
      });
      const remaining = projects.filter((p) => p.id !== selectedProjectId);
      setProjects(remaining);
      const next = remaining[0] ?? null;
      setSelectedProjectId(next?.id ?? "");
      onProjectChange?.(next);
      setSnapshots([]);
      if (next) {
        await loadSnapshots(next.id);
      }
      setStatusMessage("Project deleted");
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : "Failed to delete project"
      );
    }
  };

  const handleSyncToBackend = async () => {
    setSyncing(true);
    try {
      let targetProjectId = selectedProjectId;
      if (!targetProjectId) {
        const createdRes = await apiClient.post<{ project?: SpaceProject } | SpaceProject>(
          "/api/projects",
          {
            name: "SPACE Workspace",
            track: selectedLanguage,
            orgId,
          },
          { orgId }
        );
        const created =
          "project" in createdRes && createdRes.project
            ? createdRes.project
            : (createdRes as SpaceProject);
        targetProjectId = created.id;
        setProjects((prev) => [created, ...prev]);
        setSelectedProjectId(created.id);
        onProjectChange?.(created);
        setSnapshots([]);
      }

      await apiClient.put(
        `/api/projects/${encodeURIComponent(targetProjectId)}/files`,
        {
          files: files.map((file) => ({
            path: file.path,
            language: file.language,
            content: file.content,
          })),
        },
        { orgId }
      );

      onFilesChange(
        files.map((f) => ({ ...f, isModified: false })),
        activeFileId
      );
      setBackendConnected(true);
      setStatusMessage(`Saved ${files.length} files`);
    } catch {
      setBackendConnected(false);
      setStatusMessage("Saved locally (backend offline)");
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newFilePath.trim().replace(/^\/+/, "");
    if (!cleaned) return;
    if (files.some((f) => f.path === cleaned)) {
      setStatusMessage("File already exists");
      return;
    }

    const lang = inferLanguageFromPath(cleaned, selectedLanguage);
    const name = cleaned.split("/").pop() || cleaned;
    const starter =
      lang === "c"
        ? "#include <stdint.h>\n\nint32_t entry(void) {\n    return 0;\n}\n"
        : lang === "cpp"
        ? "#include <cstdint>\n\nint main() { return 0; }\n"
        : lang === "rust"
        ? "pub fn run() -> Result<(), &'static str> {\n    Ok(())\n}\n"
        : lang === "rtl"
        ? "module unit(input logic clk, output logic ok);\n    assign ok = 1'b1;\nendmodule\n"
        : "export function handler() {\n  return { ok: true };\n}\n";

    const nextFile: WorkspaceFile = {
      id: `file-${Date.now()}`,
      name,
      path: cleaned,
      language: lang,
      content: starter,
      isModified: true,
    };

    const nextFiles = [...files, nextFile];
    onFilesChange(nextFiles, nextFile.id);
    setNewFilePath("");
    setShowNewFile(false);

    if (selectedProjectId && backendConnected) {
      try {
        await apiClient.put(
          `/api/projects/${encodeURIComponent(selectedProjectId)}/files`,
          { path: nextFile.path, language: nextFile.language, content: nextFile.content },
          { orgId }
        );
      } catch {
        // local state preserved
      }
    }
  };

  const commitRename = async (file: WorkspaceFile) => {
    const nextPath = renameValue.trim().replace(/^\/+/, "");
    setRenamingFileId(null);
    if (!nextPath || nextPath === file.path) return;
    if (files.some((f) => f.path === nextPath && f.id !== file.id)) return;

    const nextName = nextPath.split("/").pop() || nextPath;
    const nextLang = inferLanguageFromPath(nextPath, file.language);
    const updated = files.map((f) =>
      f.id === file.id
        ? { ...f, path: nextPath, name: nextName, language: nextLang, isModified: true }
        : f
    );
    onFilesChange(updated, activeFileId);

    if (selectedProjectId && backendConnected) {
      try {
        await apiClient.put(
          `/api/projects/${encodeURIComponent(selectedProjectId)}/files`,
          { path: nextPath, language: nextLang, content: file.content },
          { orgId }
        );
        await apiClient.del(
          `/api/projects/${encodeURIComponent(selectedProjectId)}/files?path=${encodeURIComponent(file.path)}`,
          { orgId }
        );
      } catch {
        // local fallback
      }
    }
  };

  const handleDeleteFile = async (file: WorkspaceFile) => {
    if (files.length <= 1) {
      setStatusMessage("Cannot delete last file");
      return;
    }
    const remaining = files.filter((f) => f.id !== file.id);
    const nextActive =
      file.id === activeFileId ? remaining[0]?.id : activeFileId;
    onFilesChange(remaining, nextActive);

    if (selectedProjectId && backendConnected) {
      try {
        await apiClient.del(
          `/api/projects/${encodeURIComponent(selectedProjectId)}/files?path=${encodeURIComponent(file.path)}`,
          { orgId }
        );
      } catch {
        // local fallback
      }
    }
  };

  const handleCreateSnapshot = async () => {
    if (!selectedProjectId) {
      setStatusMessage("Sync project before creating snapshot");
      return;
    }
    const label = snapshotLabel.trim() || `Snapshot ${snapshots.length + 1}`;
    try {
      await handleSyncToBackend();
      const res = await apiClient.post<{ snapshot?: ProjectSnapshot } | ProjectSnapshot>(
        `/api/projects/${encodeURIComponent(selectedProjectId)}/snapshots`,
        { label },
        { orgId }
      );
      const created =
        "snapshot" in res && res.snapshot ? res.snapshot : (res as ProjectSnapshot);
      setSnapshots((prev) => [created, ...prev]);
      setSnapshotLabel("");
      setStatusMessage(`Snapshot "${created.label}" created`);
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : "Snapshot creation failed"
      );
    }
  };

  const handleRestoreSnapshot = async (snapId: string) => {
    if (!selectedProjectId) return;
    try {
      const res = await apiClient.post<{ files?: ProjectFileRecord[] }>(
        `/api/projects/${encodeURIComponent(selectedProjectId)}/snapshots/${encodeURIComponent(snapId)}/restore`,
        {},
        { orgId }
      );
      if (res.files && res.files.length > 0) {
        const restored = res.files.map(normalizeWorkspaceFile);
        onFilesChange(restored, restored[0].id);
      } else {
        await handleSelectProject(selectedProjectId);
      }
      setStatusMessage("Snapshot restored");
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : "Restore failed"
      );
    }
  };

  const renderTree = (nodes: TreeNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      if (node.kind === "folder") {
        const isOpen = expandedFolders[node.path] ?? true;
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() =>
                setExpandedFolders((prev) => ({
                  ...prev,
                  [node.path]: !isOpen,
                }))
              }
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                gap: "5px",
                padding: `4px 8px 4px ${8 + depth * 12}px`,
                border: "none",
                background: "transparent",
                color: "var(--text-secondary)",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
                textAlign: "left",
              }}
            >
              {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {isOpen ? <FolderOpen size={13} /> : <Folder size={13} />}
              <span className="mono">{node.name}</span>
            </button>
            {isOpen && renderTree(node.children, depth + 1)}
          </div>
        );
      }

      const isActive = node.file.id === activeFileId;
      const isRenaming = renamingFileId === node.file.id;

      return (
        <div
          key={node.file.id}
          role="button"
          tabIndex={0}
          onClick={() => !isRenaming && onSelectFile(node.file.id)}
          onKeyDown={(e) => {
            if (
              !isRenaming &&
              e.target === e.currentTarget &&
              (e.key === "Enter" || e.key === " ")
            ) {
              e.preventDefault();
              onSelectFile(node.file.id);
            }
          }}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "6px",
            padding: `4px 8px 4px ${12 + depth * 12}px`,
            cursor: "pointer",
            backgroundColor: isActive ? "var(--bg-elevated)" : "transparent",
            borderLeft: isActive
              ? "2px solid var(--text-primary)"
              : "2px solid transparent",
          }}
        >
          {isRenaming ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void commitRename(node.file);
              }}
              style={{ display: "flex", alignItems: "center", gap: "4px", flex: 1 }}
            >
              <input
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onBlur={() => void commitRename(node.file)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setRenamingFileId(null);
                  }
                }}
                autoFocus
                className="mono"
                style={{
                  width: "100%",
                  fontSize: "11px",
                  padding: "2px 4px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-active)",
                  borderRadius: "4px",
                  color: "var(--text-primary)",
                }}
              />
            </form>
          ) : (
            <>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  minWidth: 0,
                  flex: 1,
                }}
              >
                <FileCode2
                  size={12}
                  style={{
                    color: isActive ? "var(--text-primary)" : "var(--text-muted)",
                    flexShrink: 0,
                  }}
                />
                <span
                  className="mono"
                  style={{
                    fontSize: "11.5px",
                    color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
                    fontWeight: isActive ? 600 : 400,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {node.name}
                </span>
                {node.file.isModified && (
                  <span
                    title="Modified"
                    style={{
                      width: "5px",
                      height: "5px",
                      borderRadius: "50%",
                      backgroundColor: "var(--text-primary)",
                      flexShrink: 0,
                    }}
                  />
                )}
              </div>

              <div
                style={{ display: "flex", alignItems: "center", gap: "3px" }}
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  title="Rename file"
                  onClick={() => {
                    setRenamingFileId(node.file.id);
                    setRenameValue(node.file.path);
                  }}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "var(--text-muted)",
                    cursor: "pointer",
                    padding: "2px",
                  }}
                >
                  <Edit3 size={11} />
                </button>
                <button
                  type="button"
                  title="Delete file"
                  onClick={() => void handleDeleteFile(node.file)}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "var(--text-muted)",
                    cursor: "pointer",
                    padding: "2px",
                  }}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            </>
          )}
        </div>
      );
    });

  return (
    <aside
      aria-label="Project Explorer"
      style={{
        width: `${width}px`,
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
        backgroundColor: "var(--bg-surface)",
        borderRight: "1px solid var(--border-hairline)",
        minHeight: 0,
        overflow: "hidden",
      }}
    >
      {/* Project Header & Selector */}
      <div
        style={{
          padding: "10px 12px",
          borderBottom: "1px solid var(--border-hairline)",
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
          }}
        >
          <span
            style={{
              fontSize: "12px",
              fontWeight: 700,
              letterSpacing: "0.08em",
              color: "var(--text-secondary)",
            }}
          >
            WORKSPACE
          </span>
          <span
            className="mono"
            title={statusMessage}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              fontSize: "10px",
              padding: "1px 6px",
              borderRadius: "999px",
              border: "1px solid var(--border-hairline)",
              color: backendConnected ? "var(--text-primary)" : "var(--text-muted)",
            }}
          >
            {backendConnected ? <Cloud size={10} /> : <CloudOff size={10} />}
            <span>{backendConnected ? "Synced" : "Local Fallback"}</span>
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
          <select
            aria-label="Select Project"
            value={selectedProjectId}
            onChange={(e) => void handleSelectProject(e.target.value)}
            style={{
              flex: 1,
              minWidth: 0,
              padding: "5px 8px",
              borderRadius: "6px",
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-hairline)",
              color: "var(--text-primary)",
              fontSize: "11.5px",
            }}
          >
            {projects.length === 0 ? (
              <option
                value=""
                style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                Default Local Project
              </option>
            ) : (
              projects.map((p) => (
                <option
                  key={p.id}
                  value={p.id}
                  style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                >
                  {p.name} ({p.track})
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            title="New project"
            onClick={() => setShowNewProject((v) => !v)}
            style={{
              width: "26px",
              height: "26px",
              borderRadius: "6px",
              border: "1px solid var(--border-hairline)",
              background: "transparent",
              color: "var(--text-secondary)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <Plus size={12} />
          </button>

          {selectedProjectId && (
            <button
              type="button"
              title="Delete project"
              onClick={() => void handleDeleteProject()}
              style={{
                width: "26px",
                height: "26px",
                borderRadius: "6px",
                border: "1px solid var(--border-hairline)",
                background: "transparent",
                color: "var(--text-muted)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>

        {showNewProject && (
          <form
            onSubmit={(e) => void handleCreateProject(e)}
            style={{ display: "flex", gap: "4px" }}
          >
            <input
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setShowNewProject(false);
                }
              }}
              placeholder="Project name..."
              style={{
                flex: 1,
                minWidth: 0,
                padding: "4px 7px",
                borderRadius: "6px",
                backgroundColor: "var(--bg-canvas)",
                border: "1px solid var(--border-active)",
                fontSize: "11.5px",
              }}
            />
            <button
              type="submit"
              style={{
                padding: "4px 8px",
                borderRadius: "6px",
                border: "none",
                backgroundColor: "var(--bg-inverted)",
                color: "var(--ink-inverted)",
                fontSize: "11px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Add
            </button>
          </form>
        )}

        <div style={{ display: "flex", gap: "6px" }}>
          <button
            type="button"
            onClick={() => void handleSyncToBackend()}
            disabled={syncing}
            style={{
              flex: 1,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "5px",
              padding: "5px 8px",
              borderRadius: "6px",
              border: "1px solid var(--border-hairline)",
              backgroundColor: "var(--bg-canvas)",
              color: "var(--text-primary)",
              fontSize: "11px",
              cursor: "pointer",
            }}
          >
            <Save size={11} />
            <span>{syncing ? "Syncing..." : "Save / Sync"}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadProjects()}
            title="Refresh from backend"
            style={{
              width: "28px",
              borderRadius: "6px",
              border: "1px solid var(--border-hairline)",
              backgroundColor: "var(--bg-canvas)",
              color: "var(--text-secondary)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <RefreshCw size={11} />
          </button>
        </div>
      </div>

      {/* File Tree */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div
          style={{
            padding: "8px 12px 4px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span
            style={{
              fontSize: "10px",
              fontWeight: 700,
              letterSpacing: "0.08em",
              color: "var(--text-muted)",
            }}
          >
            FILES ({files.length})
          </span>
          <button
            type="button"
            onClick={() => setShowNewFile((v) => !v)}
            title="Create file"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "3px",
              border: "none",
              background: "transparent",
              color: "var(--text-secondary)",
              fontSize: "10.5px",
              cursor: "pointer",
            }}
          >
            <Plus size={11} />
            <span>File</span>
          </button>
        </div>

        {showNewFile && (
          <form
            onSubmit={(e) => void handleCreateFile(e)}
            style={{ padding: "4px 10px 6px", display: "flex", gap: "4px" }}
          >
            <input
              value={newFilePath}
              onChange={(e) => setNewFilePath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setShowNewFile(false);
                }
              }}
              placeholder="src/module.c"
              className="mono"
              style={{
                flex: 1,
                minWidth: 0,
                padding: "4px 6px",
                borderRadius: "5px",
                backgroundColor: "var(--bg-canvas)",
                border: "1px solid var(--border-active)",
                fontSize: "11px",
              }}
            />
            <button
              type="submit"
              style={{
                padding: "4px 7px",
                borderRadius: "5px",
                border: "none",
                backgroundColor: "var(--bg-inverted)",
                color: "var(--ink-inverted)",
                fontSize: "11px",
                cursor: "pointer",
              }}
            >
              <Check size={11} />
            </button>
          </form>
        )}

        <div style={{ paddingBottom: "8px" }}>{renderTree(tree)}</div>
      </div>

      {/* Snapshots Section */}
      <div
        style={{
          borderTop: "1px solid var(--border-hairline)",
          padding: "10px 12px",
          display: "flex",
          flexDirection: "column",
          gap: "7px",
          maxHeight: "200px",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span
            style={{
              fontSize: "10px",
              fontWeight: 700,
              letterSpacing: "0.08em",
              color: "var(--text-muted)",
            }}
          >
            SNAPSHOTS ({snapshots.length})
          </span>
        </div>

        <div style={{ display: "flex", gap: "4px" }}>
          <input
            value={snapshotLabel}
            onChange={(e) => setSnapshotLabel(e.target.value)}
            placeholder="Snapshot label..."
            style={{
              flex: 1,
              minWidth: 0,
              padding: "4px 6px",
              borderRadius: "5px",
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-hairline)",
              fontSize: "11px",
            }}
          />
          <button
            type="button"
            onClick={() => void handleCreateSnapshot()}
            title="Create snapshot"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              padding: "4px 8px",
              borderRadius: "5px",
              border: "1px solid var(--border-hairline)",
              backgroundColor: "var(--bg-canvas)",
              color: "var(--text-primary)",
              fontSize: "10.5px",
              cursor: "pointer",
            }}
          >
            <Camera size={11} />
            <span>Snap</span>
          </button>
        </div>

        <div
          style={{
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: "4px",
          }}
        >
          {snapshots.length === 0 ? (
            <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
              No snapshots yet.
            </div>
          ) : (
            snapshots.map((snap) => (
              <div
                key={snap.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "6px",
                  padding: "4px 6px",
                  borderRadius: "6px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: "11px",
                      fontWeight: 500,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {snap.label}
                  </div>
                  <div className="mono" style={{ fontSize: "9.5px", color: "var(--text-muted)" }}>
                    {snap.file_count} files
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRestoreSnapshot(snap.id)}
                  title="Restore snapshot"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "3px",
                    padding: "2px 6px",
                    borderRadius: "4px",
                    border: "1px solid var(--border-hairline)",
                    background: "transparent",
                    color: "var(--text-secondary)",
                    fontSize: "10px",
                    cursor: "pointer",
                  }}
                >
                  <RotateCcw size={10} />
                  <span>Restore</span>
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Footer status */}
      <div
        className="mono"
        style={{
          padding: "5px 12px",
          borderTop: "1px solid var(--border-hairline)",
          fontSize: "10px",
          color: "var(--text-muted)",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {statusMessage}
      </div>
    </aside>
  );
};
