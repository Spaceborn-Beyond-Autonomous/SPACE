import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  authenticateRequest,
  getJsonBody,
  requireOrgRole,
  sendJsonCors,
} from "../lib/security.js";
import { DEFAULT_ORG_ID, store } from "../lib/supabaseAdmin.js";

function detectEdaTools() {
  const candidates = ["iverilog", "vvp", "verilator", "yosys", "openlane", "openroad", "klayout"];
  const found = {};
  const pathDirs = ["/opt/space-tools/bin", ...(process.env.PATH || "").split(path.delimiter)]
    .filter(Boolean);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];

  for (const bin of candidates) {
    found[bin] = false;
    for (const dir of pathDirs) {
      for (const ext of exts) {
        if (fs.existsSync(path.join(dir, bin + ext))) {
          found[bin] = true;
          break;
        }
      }
      if (found[bin]) break;
    }
  }
  return found;
}

function sanitizeIdentifier(raw, fallback = "top") {
  const cleaned = String(raw || "").trim().replace(/[^A-Za-z0-9_]/g, "");
  if (!cleaned || /^\d/.test(cleaned)) return fallback;
  return cleaned;
}

function sanitizeFilename(raw, fallback = "design.sv") {
  const base = path.basename(String(raw || fallback)).replace(/[^A-Za-z0-9._-]/g, "_");
  return base || fallback;
}

function scrubbedEnv(workDir) {
  return {
    PATH: [
      "/opt/space-tools/bin",
      process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    ]
      .filter(Boolean)
      .join(path.delimiter),
    HOME: workDir,
    TMPDIR: workDir,
    TMP: workDir,
    TEMP: workDir,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
  };
}

function execTool(cmd, args, cwd, timeoutMs = 20_000) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { cwd, env: scrubbedEnv(cwd), timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          exitCode: err ? (typeof err.code === "number" ? err.code : 1) : 0,
          stdout: String(stdout || ""),
          stderr: String(stderr || ""),
        });
      }
    );
  });
}

function detectBlockingInSequentialBlock(verilogCode) {
  const lines = String(verilogCode || "").split(/\r?\n/);
  let inBlockComment = false;
  let inSeq = false;
  let beginDepth = 0;
  let awaitingBody = false;

  for (const rawLine of lines) {
    let line = rawLine;
    if (inBlockComment) {
      const endIdx = line.indexOf("*/");
      if (endIdx === -1) continue;
      line = line.slice(endIdx + 2);
      inBlockComment = false;
    }
    line = line.replace(/\/\*[\s\S]*?\*\//g, "");
    const openBlock = line.indexOf("/*");
    if (openBlock !== -1) {
      line = line.slice(0, openBlock);
      inBlockComment = true;
    }
    const slIdx = line.indexOf("//");
    if (slIdx !== -1) {
      line = line.slice(0, slIdx);
    }

    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/\bendmodule\b/.test(trimmed) || /\balways_comb\b|\balways\s*@\s*\(\s*\*\s*\)/.test(trimmed)) {
      inSeq = false;
      beginDepth = 0;
      awaitingBody = false;
    }

    if (/\balways_ff\b|\balways\s*@\s*\([^)]*\b(?:posedge|negedge)\b/.test(trimmed)) {
      inSeq = true;
      beginDepth = 0;
      awaitingBody = true;
    }

    if (!inSeq) continue;

    const begins = (trimmed.match(/\bbegin\b/g) || []).length;
    const ends = (trimmed.match(/\bend\b/g) || []).length;
    beginDepth += begins - ends;
    if (begins > 0) {
      awaitingBody = false;
    }

    if (
      /\b[A-Za-z_]\w*\s*(?<![!<>=])=(?!=)\s*[^;]+;/.test(trimmed) &&
      !/\b(parameter|localparam|for|int)\b/.test(trimmed)
    ) {
      return true;
    }

    if (beginDepth <= 0 && !awaitingBody) {
      inSeq = false;
      beginDepth = 0;
    } else if (awaitingBody && begins === 0 && !/\balways_ff\b|\balways\s*@/.test(trimmed) && /;/.test(trimmed)) {
      inSeq = false;
      awaitingBody = false;
    }
  }

  return false;
}

