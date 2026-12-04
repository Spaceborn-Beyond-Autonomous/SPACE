import { execFile } from "node:child_process";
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

function detectPcbTools() {
  const candidates = ["kicad-cli", "ngspice"];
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

function extractBalancedBlocks(text, headToken) {
  const blocks = [];
  const needle = `(${headToken}`;
  let idx = 0;

  while (idx < text.length) {
    const start = text.indexOf(needle, idx);
    if (start === -1) break;
    const after = text[start + needle.length];
    if (after && !/[\s\r\n)]/.test(after)) {
      idx = start + needle.length;
      continue;
    }

    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;

    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\" && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (ch === "(") depth += 1;
        else if (ch === ")") {
          depth -= 1;
          if (depth === 0) {
            end = i + 1;
            break;
          }
        }
      }
    }

    if (end === -1) break;
    blocks.push(text.slice(start, end));
    idx = end;
  }

  return blocks;
}

function isPowerSymbol(reference, library, value) {
  const refUpper = String(reference || "").toUpperCase();
  const libLower = String(library || "").toLowerCase();
  const valUpper = String(value || "").toUpperCase();
  return (
    refUpper.startsWith("#PWR") ||
    refUpper.startsWith("#FLG") ||
    libLower.startsWith("power:") ||
    valUpper === "PWR_FLAG"
  );
}

export function parseKicadSchematic(schematicText) {
  const text = String(schematicText || "");
  const components = [];
  const powerSymbols = [];
  const nets = [];

  // 1. KiCad 6/7/8 `.kicad_sch` `(symbol (lib_id "...") ... (property "Reference" "U1") ...)`
  const symbolBlocks = extractBalancedBlocks(text, "symbol");
  for (const blk of symbolBlocks) {
    // Skip library symbol definitions inside `(lib_symbols ...)` which use `(symbol "Device:R"` without `(at` + `(uuid` instance or check for Reference property
    const libMatch = blk.match(/\(lib_id\s+"([^"]+)"\)/);
    if (!libMatch) continue;

    const refMatch = blk.match(/\(property\s+"Reference"\s+"([^"]*)"/);
    const valMatch = blk.match(/\(property\s+"Value"\s+"([^"]*)"/);
    const fpMatch = blk.match(/\(property\s+"Footprint"\s+"([^"]*)"/);

    const reference = refMatch ? refMatch[1].trim() : "";
    if (!reference) continue;

    const comp = {
      reference,
      value: valMatch ? valMatch[1].trim() : "",
      footprint: fpMatch ? fpMatch[1].trim() : "",
      library: libMatch[1].trim(),
    };
    if (isPowerSymbol(comp.reference, comp.library, comp.value)) {
      powerSymbols.push(comp);
    } else {
      components.push(comp);
    }
  }

  // 2. KiCad netlist `(comp (ref R1) (value 10k) (footprint ...))`
  const compBlocks = extractBalancedBlocks(text, "comp");
  for (const blk of compBlocks) {
    const refMatch = blk.match(/\(ref\s+"?([^"\s)]+)"?\)/);
    const valMatch = blk.match(/\(value\s+"?([^"\n)]+)"?\)/);
    const fpMatch = blk.match(/\(footprint\s+"?([^"\n)]+)"?\)/);
    if (refMatch) {
      const comp = {
        reference: refMatch[1].trim(),
        value: valMatch ? valMatch[1].trim().replace(/^"|"$/g, "") : "",
        footprint: fpMatch ? fpMatch[1].trim().replace(/^"|"$/g, "") : "",
      };
      if (isPowerSymbol(comp.reference, comp.library, comp.value)) {
        powerSymbols.push(comp);
      } else {
        components.push(comp);
      }
    }
  }

  // 3. Extract nets from `(net (code ...) (name "...") (node (ref ...) (pin ...)) ...)`
  const netBlocks = extractBalancedBlocks(text, "net");
  for (const blk of netBlocks) {
    const nameMatch = blk.match(/\(name\s+"?([^"\n)]+)"?\)/);
    if (!nameMatch) continue;
    const netName = nameMatch[1].trim().replace(/^"|"$/g, "");
    const nodes = [];
    const nodeBlocks = extractBalancedBlocks(blk, "node");
    for (const nb of nodeBlocks) {
      const r = nb.match(/\(ref\s+"?([^"\s)]+)"?\)/);
      const p = nb.match(/\(pin\s+"?([^"\s)]+)"?\)/);
      if (r && p) {
        nodes.push(`${r[1]}.${p[1]}`);
      }
    }
    nets.push({ name: netName, nodes });
  }

  // Also capture schematic labels `(label "...")` / `(global_label "...")` if no explicit netlist blocks
  if (nets.length === 0) {
    const seenLabels = new Set();
    const labelRe = /\((?:global_label|label|hierarchical_label)\s+"([^"]+)"/g;
    let lm;
    while ((lm = labelRe.exec(text)) !== null) {
      if (!seenLabels.has(lm[1])) {
        seenLabels.add(lm[1]);
        nets.push({ name: lm[1], nodes: [] });
      }
    }
    for (const ps of powerSymbols) {
      if (ps.value && ps.value.toUpperCase() !== "PWR_FLAG" && !seenLabels.has(ps.value)) {
        seenLabels.add(ps.value);
        nets.push({ name: ps.value, nodes: [ps.reference] });
      }
    }
  }

  const hasPwrFlag =
    /PWR_FLAG/i.test(text) ||
    powerSymbols.some((c) => /PWR_FLAG/i.test(c.value) || /PWR_FLAG/i.test(c.library || "")) ||
    components.some((c) => /PWR_FLAG/i.test(c.value) || /PWR_FLAG/i.test(c.library || ""));
  const hasNoConnect = /\(no_connect\b/i.test(text);

  return { components, powerSymbols, nets, hasPwrFlag, hasNoConnect };
}

