import type {
  KicadComponent,
  KicadNet,
  PcbBomEntry,
  PcbErcIssue,
} from "./types";

type SExprNode = string | SExprList;
interface SExprList extends Array<SExprNode> {}

export interface KicadParseResult {
  format: "kicad_sch" | "kicad_net" | "kicad_legacy" | "unknown";
  components: KicadComponent[];
  powerSymbols: KicadComponent[];
  nets: KicadNet[];
  bom: PcbBomEntry[];
  issues: PcbErcIssue[];
  powerFlags: string[];
  status: "PASS" | "WARN" | "FAIL";
}

function parseSExpressions(input: string): SExprList {
  const root: SExprList = [];
  const stack: SExprList[] = [root];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === "(") {
      const nextList: SExprList = [];
      stack[stack.length - 1].push(nextList);
      stack.push(nextList);
      i++;
      continue;
    }

    if (ch === ")") {
      if (stack.length > 1) {
        stack.pop();
      }
      i++;
      continue;
    }

    if (ch === '"') {
      i++;
      let str = "";
      while (i < len) {
        const c = input[i];
        if (c === "\\" && i + 1 < len) {
          const next = input[i + 1];
          if (next === "n") str += "\n";
          else if (next === "r") str += "\r";
          else if (next === "t") str += "\t";
          else str += next;
          i += 2;
          continue;
        }
        if (c === '"') {
          i++;
          break;
        }
        str += c;
        i++;
      }
      stack[stack.length - 1].push(str);
      continue;
    }

    const start = i;
    while (i < len && !/[\s()"]/.test(input[i])) {
      i++;
    }
    stack[stack.length - 1].push(input.slice(start, i));
  }

  return root;
}

function isList(node: SExprNode | undefined): node is SExprList {
  return Array.isArray(node);
}

function tagOf(node: SExprNode | undefined): string | null {
  if (!isList(node) || node.length === 0) return null;
  return typeof node[0] === "string" ? node[0] : null;
}

function findChild(list: SExprList, tag: string): SExprList | undefined {
  for (let i = 1; i < list.length; i++) {
    const child = list[i];
    if (tagOf(child) === tag) return child as SExprList;
  }
  return undefined;
}

function findChildren(list: SExprList, tag: string): SExprList[] {
  const out: SExprList[] = [];
  for (let i = 1; i < list.length; i++) {
    const child = list[i];
    if (tagOf(child) === tag) out.push(child as SExprList);
  }
  return out;
}

function scalarArg(list: SExprList | undefined, index = 1): string {
  if (!list || index >= list.length) return "";
  const val = list[index];
  return typeof val === "string" ? val : "";
}

function isPowerSymbol(reference: string, libId: string, value: string): boolean {
  const refUpper = reference.toUpperCase();
  const libLower = libId.toLowerCase();
  const valUpper = value.toUpperCase();
  return (
    refUpper.startsWith("#PWR") ||
    refUpper.startsWith("#FLG") ||
    libLower.startsWith("power:") ||
    valUpper === "PWR_FLAG"
  );
}

function isGroundName(name: string): boolean {
  const u = name.trim().toUpperCase();
  return /^(GND|VSS|AGND|DGND|PGND|EGND|GNDD|GNDA|COM|0)$/.test(u);
}

function isPowerRailName(name: string): boolean {
  const u = name.trim().toUpperCase();
  return (
    isGroundName(u) ||
    /^(\+?\d+(\.\d+)?V\d*|VCC|VDD|VEE|VBAT|VBUS|AVCC|DVCC|VIN|VOUT)$/.test(u)
  );
}