export function runRtlStaticReview(verilogCode) {
  const code = String(verilogCode || "");
  const modMatch = code.match(/\bmodule\s+([A-Za-z_]\w*)/);
  const endModMatch = /\bendmodule\b/.test(code);
  const moduleName = modMatch ? modMatch[1] : "unnamed_rtl_unit";

  const hasClock = /\bclk\b|\bclock\b/i.test(code);
  const hasReset = /\brst(_n)?\b|\breset(_n)?\b|areset/i.test(code);
  const hasAlwaysFf = /\balways_ff\b|\balways\s*@\s*\([^)]*\b(?:posedge|negedge)\b/.test(code);

  const hasBlockingInSeq = hasAlwaysFf && detectBlockingInSequentialBlock(code);

  const hasLatchRisk =
    /\balways_comb\b/.test(code) && /\bif\b/.test(code) && !/\belse\b/.test(code);

  const syntaxValid = Boolean(modMatch && endModMatch);

  const stages = [
    {
      stage: "1. Module Structure",
      tool: "Static SV/Verilog Check",
      status: syntaxValid ? "STATIC_PASS" : "STATIC_FAIL",
      detail: syntaxValid
        ? `Found module '${moduleName}' with matching endmodule.`
        : "Missing top-level 'module <name>' or 'endmodule'.",
    },
    {
      stage: "2. Sequential Hygiene",
      tool: "Static Lint",
      status: hasBlockingInSeq ? "STATIC_WARN" : "STATIC_PASS",
      detail: hasBlockingInSeq
        ? "Blocking '=' found in sequential block; replace with '<='."
        : "No blocking '=' assignment pattern detected in always_ff.",
    },
    {
      stage: "3. Reset & Latch Audit",
      tool: "Static Lint",
      status: hasLatchRisk
        ? "STATIC_WARN"
        : hasReset || !hasAlwaysFf
        ? "STATIC_PASS"
        : "STATIC_WARN",
      detail: hasLatchRisk
        ? "Incomplete if/else in always_comb may infer an unintended latch."
        : hasReset || !hasAlwaysFf
        ? hasClock
          ? "Clock and reset identifiers present in module."
          : "Combinational structure reviewed."
        : "Sequential block detected without explicit rst/reset signal.",
    },
    {
      stage: "4. Simulation & Synthesis",
      tool: "Verilator / Icarus / Yosys",
      status: "REQUIRES_EDA_TOOL",
      detail: "Requires host/worker iverilog, verilator, or yosys binary.",
    },
    {
      stage: "5. P&R / DRC / GDSII",
      tool: "OpenLane / KLayout",
      status: "REQUIRES_EDA_TOOL",
      detail: "Requires external foundry PDK & OpenLane/KLayout signoff.",
    },
  ];

  return {
    moduleName,
    stages,
    staticLintClean: stages.slice(0, 3).every((s) => s.status === "STATIC_PASS"),
    verificationScope: "static-pattern-review-only",
  };
}

/**
 * Deterministic VCD waveform parser supporting $timescale, $scope/$upscope, $var,
 * $enddefinitions, timestamps (#N), scalar transitions, and vector/real transitions.
 */