function runStaticErc(schematicText) {
  const { components, powerSymbols, nets, hasPwrFlag } = parseKicadSchematic(schematicText);
  const issues = [];

  if (components.length === 0 && powerSymbols.length === 0 && nets.length === 0) {
    issues.push({
      severity: "error",
      code: "ERC-EMPTY-SCHEMATIC",
      message: "No KiCad components or nets parsed from schematic/netlist input.",
    });
  }

  // 1. Duplicate designators & unannotated references
  const seenRefs = new Map();
  for (const comp of components) {
    if (comp.reference.startsWith("#")) continue; // power symbols (#PWR01, #FLG01)
    if (/\?$/.test(comp.reference)) {
      issues.push({
        severity: "warning",
        code: "ERC-UNANNOTATED-REF",
        message: `Component reference '${comp.reference}' is unannotated.`,
        reference: comp.reference,
      });
    } else {
      const count = (seenRefs.get(comp.reference) || 0) + 1;
      seenRefs.set(comp.reference, count);
      if (count === 2) {
        issues.push({
          severity: "error",
          code: "ERC-DUPLICATE-DESIGNATOR",
          message: `Duplicate component designator '${comp.reference}' detected.`,
          reference: comp.reference,
        });
      }
    }
    if (!comp.value) {
      issues.push({
        severity: "warning",
        code: "ERC-MISSING-VALUE",
        message: `Component '${comp.reference}' is missing a Value property.`,
        reference: comp.reference,
      });
    }
    if (!comp.footprint) {
      issues.push({
        severity: "warning",
        code: "ERC-MISSING-FOOTPRINT",
        message: `Component '${comp.reference}' has no assigned Footprint.`,
        reference: comp.reference,
      });
    }
  }

  // 2. Power / ground flags audit
  const powerNets = nets.filter((n) => /^(vcc|vdd|vbus|\+\d|gnd|vss|agnd|dgnd)/i.test(n.name));
  const hasGnd =
    nets.some((n) => /^(gnd|vss|agnd|dgnd)/i.test(n.name)) ||
    powerSymbols.some((c) => /gnd|vss/i.test(c.value) || /power:GND/i.test(c.library || "")) ||
    components.some((c) => /gnd|vss/i.test(c.value) || /power:GND/i.test(c.library || ""));
  const hasPower =
    nets.some((n) => /^(vcc|vdd|vbus|\+\d)/i.test(n.name)) ||
    powerSymbols.some((c) => /(vcc|vdd|\+3v3|\+5v)/i.test(c.value) || /power:(VCC|VDD|\+)/i.test(c.library || "")) ||
    components.some((c) => /(vcc|vdd|\+3v3|\+5v)/i.test(c.value) || /power:(VCC|VDD|\+)/i.test(c.library || ""));

  if (components.length > 0 && !hasGnd) {
    issues.push({
      severity: "warning",
      code: "ERC-NO-GROUND-NET",
      message: "No ground reference net (GND/VSS) detected in schematic.",
    });
  }
  if (powerNets.length > 0 && !hasPwrFlag && !hasPower) {
    issues.push({
      severity: "warning",
      code: "ERC-MISSING-PWR-FLAG",
      message: "Power net detected without an explicit PWR_FLAG symbol.",
    });
  }

  // 3. Unconnected pins / single-node nets
  for (const net of nets) {
    if (net.nodes.length === 1 && !powerSymbols.some((p) => p.reference === net.nodes[0])) {
      issues.push({
        severity: "warning",
        code: "ERC-SINGLE-PIN-NET",
        message: `Net '${net.name}' has only 1 connected pin (${net.nodes[0]}).`,
      });
    }
  }

  const hasError = issues.some((i) => i.severity === "error");
  const hasWarn = issues.some((i) => i.severity === "warning");

  return {
    components,
    powerSymbols,
    nets,
    issues,
    staticStatus: hasError ? "FAIL" : hasWarn ? "WARN" : "PASS",
  };
}

