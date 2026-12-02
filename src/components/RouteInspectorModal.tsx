import React from "react";
import { X } from "lucide-react";
import { getProfilesForLanguage, LANGUAGE_META } from "../core/router";
import type {
  DeploymentPolicy,
  LlmConnectionSettings,
  ModelRouteSpec,
  StandardsConfig,
  SystemsLanguage,
  TaskProfileId,
  UserPersona,
} from "../core/types";

interface RouteInspectorModalProps {
  open: boolean;
  language: SystemsLanguage;
  persona: UserPersona;
  taskProfile: TaskProfileId;
  deploymentPolicy: DeploymentPolicy;
  standards: StandardsConfig;
  route: ModelRouteSpec;
  llmSettings: LlmConnectionSettings;
  onChangePersona: (p: UserPersona) => void;
  onChangeProfile: (id: TaskProfileId) => void;
  onChangePolicy: (p: DeploymentPolicy) => void;
  onChangeStandards: (s: StandardsConfig) => void;
  onUpdateLlm: (next: LlmConnectionSettings) => void;
  onClose: () => void;
}

export const RouteInspectorModal: React.FC<RouteInspectorModalProps> = ({
  open,
  language,
  persona,
  taskProfile,
  deploymentPolicy,
  standards,
  route,
  llmSettings,
  onChangePersona,
  onChangeProfile,
  onChangePolicy,
  onChangeStandards,
  onUpdateLlm,
  onClose,
}) => {
  if (!open) return null;

  const profiles = getProfilesForLanguage(language);
  const langMeta = LANGUAGE_META[language];

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0, 0, 0, 0.72)",
        backdropFilter: "blur(8px)",
        zIndex: 60,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(560px, 100%)",
          maxHeight: "88vh",
          overflowY: "auto",
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-active)",
          borderRadius: "14px",
          padding: "24px",
          display: "flex",
          flexDirection: "column",
          gap: "18px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div>
            <div style={{ fontSize: "15px", fontWeight: 600 }}>
              {langMeta.name} Routing &amp; Mode
            </div>
            <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "2px" }}>
              Auto-routed: <span style={{ color: "var(--text-primary)" }}>{route.primaryModel}</span>
            </div>
          </div>
          <button
            onClick={onClose}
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

        {/* User Mode */}
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div style={{ fontSize: "11px", color: "var(--text-muted)", letterSpacing: "0.08em" }}>
            USER MODE
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
            {[
              { id: "student", title: "Student Mode", desc: "Free offline guidance & plain explanations" },
              { id: "employee", title: "Employee / Pro Mode", desc: "Strict MISRA, Core & GDSII gates" },
            ].map((item) => {
              const active = persona === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => onChangePersona(item.id as UserPersona)}
                  style={{
                    textAlign: "left",
                    padding: "10px 12px",
                    borderRadius: "9px",
                    cursor: "pointer",
                    backgroundColor: active ? "var(--bg-inverted)" : "transparent",
                    color: active ? "var(--ink-inverted)" : "var(--text-primary)",
                    border: "1px solid var(--border-hairline)",
                  }}
                >
                  <div style={{ fontSize: "12.5px", fontWeight: 600 }}>{item.title}</div>
                  <div style={{ fontSize: "11px", opacity: 0.72, marginTop: "2px" }}>
                    {item.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Task Focus */}
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div style={{ fontSize: "11px", color: "var(--text-muted)", letterSpacing: "0.08em" }}>
            FOCUS
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: "6px" }}>
            {profiles.map((p) => {
              const active = p.id === taskProfile;
              return (
                <button
                  key={p.id}
                  onClick={() => onChangeProfile(p.id)}
                  style={{
                    textAlign: "left",
                    padding: "10px 12px",
                    borderRadius: "9px",
                    cursor: "pointer",
                    backgroundColor: active ? "var(--bg-elevated)" : "transparent",
                    border: active
                      ? "1px solid var(--border-active)"
                      : "1px solid var(--border-hairline)",
                  }}
                >
                  <div style={{ fontSize: "13px", fontWeight: 500, color: "var(--text-primary)" }}>
                    {p.label}
                  </div>
                  <div style={{ fontSize: "11.5px", color: "var(--text-muted)", marginTop: "2px" }}>
                    {p.shortDesc}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Environment */}
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div style={{ fontSize: "11px", color: "var(--text-muted)", letterSpacing: "0.08em" }}>
            DEPLOYMENT
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "6px" }}>
            {[
              { id: "frontier-cloud", label: "Cloud" },
              { id: "air-gapped-onprem", label: "Air-Gapped" },
              { id: "ultra-long-context", label: "1M+ Context" },
            ].map((opt) => {
              const active = deploymentPolicy === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => onChangePolicy(opt.id as DeploymentPolicy)}
                  style={{
                    padding: "8px 10px",
                    borderRadius: "8px",
                    fontSize: "12px",
                    fontWeight: 500,
                    cursor: "pointer",
                    backgroundColor: active ? "var(--bg-inverted)" : "transparent",
                    color: active ? "var(--ink-inverted)" : "var(--text-secondary)",
                    border: "1px solid var(--border-hairline)",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Gates */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
          {[
            { key: "tokenCompactor", label: "Token Saver (-75%)" },
            { key: "misraC", label: "MISRA-C" },
            { key: "cppCoreGuidelines", label: "C++ Core" },
            { key: "clippyPedantic", label: "Clippy" },
            { key: "compilerFeedbackLoop", label: "Repair Loop" },
          ].map((item) => {
            const k = item.key as keyof StandardsConfig;
            const on = standards[k];
            return (
              <button
                key={item.key}
                onClick={() => onChangeStandards({ ...standards, [k]: !on })}
                style={{
                  padding: "6px 11px",
                  borderRadius: "999px",
                  fontSize: "11.5px",
                  cursor: "pointer",
                  backgroundColor: on ? "var(--bg-inverted)" : "transparent",
                  color: on ? "var(--ink-inverted)" : "var(--text-muted)",
                  border: "1px solid var(--border-hairline)",
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Live API Key */}
        <div
          style={{
            borderTop: "1px solid var(--border-hairline)",
            paddingTop: "14px",
            display: "flex",
            flexDirection: "column",
            gap: "10px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: "12px", fontWeight: 500 }}>Live API Endpoint (Optional)</span>
            <button
              onClick={() =>
                onUpdateLlm({
                  ...llmSettings,
                  mode:
                    llmSettings.mode === "built-in-copilot" ? "live-api" : "built-in-copilot",
                })
              }
              style={{
                padding: "4px 10px",
                borderRadius: "999px",
                fontSize: "11px",
                cursor: "pointer",
                backgroundColor:
                  llmSettings.mode === "live-api" ? "var(--bg-inverted)" : "var(--bg-elevated)",
                color: llmSettings.mode === "live-api" ? "var(--ink-inverted)" : "var(--text-secondary)",
                border: "1px solid var(--border-hairline)",
              }}
            >
              {llmSettings.mode === "live-api" ? "Live API On" : "Offline Zero-Cost"}
            </button>
          </div>

          {llmSettings.mode === "live-api" && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
              <select
                value={llmSettings.provider}
                onChange={(e) =>
                  onUpdateLlm({
                    ...llmSettings,
                    provider: e.target.value as LlmConnectionSettings["provider"],
                  })
                }
                style={{
                  padding: "8px 10px",
                  borderRadius: "8px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  fontSize: "12px",
                }}
              >
                <option value="anthropic">Anthropic</option>
                <option value="openai">OpenAI</option>
                <option value="gemini">Google Gemini</option>
                <option value="deepseek">DeepSeek</option>
                <option value="openai-compatible">Custom HTTPS / Local vLLM</option>
              </select>
              <input
                type="password"
                placeholder="API Key (or Vercel env)"
                value={llmSettings.apiKey}
                onChange={(e) => onUpdateLlm({ ...llmSettings, apiKey: e.target.value })}
                style={{
                  padding: "8px 10px",
                  borderRadius: "8px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  fontSize: "12px",
                }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
