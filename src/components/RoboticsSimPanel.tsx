import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  FileCode,
  GitFork,
  Package,
  Play,
  X,
} from "lucide-react";
import { apiClient } from "../lib/apiClient";
import { parseAndValidateUrdf } from "../core/urdfParser";
import type {
  RoboticsSimResult,
  Ros2ScaffoldResult,
  UrdfJoint,
  UrdfLink,
  UrdfValidationReport,
  WorkspaceFile,
} from "../core/types";

export interface RoboticsSimPanelProps {
  open: boolean;
  onClose: () => void;
  activeFile?: WorkspaceFile;
  projectId?: string | null;
  orgId?: string;
}

type RoboticsTab = "urdf" | "ros2" | "sim";

const SAMPLE_URDF = `<?xml version="1.0"?>
<robot name="space_rover_arm">
  <link name="base_link">
    <inertial>
      <mass value="8.5"/>
      <inertia ixx="0.12" iyy="0.14" izz="0.20" ixy="0" ixz="0" iyz="0"/>
    </inertial>
    <visual><geometry><box size="0.4 0.3 0.12"/></geometry></visual>
    <collision><geometry><box size="0.4 0.3 0.12"/></geometry></collision>
  </link>

  <link name="shoulder_link">
    <inertial>
      <mass value="1.8"/>
      <inertia ixx="0.02" iyy="0.02" izz="0.015" ixy="0" ixz="0" iyz="0"/>
    </inertial>
    <visual><geometry><cylinder radius="0.06" length="0.22"/></geometry></visual>
    <collision><geometry><cylinder radius="0.06" length="0.22"/></geometry></collision>
  </link>

  <link name="forearm_link">
    <inertial>
      <mass value="1.1"/>
      <inertia ixx="0.01" iyy="0.01" izz="0.008" ixy="0" ixz="0" iyz="0"/>
    </inertial>
    <visual><geometry><box size="0.05 0.05 0.30"/></geometry></visual>
    <collision><geometry><box size="0.05 0.05 0.30"/></geometry></collision>
  </link>

  <link name="ee_link">
    <inertial>
      <mass value="0.35"/>
      <inertia ixx="0.002" iyy="0.002" izz="0.002" ixy="0" ixz="0" iyz="0"/>
    </inertial>
    <visual><geometry><sphere radius="0.035"/></geometry></visual>
    <collision><geometry><sphere radius="0.035"/></geometry></collision>
  </link>

  <joint name="base_to_shoulder" type="revolute">
    <parent link="base_link"/>
    <child link="shoulder_link"/>
    <axis xyz="0 0 1"/>
    <limit lower="-3.14" upper="3.14" effort="40" velocity="2.0"/>
  </joint>

  <joint name="shoulder_to_forearm" type="revolute">
    <parent link="shoulder_link"/>
    <child link="forearm_link"/>
    <axis xyz="0 1 0"/>
    <limit lower="-1.57" upper="1.57" effort="25" velocity="2.5"/>
  </joint>

  <joint name="forearm_to_ee" type="fixed">
    <parent link="forearm_link"/>
    <child link="ee_link"/>
  </joint>
</robot>`;