function parseLegacyKicadSch(text: string): {
  components: KicadComponent[];
  powerSymbols: KicadComponent[];
  nets: KicadNet[];
  powerFlags: string[];
  wireCount: number;
} {
  const components: KicadComponent[] = [];
  const powerSymbols: KicadComponent[] = [];
  const netsMap = new Map<string, Set<string>>();
  const powerFlags: string[] = [];
  let wireCount = 0;

  const lines = text.split(/\r?\n/);
  let inComp = false;
  let ref = "";
  let val = "";
  let fp = "";
  let lib = "";

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "$Comp") {
      inComp = true;
      ref = "";
      val = "";
      fp = "";
      lib = "";
      continue;
    }
    if (line === "$EndComp" && inComp) {
      inComp = false;
      if (ref || val) {
        const comp: KicadComponent = {
          reference: ref || "U?",
          value: val || "",
          footprint: fp || "",
          library: lib || undefined,
          quantity: 1,
        };
        if (lib.toUpperCase().includes("PWR_FLAG") || val.toUpperCase() === "PWR_FLAG") {
          powerFlags.push(comp.reference);
        }
        if (isPowerSymbol(comp.reference, lib, comp.value)) {
          powerSymbols.push(comp);
          if (comp.value) {
            if (!netsMap.has(comp.value)) netsMap.set(comp.value, new Set());
            netsMap.get(comp.value)!.add(comp.reference);
          }
        } else {
          components.push(comp);
        }
      }
      continue;
    }
    if (inComp) {
      if (line.startsWith("L ")) {
        const parts = line.split(/\s+/);
        lib = parts[1] || "";
        if (!ref && parts[2]) ref = parts[2];
      } else if (line.startsWith("F 0 ")) {
        const m = line.match(/^F\s+0\s+"([^"]*)"/);
        if (m) ref = m[1];
      } else if (line.startsWith("F 1 ")) {
        const m = line.match(/^F\s+1\s+"([^"]*)"/);
        if (m) val = m[1];
      } else if (line.startsWith("F 2 ")) {
        const m = line.match(/^F\s+2\s+"([^"]*)"/);
        if (m) fp = m[1];
      }
      continue;
    }

    if (line.startsWith("Wire ")) {
      wireCount++;
    } else if (line.startsWith("Text Label ") || line.startsWith("Text GLabel ")) {
      const parts = line.split(/\s+/);
      const labelName = parts[parts.length - 1];
      if (labelName) {
        if (!netsMap.has(labelName)) netsMap.set(labelName, new Set());
      }
    }
  }

  const nets: KicadNet[] = Array.from(netsMap.entries()).map(([name, nodes]) => ({
    name,
    nodes: Array.from(nodes),
  }));

  return { components, powerSymbols, nets, powerFlags, wireCount };
}