export function parseVcdText(vcdText) {
  const raw = String(vcdText || "");
  let timescale = "1ns";
  let endTime = 0;
  let currentTime = 0;
  const scopeStack = [];
  const signals = [];
  const signalSeen = new Set();
  const transitions = [];

  // Extract $timescale ... $end (can span multiple lines)
  const tsMatch = raw.match(/\$timescale\s+([\s\S]*?)\$end/);
  if (tsMatch) {
    timescale = tsMatch[1].replace(/\s+/g, " ").trim() || "1ns";
  }

  let inHeader = true;
  let inComment = false;
  const lines = raw.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (inComment) {
      if (line.includes("$end")) {
        inComment = false;
      }
      continue;
    }

    if (inHeader) {
      if (line.startsWith("$comment")) {
        if (!line.includes("$end")) {
          inComment = true;
        }
        continue;
      }
      if (line.startsWith("$scope")) {
        const parts = line.split(/\s+/);
        if (parts.length >= 3) {
          scopeStack.push(parts[2]);
        }
        continue;
      }
      if (line.startsWith("$upscope")) {
        scopeStack.pop();
        continue;
      }
      if (line.startsWith("$var")) {
        // $var wire 1 ! clk $end  OR  $var reg 8 " count [7:0] $end
        const cleaned = line.replace(/\$end$/, "").trim();
        const parts = cleaned.split(/\s+/);
        if (parts.length >= 5) {
          const type = parts[1];
          const width = Math.max(1, Number.parseInt(parts[2], 10) || 1);
          const idCode = parts[3];
          const name = parts[4];
          const scope = scopeStack.join(".") || "top";
          if (!signalSeen.has(`${idCode}:${scope}:${name}`)) {
            signalSeen.add(`${idCode}:${scope}:${name}`);
            signals.push({ idCode, name, scope, width, type });
          }
        }
        continue;
      }
      if (line.includes("$enddefinitions")) {
        inHeader = false;
        continue;
      }
      continue;
    }

    if (line.startsWith("$comment")) {
      if (!line.includes("$end")) {
        inComment = true;
      }
      continue;
    }

    if (line.startsWith("$")) {
      // Ignore $dumpvars / $end / $dumpon / $dumpoff blocks
      continue;
    }

    if (line.startsWith("#")) {
      const t = Number(line.slice(1).trim());
      if (Number.isFinite(t)) {
        currentTime = t;
        if (t > endTime) endTime = t;
      }
      continue;
    }

    // Vector or real transition: b1010 <id> or r1.5 <id>
    if (
      line.startsWith("b") ||
      line.startsWith("B") ||
      line.startsWith("r") ||
      line.startsWith("R")
    ) {
      const spaceIdx = line.search(/\s+/);
      if (spaceIdx > 1) {
        const value = line.slice(1, spaceIdx);
        const signalId = line.slice(spaceIdx).trim();
        if (signalId) {
          transitions.push({ time: currentTime, signalId, value });
        }
      }
      continue;
    }

    // Scalar transition: 0!, 1!, x!, z!
    const first = line[0];
    if (["0", "1", "x", "X", "z", "Z"].includes(first) && line.length >= 2) {
      const signalId = line.slice(1).trim();
      if (signalId) {
        transitions.push({ time: currentTime, signalId, value: first.toLowerCase() });
      }
    }
  }

  return {
    timescale,
    endTime,
    signals,
    transitions,
  };
}

function buildYosysScript(filename, topModule) {
  return [
    `# SPACE Auto-Generated Yosys Synthesis Script`,
    `read_verilog -sv ${filename}`,
    `hierarchy -check -top ${topModule}`,
    `proc; opt; fsm; opt; memory; opt`,
    `techmap; opt`,
    `stat`,
    `write_json synth_netlist.json`,
  ].join("\n");
}

function parseYosysCellStats(stdout) {
  const stats = {};
  const lines = String(stdout || "").split(/\r?\n/);
  let inCells = false;
  for (const line of lines) {
    if (/Number of cells:/i.test(line)) {
      const m = line.match(/Number of cells:\s*(\d+)/i);
      if (m) stats.totalCells = Number(m[1]);
      inCells = true;
      continue;
    }
    if (inCells) {
      const cellMatch = line.match(/^\s{2,}(\S+)\s+(\d+)\s*$/);
      if (cellMatch) {
        stats[cellMatch[1]] = Number(cellMatch[2]);
      } else if (line.trim() === "") {
        inCells = false;
      }
    }
  }
  return stats;
}

