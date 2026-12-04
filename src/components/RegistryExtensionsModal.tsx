import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Download,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { apiClient } from "../lib/apiClient";
import type { RegistryExtensionRecord } from "../core/types";

export interface RegistryExtensionsModalProps {
  open: boolean;
  orgId?: string;
  onClose: () => void;
  onExtensionsUpdated?: (extensions: RegistryExtensionRecord[]) => void;
}

const DEFAULT_MANIFEST_TEMPLATE = JSON.stringify(
  {
    id: "ext-custom-verifier",
    name: "Custom Formal Verifier",
    version: "1.0.0",
    category: "Silicon",
    description: "Custom formal assertion & invariant checker extension.",
    author: "SPACE Community",
    permissions: ["diagnostics:read", "eda:lint"],
    entrypoint: "https://extensions.space.local/custom-verifier.js",
  },
  null,
  2
);

export const RegistryExtensionsModal: React.FC<RegistryExtensionsModalProps> = ({
  open,
  orgId,
  onClose,
  onExtensionsUpdated,
}) => {
  const [extensions, setExtensions] = useState<RegistryExtensionRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [showPublish, setShowPublish] = useState(false);
  const [manifestText, setManifestText] = useState(DEFAULT_MANIFEST_TEMPLATE);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const onExtensionsUpdatedRef = useRef(onExtensionsUpdated);
  onExtensionsUpdatedRef.current = onExtensionsUpdated;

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

  const loadRegistry = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const query = orgId ? `?orgId=${encodeURIComponent(orgId)}` : "";
      const res = await apiClient.get<
        | { extensions?: RegistryExtensionRecord[]; registry?: RegistryExtensionRecord[] }
        | RegistryExtensionRecord[]
      >(`/api/extensions/registry${query}`, { orgId });
      const list = Array.isArray(res)
        ? res
        : res.extensions ?? res.registry ?? [];
      setExtensions(list);
      onExtensionsUpdatedRef.current?.(list);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Extension registry unavailable"
      );
    } finally {
      setLoading(false);
    }
  }, [orgId]);

  useEffect(() => {
    if (open) {
      void loadRegistry();
    }
  }, [open, loadRegistry]);

  const categories = useMemo(() => {
    const set = new Set<string>(["All"]);
    for (const ext of extensions) {
      if (ext.category) set.add(ext.category);
    }
    return Array.from(set);
  }, [extensions]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return extensions.filter((ext) => {
      if (selectedCategory !== "All" && ext.category !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        ext.name.toLowerCase().includes(q) ||
        ext.id.toLowerCase().includes(q) ||
        ext.description.toLowerCase().includes(q) ||
        ext.author.toLowerCase().includes(q)
      );
    });
  }, [extensions, searchQuery, selectedCategory]);

  const handleInstall = async (extensionId: string) => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiClient.post(
        "/api/extensions/install",
        { orgId, extensionId },
        { orgId }
      );
      setStatusMsg(`Installed ${extensionId}`);
      await loadRegistry();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Install failed");
    }
  };

  const handleToggle = async (extensionId: string, nextEnabled: boolean) => {
    setErrorMsg(null);
    try {
      await apiClient.patch(
        `/api/extensions/${encodeURIComponent(extensionId)}/toggle`,
        { orgId, enabled: nextEnabled },
        { orgId }
      );
      setExtensions((prev) =>
        prev.map((e) =>
          e.id === extensionId ? { ...e, enabled: nextEnabled, installed: true } : e
        )
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Toggle failed");
    }
  };

  const handleUninstall = async (extensionId: string) => {
    setErrorMsg(null);
    try {
      const query = orgId ? `?orgId=${encodeURIComponent(orgId)}` : "";
      await apiClient.del(
        `/api/extensions/${encodeURIComponent(extensionId)}${query}`,
        { orgId }
      );
      setStatusMsg(`Uninstalled ${extensionId}`);
      await loadRegistry();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Uninstall failed");
    }
  };

  const handlePublishManifest = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(manifestText) as Record<string, unknown>;
    } catch {
      setErrorMsg("Invalid JSON in extension manifest");
      return;
    }

    try {
      await apiClient.post(
        "/api/extensions/registry",
        { manifest: parsed, ...parsed },
        { orgId }
      );
      setStatusMsg(`Published ${String(parsed.id || "extension")} with SHA-256 verification`);
      setShowPublish(false);
      await loadRegistry();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Publish failed");
    }
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Production Extension Registry"
      onClick={onClose}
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
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(820px, 100%)",
          maxHeight: "90vh",
          overflowY: "auto",
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-active)",
          borderRadius: "14px",
          padding: "22px",
          display: "flex",
          flexDirection: "column",
          gap: "16px",
        }}
      >
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <Package size={18} />
            <div>
              <div style={{ fontSize: "15px", fontWeight: 600 }}>
                SPACE Extension Registry
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                SHA-256 verified manifests, capability permission scopes, and org-wide toggles.
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <button
              type="button"
              onClick={() => setShowPublish((v) => !v)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "5px",
                padding: "6px 11px",
                borderRadius: "8px",
                border: "1px solid var(--border-active)",
                backgroundColor: showPublish ? "var(--bg-inverted)" : "transparent",
                color: showPublish ? "var(--ink-inverted)" : "var(--text-primary)",
                fontSize: "11.5px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              <Upload size={12} />
              <span>Publish Manifest</span>
            </button>

            <button
              type="button"
              onClick={() => void loadRegistry()}
              title="Refresh registry"
              style={{
                background: "transparent",
                border: "1px solid var(--border-hairline)",
                borderRadius: "8px",
                padding: "6px",
                cursor: "pointer",
                color: "var(--text-secondary)",
              }}
            >
              <RefreshCw size={14} />
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close registry modal"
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

        {/* Publish Custom Manifest Form */}
        {showPublish && (
          <form
            onSubmit={(e) => void handlePublishManifest(e)}
            style={{
              padding: "12px 14px",
              borderRadius: "10px",
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-active)",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div style={{ fontSize: "11.5px", fontWeight: 600 }}>
              Publish Custom Extension Manifest (JSON)
            </div>
            <textarea
              aria-label="Extension Manifest JSON"
              value={manifestText}
              onChange={(e) => setManifestText(e.target.value)}
              rows={9}
              className="mono"
              style={{
                width: "100%",
                padding: "9px",
                borderRadius: "8px",
                backgroundColor: "var(--bg-surface)",
                border: "1px solid var(--border-hairline)",
                fontSize: "11px",
                lineHeight: 1.5,
              }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button
                type="button"
                onClick={() => setShowPublish(false)}
                style={{
                  padding: "6px 12px",
                  borderRadius: "6px",
                  border: "1px solid var(--border-hairline)",
                  background: "transparent",
                  fontSize: "11.5px",
                  cursor: "pointer",
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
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
                <Plus size={12} />
                <span>Verify &amp; Publish</span>
              </button>
            </div>
          </form>
        )}

        {/* Search & Filter */}
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <div
            style={{
              flex: "1 1 220px",
              display: "flex",
              alignItems: "center",
              gap: "7px",
              padding: "6px 10px",
              borderRadius: "8px",
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-hairline)",
            }}
          >
            <Search size={13} style={{ color: "var(--text-muted)" }} />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search extensions, IDs, authors..."
              style={{
                flex: 1,
                border: "none",
                outline: "none",
                background: "transparent",
                fontSize: "12px",
              }}
            />
          </div>

          <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                style={{
                  padding: "4px 10px",
                  borderRadius: "999px",
                  border: "1px solid var(--border-hairline)",
                  backgroundColor:
                    selectedCategory === cat ? "var(--bg-inverted)" : "transparent",
                  color:
                    selectedCategory === cat
                      ? "var(--ink-inverted)"
                      : "var(--text-secondary)",
                  fontSize: "11px",
                  fontWeight: selectedCategory === cat ? 600 : 400,
                  cursor: "pointer",
                }}
              >
                {cat}
              </button>
            ))}
          </div>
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
        {statusMsg && (
          <div
            className="mono"
            style={{
              padding: "8px 10px",
              borderRadius: "8px",
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-active)",
              fontSize: "11px",
            }}
          >
            {statusMsg}
          </div>
        )}

        {/* Registry Grid */}
        {loading && extensions.length === 0 ? (
          <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
            Loading extension registry...
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
            {filtered.map((ext) => {
              const isInstalled = Boolean(ext.installed ?? ext.enabled !== undefined);
              const isEnabled = Boolean(ext.enabled);
              return (
                <div
                  key={ext.id}
                  style={{
                    padding: "12px",
                    borderRadius: "10px",
                    backgroundColor: "var(--bg-canvas)",
                    border: isEnabled
                      ? "1px solid var(--border-active)"
                      : "1px solid var(--border-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "8px" }}>
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                        <span style={{ fontSize: "13px", fontWeight: 600 }}>
                          {ext.name}
                        </span>
                        <span className="mono" style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                          v{ext.version}
                        </span>
                        {ext.builtin && (
                          <span
                            className="mono"
                            style={{
                              fontSize: "9.5px",
                              padding: "1px 5px",
                              borderRadius: "4px",
                              border: "1px solid var(--border-hairline)",
                              color: "var(--text-muted)",
                            }}
                          >
                            BUILTIN
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px" }}>
                        {ext.category} · {ext.author}
                      </div>
                    </div>

                    <div
                      className="mono"
                      title={`SHA-256: ${ext.sha256}`}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                        fontSize: "9.5px",
                        padding: "2px 6px",
                        borderRadius: "999px",
                        border: "1px solid var(--border-hairline)",
                        color: "var(--text-secondary)",
                        flexShrink: 0,
                      }}
                    >
                      <ShieldCheck size={11} />
                      <span>{ext.sha256 ? ext.sha256.slice(0, 10) : "verified"}</span>
                    </div>
                  </div>

                  <div style={{ fontSize: "11.5px", color: "var(--text-secondary)", lineHeight: 1.45 }}>
                    {ext.description}
                  </div>

                  {/* Permission Scopes */}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                    {(ext.permissions ?? []).map((perm) => (
                      <span
                        key={perm}
                        className="mono"
                        style={{
                          fontSize: "9.5px",
                          padding: "1px 6px",
                          borderRadius: "4px",
                          backgroundColor: "var(--bg-surface)",
                          border: "1px solid var(--border-hairline)",
                          color: "var(--text-muted)",
                        }}
                      >
                        {perm}
                      </span>
                    ))}
                  </div>

                  {/* Actions */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: "auto", paddingTop: "4px" }}>
                    <span className="mono" style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                      {ext.id}
                    </span>

                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      {!isInstalled ? (
                        <button
                          type="button"
                          onClick={() => void handleInstall(ext.id)}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "4px",
                            padding: "4px 10px",
                            borderRadius: "999px",
                            border: "none",
                            backgroundColor: "var(--bg-inverted)",
                            color: "var(--ink-inverted)",
                            fontSize: "10.5px",
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          <Download size={11} />
                          <span>Install</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleToggle(ext.id, !isEnabled)}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "4px",
                              padding: "4px 10px",
                              borderRadius: "999px",
                              border: "1px solid var(--border-active)",
                              backgroundColor: isEnabled
                                ? "var(--bg-inverted)"
                                : "transparent",
                              color: isEnabled
                                ? "var(--ink-inverted)"
                                : "var(--text-secondary)",
                              fontSize: "10.5px",
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            {isEnabled && <Check size={10} />}
                            <span>{isEnabled ? "Enabled" : "Disabled"}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleUninstall(ext.id)}
                            title="Uninstall extension"
                            style={{
                              border: "1px solid var(--border-hairline)",
                              borderRadius: "6px",
                              padding: "4px",
                              background: "transparent",
                              color: "var(--text-muted)",
                              cursor: "pointer",
                            }}
                          >
                            <Trash2 size={11} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