const KinematicTreeView: React.FC<{ report: UrdfValidationReport }> = ({ report }) => {
  const linkMap = useMemo(() => {
    const m = new Map<string, UrdfLink>();
    for (const l of report.links) m.set(l.name, l);
    return m;
  }, [report.links]);

  const childrenByParent = useMemo(() => {
    const m = new Map<string, UrdfJoint[]>();
    for (const j of report.joints) {
      if (!m.has(j.parent)) m.set(j.parent, []);
      m.get(j.parent)!.push(j);
    }
    return m;
  }, [report.joints]);

  const renderNode = (
    linkName: string,
    incomingJoint: UrdfJoint | null,
    depth: number,
    visited: Set<string>
  ): React.ReactNode => {
    const isCycle = visited.has(linkName);
    const nextVisited = new Set(visited);
    nextVisited.add(linkName);

    const link = linkMap.get(linkName);
    const outgoing = isCycle ? [] : childrenByParent.get(linkName) || [];

    return (
      <div key={`${incomingJoint?.name || "root"}-${linkName}-${depth}`} style={{ marginLeft: depth * 16 }}>
        <div
          style={{
            padding: "5px 9px",
            marginBottom: "4px",
            borderRadius: "7px",
            backgroundColor: "var(--bg-surface)",
            border: "1px solid var(--border-hairline)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontSize: "11px",
          }}
        >
          <div className="mono" style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            {incomingJoint && (
              <span style={{ color: "var(--text-muted)" }}>
                ─[{incomingJoint.name}: {incomingJoint.type}]→
              </span>
            )}
            <span style={{ fontWeight: 600 }}>{linkName}</span>
            {isCycle && (
              <span style={{ color: "var(--text-primary)", fontWeight: 700 }}>(CYCLE)</span>
            )}
          </div>
          {link && (
            <span className="mono" style={{ fontSize: "10px", color: "var(--text-muted)" }}>
              {link.inertial ? `${link.inertial.mass} kg` : "no inertial"}
              {link.hasCollision ? " · col" : ""}
              {link.hasVisual ? " · vis" : ""}
            </span>
          )}
        </div>
        {outgoing.map((j) => renderNode(j.child, j, depth + 1, nextVisited))}
      </div>
    );
  };

  if (report.links.length === 0) {
    return (
      <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
        No links parsed yet.
      </div>
    );
  }

  const starts = report.rootLinks.length > 0 ? report.rootLinks : [report.links[0].name];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
      {starts.map((root) => renderNode(root, null, 0, new Set()))}
    </div>
  );
};

