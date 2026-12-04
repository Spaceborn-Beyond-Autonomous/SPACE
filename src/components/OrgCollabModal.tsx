import React, { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import {
  Building2,
  KeyRound,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { apiClient } from "../lib/apiClient";
import {
  getCurrentUser,
  isSupabaseConfigured,
  signInWithEmail,
  signOut,
  signUpWithEmail,
} from "../lib/supabaseClient";
import type {
  AuditLogRecord,
  DeploymentPolicy,
  OrgMemberRecord,
  OrgRole,
  OrganizationRecord,
  TeamRecord,
} from "../core/types";

export interface OrgCollabModalProps {
  open: boolean;
  activeOrgId: string;
  deploymentPolicy: DeploymentPolicy;
  onSelectOrg: (org: OrganizationRecord) => void;
  onChangeDeploymentPolicy?: (policy: DeploymentPolicy) => void;
  onClose: () => void;
}

const ORG_ROLES: OrgRole[] = ["owner", "admin", "engineer", "viewer"];

export const OrgCollabModal: React.FC<OrgCollabModalProps> = ({
  open,
  activeOrgId,
  deploymentPolicy,
  onSelectOrg,
  onChangeDeploymentPolicy,
  onClose,
}) => {
  const supabaseReady = isSupabaseConfigured();
  const [user, setUser] = useState<User | null>(null);
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [authStatus, setAuthStatus] = useState<string | null>(null);

  const [orgs, setOrgs] = useState<OrganizationRecord[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string>(activeOrgId);
  const [newOrgName, setNewOrgName] = useState("");

  const [tab, setTab] = useState<"members" | "teams" | "audit">("members");
  const [members, setMembers] = useState<OrgMemberRecord[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<OrgRole>("engineer");

  const [teams, setTeams] = useState<TeamRecord[]>([]);
  const [newTeamName, setNewTeamName] = useState("");
  const [newTeamDesc, setNewTeamDesc] = useState("");

  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeOrgIdRef = useRef(activeOrgId);
  activeOrgIdRef.current = activeOrgId;

  const selectedOrgIdRef = useRef(selectedOrgId);
  selectedOrgIdRef.current = selectedOrgId;

  const onSelectOrgRef = useRef(onSelectOrg);
  onSelectOrgRef.current = onSelectOrg;

  useEffect(() => {
    if (activeOrgId) {
      setSelectedOrgId(activeOrgId);
    }
  }, [activeOrgId]);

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

  const loadOrgDetails = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const [mRes, tRes, aRes] = await Promise.allSettled([
      apiClient.get<{ members?: OrgMemberRecord[] } | OrgMemberRecord[]>(
        `/api/orgs/${encodeURIComponent(orgId)}/members`,
        { orgId }
      ),
      apiClient.get<{ teams?: TeamRecord[] } | TeamRecord[]>(
        `/api/orgs/${encodeURIComponent(orgId)}/teams`,
        { orgId }
      ),
      apiClient.get<{ logs?: AuditLogRecord[] } | AuditLogRecord[]>(
        `/api/orgs/${encodeURIComponent(orgId)}/audit`,
        { orgId }
      ),
    ]);

    if (mRes.status === "fulfilled") {
      setMembers(
        Array.isArray(mRes.value) ? mRes.value : mRes.value.members ?? []
      );
    }
    if (tRes.status === "fulfilled") {
      setTeams(Array.isArray(tRes.value) ? tRes.value : tRes.value.teams ?? []);
    }
    if (aRes.status === "fulfilled") {
      setAuditLogs(
        Array.isArray(aRes.value) ? aRes.value : aRes.value.logs ?? []
      );
    }
  }, []);

  const loadAll = useCallback(async () => {
    setErrorMsg(null);
    try {
      const current = await getCurrentUser();
      setUser(current);
    } catch {
      setUser(null);
    }

    const currentActiveOrgId = activeOrgIdRef.current;
    const currentSelectedOrgId = selectedOrgIdRef.current;

    try {
      const res = await apiClient.get<{ orgs?: OrganizationRecord[] } | OrganizationRecord[]>(
        "/api/orgs",
        { orgId: currentSelectedOrgId || currentActiveOrgId }
      );
      const list = Array.isArray(res) ? res : res.orgs ?? [];
      setOrgs(list);
      const chosen =
        list.find((o) => o.id === (currentSelectedOrgId || currentActiveOrgId)) ?? list[0];
      if (chosen) {
        setSelectedOrgId(chosen.id);
        if (chosen.id !== currentActiveOrgId || !list.some((o) => o.id === currentActiveOrgId)) {
          onSelectOrgRef.current(chosen);
        }
        await loadOrgDetails(chosen.id);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to load organizations"
      );
    }
  }, [loadOrgDetails]);

  useEffect(() => {
    if (open) {
      void loadAll();
    }
  }, [open, loadAll]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthStatus(null);
    const res =
      authMode === "signin"
        ? await signInWithEmail(email, password)
        : await signUpWithEmail(email, password, displayName);

    if (res.error) {
      setAuthStatus(res.error.message);
      return;
    }
    setAuthStatus(
      authMode === "signin"
        ? "Signed in via Supabase Auth"
        : "Account created (check email if confirmation is enabled)"
    );
    setPassword("");
    await loadAll();
  };

  const handleSignOut = async () => {
    await signOut();
    setUser(null);
    setAuthStatus("Signed out");
    await loadAll();
  };

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newOrgName.trim();
    if (!name) return;
    setErrorMsg(null);
    try {
      const res = await apiClient.post<{ org?: OrganizationRecord } | OrganizationRecord>(
        "/api/orgs",
        { name, deployment_policy: deploymentPolicy },
        { orgId: selectedOrgId }
      );
      const created =
        "org" in res && res.org ? res.org : (res as OrganizationRecord);
      setOrgs((prev) => [...prev, created]);
      setSelectedOrgId(created.id);
      onSelectOrg(created);
      setNewOrgName("");
      await loadOrgDetails(created.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Create org failed");
    }
  };

  const handlePolicyChange = async (nextPolicy: DeploymentPolicy) => {
    onChangeDeploymentPolicy?.(nextPolicy);
    if (!selectedOrgId) return;
    try {
      const res = await apiClient.patch<{ org?: OrganizationRecord } | OrganizationRecord>(
        `/api/orgs/${encodeURIComponent(selectedOrgId)}/policy`,
        { deployment_policy: nextPolicy },
        { orgId: selectedOrgId }
      );
      const updated =
        "org" in res && res.org ? res.org : (res as OrganizationRecord);
      setOrgs((prev) =>
        prev.map((o) => (o.id === updated.id ? updated : o))
      );
      await loadOrgDetails(selectedOrgId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Policy update failed");
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrgId || !inviteEmail.trim()) return;
    setErrorMsg(null);
    try {
      await apiClient.post(
        `/api/orgs/${encodeURIComponent(selectedOrgId)}/members`,
        { email: inviteEmail.trim(), role: inviteRole },
        { orgId: selectedOrgId }
      );
      setInviteEmail("");
      await loadOrgDetails(selectedOrgId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Add member failed");
    }
  };

  const handleUpdateMemberRole = async (userId: string, role: OrgRole) => {
    if (!selectedOrgId) return;
    try {
      await apiClient.patch(
        `/api/orgs/${encodeURIComponent(selectedOrgId)}/members`,
        { user_id: userId, role },
        { orgId: selectedOrgId }
      );
      await loadOrgDetails(selectedOrgId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Role update failed");
    }
  };

  const handleRemoveMember = async (userId: string) => {
    if (!selectedOrgId) return;
    try {
      await apiClient.del(
        `/api/orgs/${encodeURIComponent(selectedOrgId)}/members?userId=${encodeURIComponent(userId)}`,
        { orgId: selectedOrgId }
      );
      await loadOrgDetails(selectedOrgId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Remove member failed");
    }
  };

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrgId || !newTeamName.trim()) return;
    try {
      await apiClient.post(
        `/api/orgs/${encodeURIComponent(selectedOrgId)}/teams`,
        { name: newTeamName.trim(), description: newTeamDesc.trim() || undefined },
        { orgId: selectedOrgId }
      );
      setNewTeamName("");
      setNewTeamDesc("");
      await loadOrgDetails(selectedOrgId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Create team failed");
    }
  };

  if (!open) return null;

  const activeOrg = orgs.find((o) => o.id === selectedOrgId);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Organization, Teams & Auth Controls"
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
          width: "min(780px, 100%)",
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
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <Building2 size={18} />
            <div>
              <div style={{ fontSize: "15px", fontWeight: 600 }}>
                Organization, RBAC &amp; Supabase Auth
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                Manage authentication, teams, role permissions, deployment policies, and audit trails.
              </div>
            </div>
          </div>
          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              onClick={() => void loadAll()}
              title="Refresh"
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
              aria-label="Close organization modal"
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

        {/* Supabase Auth Card */}
        <div
          style={{
            padding: "12px 14px",
            borderRadius: "10px",
            backgroundColor: "var(--bg-canvas)",
            border: "1px solid var(--border-hairline)",
            display: "flex",
            flexDirection: "column",
            gap: "10px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <KeyRound size={14} />
              <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                Identity &amp; Session
              </span>
              <span
                className="mono"
                style={{
                  fontSize: "10px",
                  padding: "2px 8px",
                  borderRadius: "999px",
                  backgroundColor: user ? "var(--bg-inverted)" : "var(--bg-elevated)",
                  color: user ? "var(--ink-inverted)" : "var(--text-secondary)",
                  border: "1px solid var(--border-hairline)",
                }}
              >
                {user
                  ? `Authenticated: ${user.email}`
                  : supabaseReady
                  ? "Supabase Ready (Signed Out)"
                  : "Local Dev Mode"}
              </span>
            </div>

            {user && (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "5px",
                  padding: "4px 10px",
                  borderRadius: "6px",
                  border: "1px solid var(--border-hairline)",
                  background: "transparent",
                  fontSize: "11px",
                  cursor: "pointer",
                }}
              >
                <LogOut size={12} />
                <span>Sign Out</span>
              </button>
            )}
          </div>

          {!user && (
            <form
              onSubmit={(e) => void handleAuthSubmit(e)}
              style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}
            >
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="engineer@company.com"
                style={{
                  flex: "1 1 180px",
                  padding: "6px 9px",
                  borderRadius: "6px",
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-hairline)",
                  fontSize: "12px",
                }}
              />
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                style={{
                  flex: "1 1 140px",
                  padding: "6px 9px",
                  borderRadius: "6px",
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-hairline)",
                  fontSize: "12px",
                }}
              />
              {authMode === "signup" && (
                <input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Display name"
                  style={{
                    flex: "1 1 130px",
                    padding: "6px 9px",
                    borderRadius: "6px",
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-hairline)",
                    fontSize: "12px",
                  }}
                />
              )}
              <button
                type="submit"
                disabled={!supabaseReady}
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
                  cursor: supabaseReady ? "pointer" : "not-allowed",
                  opacity: supabaseReady ? 1 : 0.5,
                }}
              >
                <LogIn size={12} />
                <span>{authMode === "signin" ? "Sign In" : "Sign Up"}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setAuthMode((m) => (m === "signin" ? "signup" : "signin"))
                }
                style={{
                  padding: "6px 9px",
                  borderRadius: "6px",
                  border: "1px solid var(--border-hairline)",
                  background: "transparent",
                  fontSize: "11px",
                  cursor: "pointer",
                }}
              >
                {authMode === "signin" ? "Need account?" : "Have account?"}
              </button>
            </form>
          )}
          {authStatus && (
            <div className="mono" style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
              {authStatus}
            </div>
          )}
        </div>

        {/* Organization Switcher + Creator + Deployment Policy */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: "10px",
          }}
        >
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
            <label style={{ fontSize: "10.5px", fontWeight: 700, color: "var(--text-muted)" }}>
              ACTIVE ORGANIZATION
            </label>
            <select
              aria-label="Select Organization"
              value={selectedOrgId}
              onChange={(e) => {
                const org = orgs.find((o) => o.id === e.target.value);
                setSelectedOrgId(e.target.value);
                if (org) {
                  onSelectOrg(org);
                  void loadOrgDetails(org.id);
                }
              }}
              style={{
                padding: "6px 8px",
                borderRadius: "6px",
                backgroundColor: "var(--bg-surface)",
                border: "1px solid var(--border-hairline)",
                color: "var(--text-primary)",
                fontSize: "12px",
              }}
            >
              {orgs.map((o) => (
                <option
                  key={o.id}
                  value={o.id}
                  style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                >
                  {o.name} ({o.slug})
                </option>
              ))}
            </select>

            <form onSubmit={(e) => void handleCreateOrg(e)} style={{ display: "flex", gap: "6px" }}>
              <input
                value={newOrgName}
                onChange={(e) => setNewOrgName(e.target.value)}
                placeholder="New organization name..."
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: "6px 8px",
                  borderRadius: "6px",
                  backgroundColor: "var(--bg-surface)",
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
            </form>
          </div>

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
            <label style={{ fontSize: "10.5px", fontWeight: 700, color: "var(--text-muted)" }}>
              DEPLOYMENT POLICY
            </label>
            <select
              aria-label="Organization Deployment Policy"
              value={activeOrg?.deployment_policy || deploymentPolicy}
              onChange={(e) =>
                void handlePolicyChange(e.target.value as DeploymentPolicy)
              }
              style={{
                padding: "6px 8px",
                borderRadius: "6px",
                backgroundColor: "var(--bg-surface)",
                border: "1px solid var(--border-hairline)",
                color: "var(--text-primary)",
                fontSize: "12px",
              }}
            >
              <option value="frontier-cloud" style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}>Frontier Cloud (Claude / GPT / Gemini)</option>
              <option value="air-gapped-onprem" style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}>Air-Gapped On-Prem (Local Models Only)</option>
              <option value="ultra-long-context" style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}>Ultra-Long Context (1M+ Window)</option>
            </select>
            <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
              Enforced across ANSA routing and worker execution for {activeOrg?.name || "workspace"}.
            </div>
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

        {/* Section Tabs */}
        <div style={{ display: "flex", gap: "6px", borderBottom: "1px solid var(--border-hairline)", paddingBottom: "8px" }}>
          {[
            { id: "members" as const, label: `Members & RBAC (${members.length})` },
            { id: "teams" as const, label: `Teams (${teams.length})` },
            { id: "audit" as const, label: `Audit Log (${auditLogs.length})` },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              style={{
                padding: "5px 12px",
                borderRadius: "999px",
                border: "none",
                backgroundColor:
                  tab === item.id ? "var(--bg-inverted)" : "transparent",
                color:
                  tab === item.id
                    ? "var(--ink-inverted)"
                    : "var(--text-secondary)",
                fontSize: "11.5px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {item.label}
            </button>
          ))}
        </div>

        {tab === "members" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            <form
              onSubmit={(e) => void handleAddMember(e)}
              style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}
            >
              <input
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="Add member email..."
                style={{
                  flex: 1,
                  minWidth: "180px",
                  padding: "6px 9px",
                  borderRadius: "6px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  fontSize: "12px",
                }}
              />
              <select
                aria-label="Member Role"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as OrgRole)}
                style={{
                  padding: "6px 9px",
                  borderRadius: "6px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  color: "var(--text-primary)",
                  fontSize: "12px",
                }}
              >
                {ORG_ROLES.map((r) => (
                  <option
                    key={r}
                    value={r}
                    style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                  >
                    {r}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                style={{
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
                Add Member
              </button>
            </form>

            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              {members.map((m) => (
                <div
                  key={m.user_id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    padding: "8px 10px",
                    borderRadius: "8px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <Shield size={13} style={{ color: "var(--text-muted)" }} />
                    <div>
                      <div style={{ fontSize: "12px", fontWeight: 500 }}>
                        {m.display_name || m.email || m.user_id}
                      </div>
                      {m.email && (
                        <div className="mono" style={{ fontSize: "10.5px", color: "var(--text-muted)" }}>
                          {m.email}
                        </div>
                      )}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <select
                      aria-label={`Role for ${m.email || m.user_id}`}
                      value={m.role}
                      onChange={(e) =>
                        void handleUpdateMemberRole(
                          m.user_id,
                          e.target.value as OrgRole
                        )
                      }
                      className="mono"
                      style={{
                        padding: "3px 6px",
                        borderRadius: "5px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        color: "var(--text-primary)",
                        fontSize: "11px",
                      }}
                    >
                      {ORG_ROLES.map((r) => (
                        <option
                          key={r}
                          value={r}
                          style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                        >
                          {r}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleRemoveMember(m.user_id)}
                      title="Remove member"
                      style={{
                        border: "none",
                        background: "transparent",
                        color: "var(--text-muted)",
                        cursor: "pointer",
                        padding: "3px",
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "teams" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            <form
              onSubmit={(e) => void handleCreateTeam(e)}
              style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}
            >
              <input
                value={newTeamName}
                onChange={(e) => setNewTeamName(e.target.value)}
                placeholder="Team name (e.g. Silicon Verification)"
                style={{
                  flex: "1 1 180px",
                  padding: "6px 9px",
                  borderRadius: "6px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  fontSize: "12px",
                }}
              />
              <input
                value={newTeamDesc}
                onChange={(e) => setNewTeamDesc(e.target.value)}
                placeholder="Description..."
                style={{
                  flex: "1 1 180px",
                  padding: "6px 9px",
                  borderRadius: "6px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  fontSize: "12px",
                }}
              />
              <button
                type="submit"
                style={{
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
                Create Team
              </button>
            </form>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
              {teams.map((t) => (
                <div
                  key={t.id}
                  style={{
                    padding: "10px 12px",
                    borderRadius: "8px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      <Users size={13} />
                      <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                        {t.name}
                      </span>
                    </div>
                    <span className="mono" style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                      {(t.members ?? []).length} members
                    </span>
                  </div>
                  {t.description && (
                    <div style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px" }}>
                      {t.description}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "audit" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px", maxHeight: "260px", overflowY: "auto" }}>
            {auditLogs.length === 0 ? (
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                No audit events recorded yet.
              </div>
            ) : (
              auditLogs.map((log) => (
                <div
                  key={log.id}
                  className="mono"
                  style={{
                    padding: "7px 10px",
                    borderRadius: "6px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    fontSize: "10.5px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "10px",
                  }}
                >
                  <div>
                    <span style={{ fontWeight: 700 }}>{log.action}</span>{" "}
                    <span style={{ color: "var(--text-secondary)" }}>
                      {log.resource_type}
                      {log.resource_id ? `:${log.resource_id}` : ""}
                    </span>
                  </div>
                  <span style={{ color: "var(--text-muted)", flexShrink: 0 }}>
                    {new Date(log.created_at).toLocaleString()}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