function buildOpenLanePlan(body) {
  const designName = sanitizeIdentifier(body.designName || body.topModule || "space_design");
  const pdk = String(body.pdk || "sky130A").replace(/[^A-Za-z0-9_-]/g, "") || "sky130A";
  const clockPort = sanitizeIdentifier(body.clockPort || "clk", "clk");
  const clockPeriodNs = Math.max(1, Number(body.clockPeriodNs) || 10.0);
  const coreUtilization = Math.max(
    10,
    Math.min(90, Number(body.coreUtilization ?? body.utilizationPct ?? 45) || 45)
  );
  const targetDensity = Math.max(0.1, Math.min(0.95, Number(body.targetDensity) || 0.55));
  const verilogFiles = Array.isArray(body.verilogFiles) && body.verilogFiles.length > 0
    ? body.verilogFiles.map((f) => sanitizeFilename(f))
    : [`dir::src/${designName}.sv`];

  const warnings = [];
  if (coreUtilization > 75) {
    warnings.push("FP_CORE_UTIL > 75% may cause routing congestion.");
  }
  if (clockPeriodNs < 2.0 && pdk.startsWith("sky130")) {
    warnings.push("Clock period < 2.0ns (500MHz+) is aggressive for sky130A standard cells.");
  }

  const openlaneConfig = {
    DESIGN_NAME: designName,
    VERILOG_FILES: verilogFiles,
    CLOCK_PORT: clockPort,
    CLOCK_PERIOD: clockPeriodNs,
    FP_SIZING: "relative",
    FP_CORE_UTIL: coreUtilization,
    PL_TARGET_DENSITY: targetDensity,
    PDK: pdk,
    RUN_LINTER: true,
    SYNTH_STRATEGY: "AREA 0",
    DRT_THREADS: 2,
  };

  const sdcConstraints = [
    `# SPACE Generated SDC Constraints for ${designName} (${pdk})`,
    `create_clock [get_ports ${clockPort}] -name core_clk -period ${clockPeriodNs.toFixed(3)}`,
    `set_clock_uncertainty ${(clockPeriodNs * 0.05).toFixed(3)} [get_clocks core_clk]`,
    `set_input_delay ${(clockPeriodNs * 0.2).toFixed(3)} -clock core_clk [all_inputs]`,
    `set_output_delay ${(clockPeriodNs * 0.2).toFixed(3)} -clock core_clk [all_outputs]`,
    `set_load 0.0334 [all_outputs]`,
  ].join("\n");

  return {
    designName,
    pdk,
    openlaneConfig,
    sdcConstraints,
    valid: Boolean(designName && verilogFiles.length > 0),
    warnings,
  };
}

function parsePhysicalSignoffReport(reportText) {
  const text = String(reportText || "");
  const wnsMatch = text.match(/\bwns\b\s*[:=]?\s*(-?\d+(?:\.\d+)?)/i);
  const tnsMatch = text.match(/\btns\b\s*[:=]?\s*(-?\d+(?:\.\d+)?)/i);
  const areaMatch = text.match(/(?:Design|Core|Chip)\s+area\s*[:=]?\s*(\d+(?:\.\d+)?)/i);
  const drcMatch = text.match(/(?:DRC|drc)\s*(?:violations|errors|count)?\s*[:=]?\s*(\d+)/i);

  let lvsClean = null;
  if (/LVS\s*(?:clean|passed|match)/i.test(text) || /circuits\s+match\s+uniquely/i.test(text)) {
    lvsClean = true;
  } else if (/LVS\s*(?:failed|mismatch|error)/i.test(text)) {
    lvsClean = false;
  }

  const wnsNs = wnsMatch ? Number(wnsMatch[1]) : null;
  const tnsNs = tnsMatch ? Number(tnsMatch[1]) : null;
  const coreAreaUm2 = areaMatch ? Number(areaMatch[1]) : null;
  const drcViolations = drcMatch ? Number(drcMatch[1]) : null;

  const notes = [];
  if (wnsNs !== null && wnsNs < 0) notes.push(`Negative WNS (${wnsNs} ns) indicates setup timing violations.`);
  if (drcViolations !== null && drcViolations > 0) notes.push(`${drcViolations} DRC violation(s) reported.`);
  if (lvsClean === false) notes.push("LVS mismatch detected; netlist vs layout check failed.");
  if (notes.length === 0) notes.push("Parsed STA/physical metrics from report text.");

  return {
    wnsNs,
    tnsNs,
    coreAreaUm2,
    drcViolations,
    lvsClean,
    notes,
  };
}