function escapeCsvCell(val) {
  const s = String(val ?? "");
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildBom(components) {
  const grouped = new Map();
  const realComps = components.filter((c) => !String(c.reference || "").startsWith("#"));

  for (const c of realComps) {
    const key = `${c.value}::${c.footprint}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        references: [],
        value: c.value || "UNSPECIFIED",
        footprint: c.footprint || "UNASSIGNED",
        quantity: 0,
      });
    }
    const g = grouped.get(key);
    g.references.push(c.reference);
    g.quantity += 1;
  }

  const entries = [...grouped.values()].map((g) => ({
    reference: g.references.join(", "),
    value: g.value,
    footprint: g.footprint,
    quantity: g.quantity,
  }));

  const csvLines = [
    "Reference,Value,Footprint,Quantity",
    ...entries.map((e) =>
      [
        escapeCsvCell(e.reference),
        escapeCsvCell(e.value),
        escapeCsvCell(e.footprint),
        String(e.quantity),
      ].join(",")
    ),
  ];

  return {
    bom: entries,
    entries,
    csv: csvLines.join("\n"),
    totalComponents: realComps.length,
    uniqueParts: entries.length,
  };
}

function validateSpiceNetlist(netlistText) {
  const lines = String(netlistText || "").split(/\r?\n/);
  const nodesSet = new Set();
  const analyses = [];
  const issues = [];
  let hasEnd = false;
  let componentCount = 0;

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line || line.startsWith("*") || line.startsWith(";")) return;
    if (idx === 0 && !line.startsWith(".")) {
      // SPICE line 1 is the title card
      return;
    }

    if (/^\.end\b/i.test(line)) {
      hasEnd = true;
      return;
    }

    if (/^\.(tran|ac|dc|op|noise|tf|sens)\b/i.test(line)) {
      analyses.push(line);
      return;
    }

    if (/^[RCLVIDQMX]/i.test(line)) {
      const tokens = line.split(/\s+/);
      const prefix = tokens[0][0].toUpperCase();
      const minTokens = prefix === "M" ? 6 : prefix === "Q" ? 5 : 4;
      componentCount += 1;
      if (tokens.length < minTokens) {
        issues.push({
          severity: "error",
          code: "SPICE-SYNTAX",
          message: `Line ${idx + 1}: SPICE element '${tokens[0]}' has too few tokens.`,
        });
      } else if (prefix === "Q") {
        nodesSet.add(tokens[1]);
        nodesSet.add(tokens[2]);
        nodesSet.add(tokens[3]);
        if (
          tokens.length >= 6 &&
          !/=/.test(tokens[4]) &&
          !/=/.test(tokens[5]) &&
          !/^(off|temp|ic|area|m)$/i.test(tokens[5])
        ) {
          nodesSet.add(tokens[4]);
        }
      } else if (prefix === "M") {
        nodesSet.add(tokens[1]);
        nodesSet.add(tokens[2]);
        nodesSet.add(tokens[3]);
        nodesSet.add(tokens[4]);
      } else if (prefix === "X") {
        let endIdx = tokens.length;
        for (let i = 1; i < tokens.length; i += 1) {
          if (/=|^(PARAMS:)$/i.test(tokens[i])) {
            endIdx = i;
            break;
          }
        }
        const nodeEnd = Math.max(2, endIdx - 1);
        for (let i = 1; i < nodeEnd; i += 1) {
          nodesSet.add(tokens[i]);
        }
      } else {
        nodesSet.add(tokens[1]);
        nodesSet.add(tokens[2]);
      }
    }
  });

  if (componentCount === 0) {
    issues.push({
      severity: "error",
      code: "SPICE-EMPTY",
      message: "No SPICE circuit elements (R/C/L/V/I/D/Q/M/X) found.",
    });
  }
  if (!hasEnd) {
    issues.push({
      severity: "warning",
      code: "SPICE-MISSING-END",
      message: "Missing '.end' directive at end of SPICE netlist.",
    });
  }
  if (!nodesSet.has("0")) {
    issues.push({
      severity: "warning",
      code: "SPICE-NO-REF-NODE",
      message: "Reference ground node '0' not found in netlist.",
    });
  }

  return {
    nodes: [...nodesSet],
    analyses,
    issues,
  };
}

function parseManifestInput(body) {
  let manifestObj = null;
  if (body.manifest && typeof body.manifest === "object") {
    manifestObj = body.manifest;
  } else if (typeof body.manifest === "string" && body.manifest.trim().startsWith("{")) {
    try {
      manifestObj = JSON.parse(body.manifest);
    } catch {
      manifestObj = null;
    }
  }

  const rawPcb = String(body.pcb || body.kicadPcb || body.pcbText || body.content || "");
  if (!manifestObj && !body.pcb && !body.kicadPcb && rawPcb.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(rawPcb);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        manifestObj = parsed;
      }
    } catch {
      manifestObj = null;
    }
  }

  const extractFileList = (arr) =>
    Array.isArray(arr)
      ? arr
          .map((item) =>
            typeof item === "string" ? item : item?.filename || item?.name || item?.path || ""
          )
          .filter(Boolean)
      : [];

  let gerberFiles = extractFileList(body.gerberFiles);
  if (gerberFiles.length === 0 && manifestObj) {
    gerberFiles = [
      ...extractFileList(manifestObj.gerberFiles),
      ...extractFileList(manifestObj.files),
      ...extractFileList(manifestObj.layers),
    ];
  }

  const layerTypes = Array.isArray(manifestObj?.layers)
    ? manifestObj.layers.map((l) => String(l?.type || "").toLowerCase()).filter(Boolean)
    : [];

  const pcbText = !manifestObj || body.pcb || body.kicadPcb ? rawPcb : "";
  return { pcbText, manifestObj, gerberFiles, layerTypes };
}

function parseKicadCliViolationsJson(outPath, defaultCode) {
  if (!fs.existsSync(outPath)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(outPath, "utf8"));
    const rawViolations = [
      ...(Array.isArray(data?.violations) ? data.violations : []),
      ...(Array.isArray(data?.unconnected_items) ? data.unconnected_items : []),
      ...(Array.isArray(data?.schematic_parity) ? data.schematic_parity : []),
      ...(Array.isArray(data?.sheets)
        ? data.sheets.flatMap((s) => (Array.isArray(s?.violations) ? s.violations : []))
        : []),
    ];
    return rawViolations.map((v) => ({
      severity:
        v?.severity === "warning" ? "warning" : v?.severity === "info" ? "info" : "error",
      code: String(v?.type || defaultCode),
      message: String(v?.description || v?.message || `${defaultCode} violation detected.`),
    }));
  } catch {
    return [];
  }
}

function validateGerberOrPcbStatic(body) {
  const issues = [];
  const { pcbText, manifestObj, gerberFiles, layerTypes } = parseManifestInput(body);

  if (pcbText.trim()) {
    if (!/\(kicad_pcb\b/.test(pcbText)) {
      issues.push({
        severity: "error",
        code: "PCB-INVALID-HEADER",
        message: "Provided PCB file does not contain a valid '(kicad_pcb ...)' root expression.",
      });
    }
    if (!/\(layers\b/.test(pcbText)) {
      issues.push({
        severity: "warning",
        code: "PCB-MISSING-LAYERS",
        message: "No '(layers ...)' section found in KiCad PCB.",
      });
    }
  } else if (gerberFiles.length > 0 || manifestObj) {
    const lower = gerberFiles.map((f) => f.toLowerCase());
    const hasTopCopper =
      layerTypes.includes("copper_top") ||
      lower.some((f) => f.endsWith(".gtl") || f.includes("f_cu") || f.includes("f.cu"));
    const hasBottomCopper =
      layerTypes.includes("copper_bottom") ||
      lower.some((f) => f.endsWith(".gbl") || f.includes("b_cu") || f.includes("b.cu"));
    const hasDrill =
      layerTypes.includes("drill") ||
      lower.some((f) => f.endsWith(".drl") || f.endsWith(".xln"));
    if (!hasTopCopper) {
      issues.push({ severity: "warning", code: "GERBER-NO-F-CU", message: "Missing top copper Gerber (.gtl / F_Cu)." });
    }
    if (!hasBottomCopper) {
      issues.push({ severity: "warning", code: "GERBER-NO-B-CU", message: "Missing bottom copper Gerber (.gbl / B_Cu)." });
    }
    if (!hasDrill) {
      issues.push({ severity: "warning", code: "GERBER-NO-DRILL", message: "Missing Excellon drill file (.drl)." });
    }
    if (manifestObj && typeof manifestObj.minTraceMm === "number" && manifestObj.minTraceMm < 0.1) {
      issues.push({ severity: "warning", code: "DFM-MIN-TRACE", message: `minTraceMm (${manifestObj.minTraceMm}mm) is below standard 0.10mm fab capability.` });
    }
    if (manifestObj && typeof manifestObj.minClearanceMm === "number" && manifestObj.minClearanceMm < 0.1) {
      issues.push({ severity: "warning", code: "DFM-MIN-CLEARANCE", message: `minClearanceMm (${manifestObj.minClearanceMm}mm) is below standard 0.10mm fab capability.` });
    }
  } else {
    issues.push({
      severity: "info",
      code: "DRC-REQUIRES-KICAD",
      message: "Provide .kicad_pcb content or gerberFiles manifest; full DRC requires kicad-cli.",
    });
  }

  return issues;
}

export async function handlePcbRoute(req, res, pathname, url, authCtx) {
  const parsedUrl = url instanceof URL ? url : new URL(req.url || pathname || "/", "http://localhost");
  const cleanPath = pathname || parsedUrl.pathname;

  if (!cleanPath.startsWith("/api/pcb")) {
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

  // POST /api/pcb/erc
  if (cleanPath === "/api/pcb/erc") {
    const schematic = String(body.schematic || body.schematicText || body.netlist || body.content || "");
    const staticResult = runStaticErc(schematic);
    const tools = detectPcbTools();

    if (!tools["kicad-cli"] || !schematic.trim()) {
      sendJsonCors(
        res,
        200,
        {
          executed: false,
          status: staticResult.staticStatus,
          toolStatus: tools["kicad-cli"] ? "SKIPPED" : "REQUIRES_EDA_TOOL",
          components: staticResult.components,
          nets: staticResult.nets,
          issues: staticResult.issues,
        },
        req
      );
      return true;
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "space-erc-"));
    try {
      const schPath = path.join(workDir, "design.kicad_sch");
      const outPath = path.join(workDir, "erc.json");
      fs.writeFileSync(schPath, schematic, "utf8");
      const run = await execTool(
        "kicad-cli",
        ["sch", "erc", "--exit-code-violations", "--format", "json", "--output", outPath, schPath],
        workDir
      );
      const kicadIssues = parseKicadCliViolationsJson(outPath, "KICAD-ERC");
      const issues = kicadIssues.length > 0 ? [...staticResult.issues, ...kicadIssues] : staticResult.issues;
      const hasError = !run.ok || issues.some((i) => i.severity === "error");
      const hasWarn = issues.some((i) => i.severity === "warning");
      sendJsonCors(
        res,
        200,
        {
          executed: true,
          status: hasError ? "FAIL" : hasWarn ? "WARN" : "PASS",
          components: staticResult.components,
          nets: staticResult.nets,
          issues,
          rawOutput: [run.stdout, run.stderr].filter(Boolean).join("\n"),
        },
        req
      );
      return true;
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  // POST /api/pcb/bom
  if (cleanPath === "/api/pcb/bom") {
    let components = Array.isArray(body.components) ? body.components : null;
    if (!components) {
      const schematic = String(body.schematic || body.schematicText || body.netlist || body.content || "");
      components = parseKicadSchematic(schematic).components;
    }
    const bom = buildBom(components);
    sendJsonCors(res, 200, bom, req);
    return true;
  }

  // POST /api/pcb/drc
  if (cleanPath === "/api/pcb/drc") {
    const staticIssues = validateGerberOrPcbStatic(body);
    const { pcbText } = parseManifestInput(body);
    const tools = detectPcbTools();

    if (!tools["kicad-cli"] || !pcbText.trim()) {
      sendJsonCors(
        res,
        200,
        {
          executed: false,
          status: "REQUIRES_EDA_TOOL",
          tool: "kicad-cli",
          issues: staticIssues,
        },
        req
      );
      return true;
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "space-drc-"));
    try {
      const pcbPath = path.join(workDir, "board.kicad_pcb");
      const outPath = path.join(workDir, "drc.json");
      fs.writeFileSync(pcbPath, pcbText, "utf8");
      const run = await execTool(
        "kicad-cli",
        ["pcb", "drc", "--exit-code-violations", "--format", "json", "--output", outPath, pcbPath],
        workDir
      );
      const kicadIssues = parseKicadCliViolationsJson(outPath, "KICAD-DRC");
      const issues = kicadIssues.length > 0 ? [...staticIssues, ...kicadIssues] : staticIssues;
      const hasError = !run.ok || issues.some((i) => i.severity === "error");
      sendJsonCors(
        res,
        200,
        {
          executed: true,
          status: hasError ? "FAIL" : "PASS",
          issues,
          rawOutput: [run.stdout, run.stderr].filter(Boolean).join("\n"),
        },
        req
      );
      return true;
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  // POST /api/pcb/spice
  if (cleanPath === "/api/pcb/spice") {
    const netlist = String(body.netlist || body.spice || body.content || "");
    const staticSpice = validateSpiceNetlist(netlist);
    const tools = detectPcbTools();

    if (!tools.ngspice) {
      sendJsonCors(
        res,
        200,
        {
          executed: false,
          status: "REQUIRES_EDA_TOOL",
          tool: "ngspice",
          nodes: staticSpice.nodes,
          analyses: staticSpice.analyses,
          issues: staticSpice.issues,
        },
        req
      );
      return true;
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "space-spice-"));
    try {
      const cirPath = path.join(workDir, "circuit.cir");
      fs.writeFileSync(cirPath, netlist, "utf8");
      const run = await execTool("ngspice", ["-b", cirPath], workDir);
      sendJsonCors(
        res,
        200,
        {
          executed: true,
          status: run.ok ? "SUCCEEDED" : "FAILED",
          nodes: staticSpice.nodes,
          analyses: staticSpice.analyses,
          issues: staticSpice.issues,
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

  return false;
}