export function buildStructuredBom(components: KicadComponent[]): PcbBomEntry[] {
  const grouped = new Map<string, { refs: string[]; value: string; footprint: string; qty: number }>();

  for (const comp of components) {
    const val = (comp.value || "UNSPECIFIED").trim();
    const fp = (comp.footprint || "").trim();
    const key = `${val}\0${fp}`;
    const existing = grouped.get(key);
    const qty = comp.quantity && comp.quantity > 0 ? comp.quantity : 1;
    if (existing) {
      existing.refs.push(comp.reference);
      existing.qty += qty;
    } else {
      grouped.set(key, {
        refs: [comp.reference],
        value: val,
        footprint: fp,
        qty,
      });
    }
  }

  return Array.from(grouped.values()).map((entry) => ({
    reference: entry.refs.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join(", "),
    value: entry.value,
    footprint: entry.footprint,
    quantity: entry.qty,
  }));
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function generateBomCsv(bom: PcbBomEntry[]): string {
  const header = "Reference,Value,Footprint,Quantity";
  const rows = bom.map((row) =>
    [
      escapeCsvCell(row.reference),
      escapeCsvCell(row.value),
      escapeCsvCell(row.footprint),
      escapeCsvCell(row.quantity),
    ].join(",")
  );
  return [header, ...rows].join("\n");
}

/**
 * Pure TypeScript, zero-DOM KiCad schematic (.kicad_sch / legacy .sch) and
 * netlist (.net) parser with deterministic ERC and structured BOM extraction.
 */
export function parseKicadSchematic(text: string): KicadParseResult {
  if (!text || typeof text !== "string" || !text.trim()) {
    return {
      format: "unknown",
      components: [],
      powerSymbols: [],
      nets: [],
      bom: [],
      powerFlags: [],
      issues: [
        {
          severity: "error",
          code: "ERC_EMPTY_SCHEMATIC",
          message: "Schematic or netlist input is empty.",
        },
      ],
      status: "FAIL",
    };
  }

  const trimmed = text.trim();
  const components: KicadComponent[] = [];
  const powerSymbols: KicadComponent[] = [];
  const netsMap = new Map<string, Set<string>>();
  const powerFlags: string[] = [];
  const issues: PcbErcIssue[] = [];

  let format: KicadParseResult["format"] = "unknown";
  let wireCount = 0;
  let noConnectCount = 0;
  const localLabelCounts = new Map<string, number>();
  const globalLabelSet = new Set<string>();
  let symbolPinDeclCount = 0;

  if (trimmed.startsWith("EESchema Schematic File")) {
    format = "kicad_legacy";
    const legacy = parseLegacyKicadSch(trimmed);
    components.push(...legacy.components);
    powerSymbols.push(...legacy.powerSymbols);
    for (const n of legacy.nets) {
      netsMap.set(n.name, new Set(n.nodes));
    }
    powerFlags.push(...legacy.powerFlags);
    wireCount = legacy.wireCount;
  } else if (trimmed.startsWith("(")) {
    const ast = parseSExpressions(trimmed);
    const top = ast.find((n) => isList(n)) as SExprList | undefined;
    const rootTag = tagOf(top);

    if (rootTag === "kicad_sch") {
      format = "kicad_sch";

      const symbols = findChildren(top!, "symbol");
      for (const sym of symbols) {
        const libId = scalarArg(findChild(sym, "lib_id"));
        let reference = "";
        let value = "";
        let footprint = "";

        for (const prop of findChildren(sym, "property")) {
          const propName = scalarArg(prop, 1);
          const propVal = scalarArg(prop, 2);
          if (propName === "Reference") reference = propVal;
          else if (propName === "Value") value = propVal;
          else if (propName === "Footprint") footprint = propVal;
        }

        // Fallback if lib_id encodes part name
        if (!value && libId.includes(":")) {
          value = libId.split(":")[1] || "";
        }

        const pins = findChildren(sym, "pin");
        symbolPinDeclCount += pins.length;

        const comp: KicadComponent = {
          reference: reference || "U?",
          value,
          footprint,
          library: libId || undefined,
          quantity: 1,
        };

        if (
          libId.toUpperCase().includes("PWR_FLAG") ||
          value.toUpperCase() === "PWR_FLAG"
        ) {
          powerFlags.push(comp.reference);
        }

        if (isPowerSymbol(comp.reference, libId, comp.value)) {
          powerSymbols.push(comp);
          if (comp.value && comp.value.toUpperCase() !== "PWR_FLAG") {
            if (!netsMap.has(comp.value)) netsMap.set(comp.value, new Set());
            netsMap.get(comp.value)!.add(comp.reference);
          }
        } else {
          components.push(comp);
        }
      }

      wireCount = findChildren(top!, "wire").length;
      noConnectCount = findChildren(top!, "no_connect").length;

      for (const lbl of findChildren(top!, "label")) {
        const name = scalarArg(lbl, 1);
        if (name) {
          localLabelCounts.set(name, (localLabelCounts.get(name) ?? 0) + 1);
          if (!netsMap.has(name)) netsMap.set(name, new Set());
          netsMap.get(name)!.add(`label:${name}#${localLabelCounts.get(name)}`);
        }
      }

      for (const glbl of [
        ...findChildren(top!, "global_label"),
        ...findChildren(top!, "hierarchical_label"),
      ]) {
        const name = scalarArg(glbl, 1);
        if (name) {
          globalLabelSet.add(name);
          if (!netsMap.has(name)) netsMap.set(name, new Set());
          netsMap.get(name)!.add(`global:${name}`);
        }
      }

      // Support optional embedded (nets (net ...)) blocks
      const netsBlock = findChild(top!, "nets");
      const netItems = netsBlock
        ? findChildren(netsBlock, "net")
        : findChildren(top!, "net");
      for (const netNode of netItems) {
        const name = scalarArg(findChild(netNode, "name")) || scalarArg(netNode, 1);
        if (!name) continue;
        if (!netsMap.has(name)) netsMap.set(name, new Set());
        for (const node of findChildren(netNode, "node")) {
          const ref = scalarArg(findChild(node, "ref"));
          const pin = scalarArg(findChild(node, "pin"));
          if (ref) {
            netsMap.get(name)!.add(pin ? `${ref}.${pin}` : ref);
          }
        }
      }
    } else if (rootTag === "export") {
      format = "kicad_net";

      const compsNode = findChild(top!, "components");
      if (compsNode) {
        for (const compNode of findChildren(compsNode, "comp")) {
          const reference = scalarArg(findChild(compNode, "ref")) || "U?";
          const value = scalarArg(findChild(compNode, "value"));
          const footprint = scalarArg(findChild(compNode, "footprint"));
          const libSource = findChild(compNode, "libsource");
          const libName = scalarArg(findChild(libSource || [], "lib"));
          const partName = scalarArg(findChild(libSource || [], "part"));
          const library = libName && partName ? `${libName}:${partName}` : libName || partName;

          const comp: KicadComponent = {
            reference,
            value,
            footprint,
            library: library || undefined,
            quantity: 1,
          };

          if (
            (library || "").toUpperCase().includes("PWR_FLAG") ||
            value.toUpperCase() === "PWR_FLAG"
          ) {
            powerFlags.push(reference);
          }

          if (isPowerSymbol(reference, library || "", value)) {
            powerSymbols.push(comp);
          } else {
            components.push(comp);
          }
        }
      }

      const netsNode = findChild(top!, "nets");
      if (netsNode) {
        for (const netNode of findChildren(netsNode, "net")) {
          const name = scalarArg(findChild(netNode, "name"));
          if (!name) continue;
          if (!netsMap.has(name)) netsMap.set(name, new Set());
          for (const node of findChildren(netNode, "node")) {
            const ref = scalarArg(findChild(node, "ref"));
            const pin = scalarArg(findChild(node, "pin"));
            if (ref) {
              netsMap.get(name)!.add(pin ? `${ref}.${pin}` : ref);
            }
          }
        }
      }
    }
  }

  const nets: KicadNet[] = Array.from(netsMap.entries()).map(([name, nodes]) => ({
    name,
    nodes: Array.from(nodes),
  }));

  // Deterministic ERC Checks
  if (components.length === 0 && powerSymbols.length === 0 && nets.length === 0) {
    issues.push({
      severity: "error",
      code: "ERC_EMPTY_SCHEMATIC",
      message: "No KiCad symbols, components, or nets were found in the input.",
    });
  }

  // 1. Duplicate designators & unannotated refs & missing footprints
  const seenRefs = new Map<string, number>();
  for (const comp of components) {
    const ref = comp.reference.trim();
    if (!ref || ref.endsWith("?")) {
      issues.push({
        severity: "warning",
        code: "ERC_UNANNOTATED_REF",
        reference: ref || undefined,
        message: `Component reference '${ref || "(empty)"}' is unannotated.`,
      });
    } else {
      seenRefs.set(ref, (seenRefs.get(ref) ?? 0) + 1);
    }

    if (!comp.footprint || !comp.footprint.trim()) {
      issues.push({
        severity: "warning",
        code: "ERC_MISSING_FOOTPRINT",
        reference: ref,
        message: `Component '${ref}' (${comp.value || "no value"}) is missing a footprint assignment.`,
      });
    }
  }

  for (const [ref, count] of seenRefs.entries()) {
    if (count > 1) {
      issues.push({
        severity: "error",
        code: "ERC_DUPLICATE_DESIGNATOR",
        reference: ref,
        message: `Duplicate component designator '${ref}' appears ${count} times.`,
      });
    }
  }

  // 2. Power flag & Ground checks
  const hasPowerNets =
    powerSymbols.length > 0 || nets.some((n) => isPowerRailName(n.name));
  const hasGround =
    powerSymbols.some((p) => isGroundName(p.value)) ||
    nets.some((n) => isGroundName(n.name));

  if (components.length > 0 && !hasGround) {
    issues.push({
      severity: "warning",
      code: "ERC_MISSING_GROUND",
      message: "No ground reference net (GND/VSS) detected in schematic.",
    });
  }

  if (hasPowerNets && powerFlags.length === 0) {
    issues.push({
      severity: "warning",
      code: "ERC_MISSING_PWR_FLAG",
      message:
        "Power rail(s) detected without a PWR_FLAG symbol; ERC cannot verify power source driving.",
    });
  }

  // 3. Floating pins / single-node nets / orphan local labels
  for (const net of nets) {
    if (net.name.toLowerCase().startsWith("unconnected-")) {
      issues.push({
        severity: "warning",
        code: "ERC_FLOATING_PIN",
        reference: net.nodes[0],
        message: `Floating / unconnected pin detected on net '${net.name}'.`,
      });
      continue;
    }

    if (format === "kicad_net" && net.nodes.length === 1) {
      issues.push({
        severity: "warning",
        code: "ERC_FLOATING_PIN",
        reference: net.nodes[0],
        message: `Net '${net.name}' connects to only 1 pin (${net.nodes[0]}).`,
      });
    }
  }

  for (const [lbl, count] of localLabelCounts.entries()) {
    if (count === 1 && !globalLabelSet.has(lbl) && !isPowerRailName(lbl)) {
      issues.push({
        severity: "warning",
        code: "ERC_FLOATING_LABEL",
        message: `Local net label '${lbl}' appears only once (possible floating/dangling net).`,
      });
    }
  }

  if (
    format === "kicad_sch" &&
    components.length > 0 &&
    symbolPinDeclCount > 0 &&
    wireCount === 0 &&
    nets.length === 0 &&
    noConnectCount === 0
  ) {
    issues.push({
      severity: "warning",
      code: "ERC_FLOATING_PIN",
      message: "Placed symbols declare pins, but no wires or net labels connect them.",
    });
  }

  const bom = buildStructuredBom(components);
  const hasError = issues.some((i) => i.severity === "error");
  const hasWarn = issues.some((i) => i.severity === "warning");
  const status: KicadParseResult["status"] = hasError
    ? "FAIL"
    : hasWarn
    ? "WARN"
    : "PASS";

  return {
    format,
    components,
    powerSymbols,
    nets,
    bom,
    issues,
    powerFlags,
    status,
  };
}
