import { sendJsonCors } from "../../server/lib/security.js";

export function buildAnsaAgentCard(baseUrl) {
  const origin =
    baseUrl ||
    process.env.A2A_PUBLIC_URL?.trim() ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:5173");

  return {
    name: "ANSA",
    displayName: "ANSA — Autonomous Native Systems Assistant",
    description:
      "Spaceborn's AI-native systems, silicon RTL, PCB, and robotics engineering agent inside SPACE.",
    url: `${origin.replace(/\/+$/, "")}/api/a2a`,
    version: "1.0.0",
    protocolVersion: "0.2",
    provider: {
      organization: "Spaceborn",
      url: "https://github.com/Spaceborn-Beyond-Autonomous/SPACE",
    },
    documentationUrl: "https://github.com/Spaceborn-Beyond-Autonomous/SPACE#readme",
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
    authentication: {
      schemes: ["Bearer"],
    },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    skills: [
      {
        id: "systems-code-audit",
        name: "Systems Code & Safety Audit",
        description: "MISRA-C, C++20 RAII, and Rust unsafe/soundness analysis with host compiler verification.",
        tags: ["c", "cpp", "rust", "static-analysis"],
      },
      {
        id: "rtl-eda-orchestration",
        name: "Silicon RTL Simulation & Synthesis",
        description: "SystemVerilog static review, Icarus/Verilator simulation, Yosys synthesis, and OpenLane planning.",
        tags: ["verilog", "systemverilog", "eda", "rtl"],
      },
      {
        id: "pcb-electronics-review",
        name: "PCB ERC & BOM Extraction",
        description: "KiCad schematic ERC, BOM CSV extraction, Gerber checks, and SPICE validation.",
        tags: ["kicad", "pcb", "spice", "bom"],
      },
      {
        id: "robotics-urdf-ros2",
        name: "Robotics URDF & ROS 2 Scaffold",
        description: "URDF kinematic tree validation, ROS 2 package scaffolding, and headless simulation checks.",
        tags: ["urdf", "ros2", "gazebo", "robotics"],
      },
    ],
  };
}

export default function handler(req, res) {
  if (req.method === "OPTIONS") {
    return sendJsonCors(res, 204, {}, req);
  }
  if (req.method !== "GET") {
    return sendJsonCors(res, 405, { error: "Method not allowed" }, req);
  }

  const host = req.headers?.host;
  const proto = String(req.headers?.["x-forwarded-proto"] || "https").split(",")[0].trim() || "https";
  const baseUrl = host ? `${proto}://${host}` : undefined;

  return sendJsonCors(res, 200, buildAnsaAgentCard(baseUrl), req);
}