export const RoboticsSimPanel: React.FC<RoboticsSimPanelProps> = ({
  open,
  onClose,
  activeFile,
  projectId,
  orgId,
}) => {
  const [tab, setTab] = useState<RoboticsTab>("urdf");

  // URDF State
  const [urdfXml, setUrdfXml] = useState(SAMPLE_URDF);
  const [serverReport, setServerReport] = useState<UrdfValidationReport | null>(null);

  // ROS 2 Scaffold State
  const [packageName, setPackageName] = useState("space_rover_bringup");
  const [distro, setDistro] = useState("humble");
  const [buildType, setBuildType] = useState<"ament_python" | "ament_cmake">("ament_python");
  const [scaffoldResult, setScaffoldResult] = useState<Ros2ScaffoldResult | null>(null);
  const [selectedScaffoldPath, setSelectedScaffoldPath] = useState<string>("");

  // Sim Runner State
  const [simulator, setSimulator] = useState<"gz" | "ros2" | "mujoco">("gz");
  const [simResult, setSimResult] = useState<RoboticsSimResult | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (activeFile && activeFile.name.toLowerCase().endsWith(".urdf")) {
      setUrdfXml(activeFile.content);
    }
  }, [activeFile]);

  const localUrdfReport = useMemo(() => parseAndValidateUrdf(urdfXml), [urdfXml]);
  const displayedUrdf = serverReport || localUrdfReport;

  const validateUrdfServer = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.post<UrdfValidationReport>(
        "/api/robotics/urdf/validate",
        {
          urdf: urdfXml,
          urdfXml,
          projectId: projectId || undefined,
        },
        { orgId }
      );
      setServerReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "URDF validation request failed");
    } finally {
      setBusy(false);
    }
  };

  const generateRos2Scaffold = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.post<Ros2ScaffoldResult>(
        "/api/robotics/ros2/scaffold",
        {
          packageName,
          distro,
          buildType,
          robotName: displayedUrdf.robotName || "space_robot",
          urdf: urdfXml,
          urdfXml,
          projectId: projectId || undefined,
        },
        { orgId }
      );
      setScaffoldResult(res);
      if (res.files.length > 0) {
        setSelectedScaffoldPath(res.files[0].path);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "ROS 2 scaffold request failed");
    } finally {
      setBusy(false);
    }
  };

  const runSimulation = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.post<RoboticsSimResult>(
        "/api/robotics/sim/run",
        {
          urdf: urdfXml,
          urdfXml,
          simulator,
          packageName,
          projectId: projectId || undefined,
        },
        { orgId }
      );
      setSimResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Robotics simulation request failed");
    } finally {
      setBusy(false);
    }
  };

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  if (!open) return null;

  const activeScaffoldFile =
    scaffoldResult?.files.find((f) => f.path === selectedScaffoldPath) ||
    scaffoldResult?.files[0];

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
        aria-label="Robotics and Simulation Workbench"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(980px, 100%)",
          maxHeight: "92vh",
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
            <Bot size={18} />
            <div>
              <div style={{ fontSize: "15px", fontWeight: 600 }}>
                Robotics &amp; Simulation Workbench
              </div>
              <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                URDF kinematics validator, ROS 2 package scaffolder &amp; Gazebo / MuJoCo runner.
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
                  { id: "urdf", label: "URDF & Tree" },
                  { id: "ros2", label: "ROS 2 Scaffold" },
                  { id: "sim", label: "Sim Runner" },
                ] as { id: RoboticsTab; label: string }[]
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
              aria-label="Close Robotics Panel"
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
          {error && (
            <div
              className="mono"
              style={{
                marginBottom: "12px",
                padding: "9px 12px",
                borderRadius: "8px",
                border: "1px solid var(--border-active)",
                backgroundColor: "var(--bg-elevated)",
                fontSize: "11.5px",
              }}
            >
              {error}
            </div>
          )}

          {/* ================= URDF & KINEMATIC TREE TAB ================= */}
          {tab === "urdf" && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                    URDF XML MODEL
                  </span>
                  <button
                    onClick={() => {
                      setUrdfXml(SAMPLE_URDF);
                      setServerReport(null);
                    }}
                    style={{
                      background: "transparent",
                      border: "none",
                      fontSize: "11px",
                      color: "var(--text-secondary)",
                      textDecoration: "underline",
                      cursor: "pointer",
                    }}
                  >
                    Reset Sample URDF
                  </button>
                </div>

                <textarea
                  value={urdfXml}
                  onChange={(e) => {
                    setUrdfXml(e.target.value);
                    setServerReport(null);
                  }}
                  rows={14}
                  className="mono"
                  style={{
                    padding: "9px",
                    borderRadius: "8px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    fontSize: "11px",
                    resize: "vertical",
                  }}
                />

                <button
                  onClick={() => void validateUrdfServer()}
                  disabled={busy}
                  style={{
                    alignSelf: "flex-start",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "7px 14px",
                    borderRadius: "999px",
                    border: "none",
                    backgroundColor: "var(--bg-inverted)",
                    color: "var(--ink-inverted)",
                    fontSize: "12px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  <CheckCircle2 size={12} /> Validate via /api/robotics/urdf/validate
                </button>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                {/* Summary Metrics */}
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
                    <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                      Robot: <span className="mono">{displayedUrdf.robotName}</span>
                    </span>
                    <span
                      className="mono"
                      style={{
                        fontSize: "10px",
                        padding: "2px 8px",
                        borderRadius: "999px",
                        backgroundColor: displayedUrdf.valid
                          ? "var(--bg-inverted)"
                          : "var(--bg-elevated)",
                        color: displayedUrdf.valid
                          ? "var(--ink-inverted)"
                          : "var(--text-primary)",
                        border: "1px solid var(--border-hairline)",
                      }}
                    >
                      {displayedUrdf.valid ? "VALID TREE" : "INVALID"}
                    </span>
                  </div>

                  <div className="mono" style={{ display: "flex", flexWrap: "wrap", gap: "12px", fontSize: "11px", color: "var(--text-secondary)" }}>
                    <span>Links: {displayedUrdf.links.length}</span>
                    <span>Joints: {displayedUrdf.joints.length}</span>
                    <span>Mass: {displayedUrdf.totalMassKg} kg</span>
                    <span>Roots: {displayedUrdf.rootLinks.join(", ") || "none"}</span>
                  </div>

                  {displayedUrdf.issues.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: "5px", maxHeight: "120px", overflowY: "auto" }}>
                      {displayedUrdf.issues.map((iss, idx) => (
                        <div
                          key={`${iss.code}-${idx}`}
                          style={{
                            padding: "6px 8px",
                            borderRadius: "6px",
                            backgroundColor: "var(--bg-surface)",
                            border: "1px solid var(--border-hairline)",
                            fontSize: "11px",
                          }}
                        >
                          <span className="mono" style={{ fontWeight: 600, fontSize: "10px" }}>
                            {iss.severity.toUpperCase()} · {iss.code}:{" "}
                          </span>
                          <span style={{ color: "var(--text-secondary)" }}>{iss.message}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Kinematic Tree View */}
                <div
                  style={{
                    padding: "12px",
                    borderRadius: "10px",
                    backgroundColor: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                    flex: 1,
                    overflowY: "auto",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <GitFork size={13} />
                    <span style={{ fontSize: "11.5px", fontWeight: 600 }}>
                      Link / Joint Kinematic Tree
                    </span>
                  </div>
                  <KinematicTreeView report={displayedUrdf} />
                </div>
              </div>
            </div>
          )}

          {/* ================= ROS 2 SCAFFOLD TAB ================= */}
          {tab === "ros2" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
              <div
                style={{
                  padding: "14px",
                  borderRadius: "10px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  display: "grid",
                  gridTemplateColumns: "1fr 140px 160px auto",
                  gap: "10px",
                  alignItems: "end",
                }}
              >
                <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px", color: "var(--text-muted)" }}>
                  ROS 2 Package Name
                  <input
                    type="text"
                    value={packageName}
                    onChange={(e) => setPackageName(e.target.value)}
                    className="mono"
                    style={{
                      padding: "7px 10px",
                      borderRadius: "7px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "12px",
                    }}
                  />
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px", color: "var(--text-muted)" }}>
                  Distro
                  <select
                    value={distro}
                    onChange={(e) => setDistro(e.target.value)}
                    className="mono"
                    style={{
                      padding: "7px 10px",
                      borderRadius: "7px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "12px",
                    }}
                  >
                    <option
                      value="humble"
                      style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                    >
                      humble
                    </option>
                    <option
                      value="jazzy"
                      style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                    >
                      jazzy
                    </option>
                    <option
                      value="iron"
                      style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                    >
                      iron
                    </option>
                  </select>
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px", color: "var(--text-muted)" }}>
                  Build Type
                  <select
                    value={buildType}
                    onChange={(e) =>
                      setBuildType(e.target.value as "ament_python" | "ament_cmake")
                    }
                    className="mono"
                    style={{
                      padding: "7px 10px",
                      borderRadius: "7px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "12px",
                    }}
                  >
                    <option
                      value="ament_python"
                      style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                    >
                      ament_python
                    </option>
                    <option
                      value="ament_cmake"
                      style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                    >
                      ament_cmake
                    </option>
                  </select>
                </label>

                <button
                  onClick={() => void generateRos2Scaffold()}
                  disabled={busy}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "8px 14px",
                    borderRadius: "999px",
                    border: "none",
                    backgroundColor: "var(--bg-inverted)",
                    color: "var(--ink-inverted)",
                    fontSize: "12px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  <Package size={12} /> Generate Scaffold
                </button>
              </div>

              {scaffoldResult ? (
                <div
                  style={{
                    borderRadius: "10px",
                    border: "1px solid var(--border-hairline)",
                    backgroundColor: "var(--bg-canvas)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      padding: "8px 12px",
                      borderBottom: "1px solid var(--border-hairline)",
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "6px",
                    }}
                  >
                    {scaffoldResult.files.map((f) => {
                      const active = activeScaffoldFile?.path === f.path;
                      return (
                        <button
                          key={f.path}
                          onClick={() => setSelectedScaffoldPath(f.path)}
                          className="mono"
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "5px",
                            padding: "4px 10px",
                            borderRadius: "999px",
                            border: "1px solid var(--border-hairline)",
                            backgroundColor: active ? "var(--bg-inverted)" : "var(--bg-surface)",
                            color: active ? "var(--ink-inverted)" : "var(--text-secondary)",
                            fontSize: "11px",
                            cursor: "pointer",
                          }}
                        >
                          <FileCode size={11} /> {f.path}
                        </button>
                      );
                    })}
                  </div>
                  <pre
                    className="mono"
                    style={{
                      margin: 0,
                      padding: "12px",
                      fontSize: "11px",
                      lineHeight: 1.45,
                      maxHeight: "260px",
                      overflow: "auto",
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {activeScaffoldFile?.content || ""}
                  </pre>
                </div>
              ) : (
                <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                  Click &ldquo;Generate Scaffold&rdquo; to build `package.xml`, build config, and ROS 2 launch files via `/api/robotics/ros2/scaffold`.
                </div>
              )}
            </div>
          )}

          {/* ================= SIMULATION RUNNER TAB ================= */}
          {tab === "sim" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
              <div
                style={{
                  padding: "14px",
                  borderRadius: "10px",
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "10px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <span style={{ fontSize: "12px", fontWeight: 600 }}>Target Simulator</span>
                  <select
                    value={simulator}
                    onChange={(e) => setSimulator(e.target.value as "gz" | "ros2" | "mujoco")}
                    className="mono"
                    style={{
                      padding: "6px 10px",
                      borderRadius: "7px",
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "12px",
                    }}
                  >
                    <option
                      value="gz"
                      style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                    >
                      Gazebo Harmonic (gz sim)
                    </option>
                    <option
                      value="ros2"
                      style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                    >
                      ROS 2 Launch (ros2 launch)
                    </option>
                    <option
                      value="mujoco"
                      style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" }}
                    >
                      MuJoCo Headless
                    </option>
                  </select>
                </div>

                <button
                  onClick={() => void runSimulation()}
                  disabled={busy}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "7px 14px",
                    borderRadius: "999px",
                    border: "none",
                    backgroundColor: "var(--bg-inverted)",
                    color: "var(--ink-inverted)",
                    fontSize: "12px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  <Play size={12} /> Run /api/robotics/sim/run
                </button>
              </div>

              {simResult && (
                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  {!simResult.executed && (
                    <div
                      style={{
                        padding: "12px 14px",
                        borderRadius: "10px",
                        border: "1px solid var(--border-active)",
                        backgroundColor: "var(--bg-elevated)",
                        display: "flex",
                        alignItems: "flex-start",
                        gap: "10px",
                        fontSize: "12px",
                      }}
                    >
                      <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: "2px" }} />
                      <div>
                        <div style={{ fontWeight: 700 }}>
                          {simResult.status} (executed: false)
                        </div>
                        <div style={{ color: "var(--text-secondary)", marginTop: "2px" }}>
                          {simResult.simulator} / ROS 2 binaries are not installed in this runtime.
                          SPACE validated the URDF kinematics statically and generated the exact local launch command below.
                        </div>
                      </div>
                    </div>
                  )}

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
                      <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                        LAUNCH COMMAND ({simResult.simulator})
                      </span>
                      <button
                        onClick={() => void copyCommand(simResult.launchCommand)}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "4px",
                          padding: "3px 9px",
                          borderRadius: "999px",
                          border: "1px solid var(--border-hairline)",
                          background: "transparent",
                          fontSize: "11px",
                          cursor: "pointer",
                        }}
                      >
                        {copiedCmd ? <Check size={11} /> : <Copy size={11} />}
                        {copiedCmd ? "Copied" : "Copy"}
                      </button>
                    </div>
                    <pre
                      className="mono"
                      style={{
                        margin: 0,
                        padding: "9px",
                        borderRadius: "7px",
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "11px",
                        overflowX: "auto",
                      }}
                    >
                      {simResult.launchCommand}
                    </pre>
                  </div>

                  {(simResult.stdout || simResult.stderr) && (
                    <pre
                      className="mono"
                      style={{
                        margin: 0,
                        padding: "10px",
                        borderRadius: "8px",
                        backgroundColor: "var(--bg-canvas)",
                        border: "1px solid var(--border-hairline)",
                        fontSize: "11px",
                        maxHeight: "160px",
                        overflow: "auto",
                      }}
                    >
                      {simResult.stdout || simResult.stderr}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