export async function handleRtlEdaRoute(req, res, pathname, url, authCtx) {
  const parsedUrl = url instanceof URL ? url : new URL(req.url || pathname || "/", "http://localhost");
  const cleanPath = pathname || parsedUrl.pathname;

  if (!cleanPath.startsWith("/api/eda")) {
    return false;
  }

  const auth = authCtx || (await authenticateRequest(req));
  if (!auth.authenticated) {
    sendJsonCors(res, 401, { error: auth.error || "Unauthorized" }, req);
    return true;
  }

  const orgId = String(
    req.headers?.["x-space-org"] || parsedUrl.searchParams.get("orgId") || DEFAULT_ORG_ID
  );

  // GET /api/eda/artifacts?projectId=...
  if (req.method === "GET" && cleanPath === "/api/eda/artifacts") {
    const rbac = await requireOrgRole(
      auth,
      orgId,
      ["owner", "admin", "engineer", "viewer"],
      store
    );
    if (!rbac.ok) {
      sendJsonCors(res, rbac.status, { error: rbac.error }, req);
      return true;
    }
    const projectId = parsedUrl.searchParams.get("projectId") || undefined;
    const artifacts = await store.listEdaArtifacts(projectId);
    sendJsonCors(res, 200, { artifacts }, req);
    return true;
  }

  if (req.method !== "POST") {
    return false;
  }

  const rbac = await requireOrgRole(auth, orgId, ["owner", "admin", "engineer"], store);
  if (!rbac.ok) {
    sendJsonCors(res, rbac.status, { error: rbac.error }, req);
    return true;
  }

  let body;
  try {
    body = await getJsonBody(req);
  } catch {
    sendJsonCors(res, 400, { error: "Invalid JSON body" }, req);
    return true;
  }

  // POST /api/eda/vcd/parse
  if (cleanPath === "/api/eda/vcd/parse") {
    const vcdText = String(body.vcd || body.content || "");
    if (!vcdText.trim()) {
      sendJsonCors(res, 400, { error: "VCD content is required" }, req);
      return true;
    }
    const parsed = parseVcdText(vcdText);
    sendJsonCors(res, 200, parsed, req);
    return true;
  }

  // POST /api/eda/simulate
  if (cleanPath === "/api/eda/simulate") {
    const code = String(body.code || "");
    const testbench = String(body.testbench || "");
    const filename = sanitizeFilename(body.filename || "design.sv");
    const tbFilename = sanitizeFilename(body.testbenchFilename || "tb.sv");
    const projectId = body.projectId || body.project_id || null;
    const staticReview = runRtlStaticReview(code);
    const tools = detectEdaTools();

    if (!(tools.iverilog && tools.vvp) && !tools.verilator) {
      sendJsonCors(
        res,
        200,
        {
          executed: false,
          status: "REQUIRES_EDA_TOOL",
          tool: "iverilog/verilator",
          staticReview,
          vcd: null,
          artifact: null,
        },
        req
      );
      return true;
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "space-sim-"));
    try {
      fs.writeFileSync(path.join(workDir, filename), code, "utf8");
      const filesToCompile = [filename];
      if (testbench.trim()) {
        fs.writeFileSync(path.join(workDir, tbFilename), testbench, "utf8");
        filesToCompile.push(tbFilename);
      }

      if (tools.iverilog && tools.vvp) {
        const compile = await execTool(
          "iverilog",
          ["-g2012", "-o", "sim.out", ...filesToCompile],
          workDir
        );
        if (!compile.ok) {
          sendJsonCors(
            res,
            200,
            {
              executed: true,
              status: "FAILED",
              tool: "iverilog",
              stdout: compile.stdout,
              stderr: compile.stderr,
              staticReview,
              vcd: null,
            },
            req
          );
          return true;
        }
        const run = await execTool("vvp", ["sim.out"], workDir);
        const vcdFile = fs
          .readdirSync(workDir)
          .find((f) => f.toLowerCase().endsWith(".vcd"));
        let vcd = null;
        let artifact = null;
        if (vcdFile) {
          const vcdContent = fs.readFileSync(path.join(workDir, vcdFile), "utf8");
          vcd = parseVcdText(vcdContent);
          artifact = await store.saveEdaArtifact({
            project_id: projectId,
            artifact_type: "vcd",
            filename: vcdFile,
            storage_path: `eda-artifacts/${projectId || "scratch"}/${vcdFile}`,
            sha256: crypto.createHash("sha256").update(vcdContent).digest("hex"),
            metadata: { timescale: vcd.timescale, endTime: vcd.endTime, signalCount: vcd.signals.length },
          });
        }
        sendJsonCors(
          res,
          200,
          {
            executed: true,
            status: run.ok ? "SUCCEEDED" : "FAILED",
            tool: "iverilog+vvp",
            stdout: [compile.stdout, run.stdout].filter(Boolean).join("\n"),
            stderr: [compile.stderr, run.stderr].filter(Boolean).join("\n"),
            vcd,
            staticReview,
            artifact,
          },
          req
        );
        return true;
      }

      const lintRun = await execTool("verilator", ["--lint-only", "-Wall", filename], workDir);
      sendJsonCors(
        res,
        200,
        {
          executed: true,
          status: lintRun.ok ? "SUCCEEDED" : "FAILED",
          tool: "verilator",
          stdout: lintRun.stdout,
          stderr: lintRun.stderr,
          vcd: null,
          staticReview,
        },
        req
      );
      return true;
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  // POST /api/eda/synthesize
  if (cleanPath === "/api/eda/synthesize") {
    const code = String(body.code || "");
    const filename = sanitizeFilename(body.filename || "design.sv");
    const modMatch = code.match(/\bmodule\s+([A-Za-z_]\w*)/);
    const topModule = sanitizeIdentifier(body.topModule || modMatch?.[1] || "top");
    const generatedScript = buildYosysScript(filename, topModule);
    const tools = detectEdaTools();

    if (!tools.yosys) {
      sendJsonCors(
        res,
        200,
        {
          executed: false,
          status: "REQUIRES_EDA_TOOL",
          tool: "yosys",
          generatedScript,
        },
        req
      );
      return true;
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "space-yosys-"));
    try {
      fs.writeFileSync(path.join(workDir, filename), code, "utf8");
      fs.writeFileSync(path.join(workDir, "synth.ys"), generatedScript, "utf8");
      const run = await execTool("yosys", ["-s", "synth.ys"], workDir, 30_000);
      const cellStats = parseYosysCellStats(run.stdout);
      const netlistPath = path.join(workDir, "synth_netlist.json");
      if (run.ok && fs.existsSync(netlistPath)) {
        const netlistText = fs.readFileSync(netlistPath, "utf8");
        await store.saveEdaArtifact({
          project_id: body.projectId || body.project_id || null,
          artifact_type: "netlist",
          filename: `${topModule}_synth.json`,
          storage_path: `eda-artifacts/${body.projectId || "scratch"}/${topModule}_synth.json`,
          sha256: crypto.createHash("sha256").update(netlistText).digest("hex"),
          metadata: { cellStats, topModule },
        });
      }
      sendJsonCors(
        res,
        200,
        {
          executed: true,
          status: run.ok ? "SUCCEEDED" : "FAILED",
          tool: "yosys",
          generatedScript,
          cellStats,
          stdout: run.stdout,
          stderr: run.stderr,
        },
        req
      );
      return true;
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  // POST /api/eda/physical/plan
  if (cleanPath === "/api/eda/physical/plan") {
    const plan = buildOpenLanePlan(body);
    sendJsonCors(res, 200, plan, req);
    return true;
  }

  // POST /api/eda/physical/run
  if (cleanPath === "/api/eda/physical/run") {
    const plan = buildOpenLanePlan(body);
    const tools = detectEdaTools();
    const availableTool = tools.openlane
      ? "openlane"
      : tools.openroad
      ? "openroad"
      : tools.klayout
      ? "klayout"
      : null;

    const flowScript = typeof body.flowScript === "string" ? body.flowScript.trim() : "";
    const pdkRoot = process.env.PDK_ROOT?.trim() || "";
    const canRunRealFlow = Boolean(availableTool === "openroad" && flowScript && pdkRoot);

    if (!canRunRealFlow) {
      sendJsonCors(
        res,
        200,
        {
          executed: false,
          status: "REQUIRES_EDA_TOOL",
          tool: availableTool || "openlane/openroad/klayout",
          generatedConfig: plan.openlaneConfig,
          sdcConstraints: plan.sdcConstraints,
          signoffDisclaimer: availableTool
            ? `Host binary '${availableTool}' detected, but real P&R/DRC signoff requires a foundry PDK (PDK_ROOT) and an explicit flow script; no --version fabrication was performed.`
            : "Physical P&R, STA, DRC, and GDSII/OASIS signoff were NOT executed on this host. Install OpenLane/OpenROAD/KLayout and a foundry PDK (e.g. sky130A) for real signoff.",
        },
        req
      );
      return true;
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "space-pnr-"));
    try {
      fs.writeFileSync(
        path.join(workDir, "config.json"),
        JSON.stringify(plan.openlaneConfig, null, 2),
        "utf8"
      );
      fs.writeFileSync(path.join(workDir, "constraints.sdc"), plan.sdcConstraints, "utf8");
      fs.writeFileSync(path.join(workDir, "flow.tcl"), flowScript, "utf8");
      const run = await execTool("openroad", ["-exit", "flow.tcl"], workDir, 30_000);
      sendJsonCors(
        res,
        200,
        {
          executed: true,
          status: run.ok ? "SUCCEEDED" : "FAILED",
          tool: "openroad",
          generatedConfig: plan.openlaneConfig,
          signoffDisclaimer:
            "OpenROAD script executed; verify foundry PDK signoff rules before tapeout.",
          stdout: run.stdout,
          stderr: run.stderr,
        },
        req
      );
      return true;
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  // POST /api/eda/physical/parse-report
  if (cleanPath === "/api/eda/physical/parse-report") {
    const reportText = String(body.report || body.reportText || body.content || "");
    const summary = parsePhysicalSignoffReport(reportText);
    const projectId = body.projectId || body.project_id || null;
    const registeredArtifacts = [];

    if (body.registerArtifact !== false) {
      const artifactType = ["gdsii", "oasis", "report"].includes(body.artifactType)
        ? body.artifactType
        : "report";
      const filename = sanitizeFilename(
        body.filename || (artifactType === "gdsii" ? "signoff.gds" : artifactType === "oasis" ? "signoff.oas" : "sta_signoff_report.txt")
      );
      const saved = await store.saveEdaArtifact({
        project_id: projectId,
        artifact_type: artifactType,
        filename,
        storage_path: `eda-artifacts/${projectId || "scratch"}/${filename}`,
        sha256: crypto.createHash("sha256").update(reportText || filename).digest("hex"),
        metadata: summary,
      });
      registeredArtifacts.push(saved);
    }

    if (body.gdsiiFilename) {
      const gdsName = sanitizeFilename(body.gdsiiFilename, "design.gds");
      const gdsArtifact = await store.saveEdaArtifact({
        project_id: projectId,
        artifact_type: gdsName.endsWith(".oas") ? "oasis" : "gdsii",
        filename: gdsName,
        storage_path: `eda-artifacts/${projectId || "scratch"}/${gdsName}`,
        sha256: crypto.createHash("sha256").update(gdsName).digest("hex"),
        metadata: { drcViolations: summary.drcViolations, lvsClean: summary.lvsClean },
      });
      registeredArtifacts.push(gdsArtifact);
    }

    sendJsonCors(res, 200, { ...summary, summary, artifacts: registeredArtifacts }, req);
    return true;
  }

  return false;
}
