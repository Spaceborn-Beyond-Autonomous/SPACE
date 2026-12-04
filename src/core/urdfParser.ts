import type {
  UrdfInertial,
  UrdfJoint,
  UrdfLink,
  UrdfValidationReport,
} from "./types";

interface XmlElement {
  tag: string;
  attrs: Record<string, string>;
  children: XmlElement[];
}

const VALID_JOINT_TYPES = new Set([
  "revolute",
  "continuous",
  "prismatic",
  "fixed",
  "floating",
  "planar",
]);

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrText)) !== null) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : (m[3] ?? "");
  }
  return attrs;
}

function parseXmlMinimal(xmlText: string): {
  roots: XmlElement[];
  errors: string[];
} {
  // Strip comments and processing instructions / doctype declarations until fixed point
  let cleaned = xmlText;
  let prevCleaned: string;
  do {
    prevCleaned = cleaned;
    cleaned = cleaned
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<\?[\s\S]*?\?>/g, "")
      .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
      .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  } while (cleaned !== prevCleaned);

  const roots: XmlElement[] = [];
  const stack: XmlElement[] = [];
  const errors: string[] = [];

  const tagRe = /<\s*(\/?)\s*([A-Za-z_][\w:.-]*)([^>]*?)\s*(\/?)\s*>/g;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(cleaned)) !== null) {
    const isClosing = match[1] === "/";
    const tag = match[2];
    const attrRaw = match[3] || "";
    const isSelfClosing = match[4] === "/";

    if (isClosing) {
      if (stack.length === 0) {
        errors.push(`Unexpected closing tag </${tag}>.`);
        continue;
      }
      const top = stack[stack.length - 1];
      if (top.tag !== tag) {
        errors.push(`Mismatched closing tag </${tag}>; expected </${top.tag}>.`);
      }
      stack.pop();
      continue;
    }

    const elem: XmlElement = {
      tag,
      attrs: parseAttributes(attrRaw),
      children: [],
    };

    if (stack.length > 0) {
      stack[stack.length - 1].children.push(elem);
    } else {
      roots.push(elem);
    }

    if (!isSelfClosing) {
      stack.push(elem);
    }
  }

  if (stack.length > 0) {
    errors.push(`Unclosed XML tag(s): ${stack.map((s) => `<${s.tag}>`).join(", ")}.`);
  }

  return { roots, errors };
}

function findChild(el: XmlElement, tagName: string): XmlElement | undefined {
  return el.children.find((c) => c.tag === tagName);
}

function findChildren(el: XmlElement, tagName: string): XmlElement[] {
  return el.children.filter((c) => c.tag === tagName);
}

function parseFiniteNum(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : Number.NaN;
}

/**
 * Pure TypeScript, zero-DOM URDF XML parser and kinematic tree validator.
 */
export function parseAndValidateUrdf(xmlText: string): UrdfValidationReport {
  const issues: UrdfValidationReport["issues"] = [];

  if (!xmlText || typeof xmlText !== "string" || !xmlText.trim()) {
    return {
      robotName: "unnamed_robot",
      valid: false,
      links: [],
      joints: [],
      rootLinks: [],
      totalMassKg: 0,
      issues: [
        {
          severity: "error",
          code: "URDF_EMPTY_XML",
          message: "URDF XML input is empty.",
        },
      ],
    };
  }

  const { roots, errors } = parseXmlMinimal(xmlText);
  for (const err of errors) {
    issues.push({
      severity: "error",
      code: "URDF_XML_SYNTAX",
      message: err,
    });
  }

  const robotEl = roots.find((r) => r.tag === "robot");
  if (!robotEl) {
    return {
      robotName: "unnamed_robot",
      valid: false,
      links: [],
      joints: [],
      rootLinks: [],
      totalMassKg: 0,
      issues: [
        ...issues,
        {
          severity: "error",
          code: "URDF_MISSING_ROBOT_TAG",
          message: "Missing top-level <robot> element in URDF XML.",
        },
      ],
    };
  }

  const robotName = (robotEl.attrs.name || "").trim() || "unnamed_robot";
  if (!robotEl.attrs.name || !robotEl.attrs.name.trim()) {
    issues.push({
      severity: "warning",
      code: "URDF_MISSING_ROBOT_NAME",
      message: "<robot> element is missing a 'name' attribute.",
    });
  }

  const links: UrdfLink[] = [];
  const linkNames = new Set<string>();
  let totalMassKg = 0;

  for (const linkEl of findChildren(robotEl, "link")) {
    const name = (linkEl.attrs.name || "").trim();
    if (!name) {
      issues.push({
        severity: "error",
        code: "URDF_UNNAMED_LINK",
        message: "<link> element is missing a 'name' attribute.",
      });
      continue;
    }

    if (linkNames.has(name)) {
      issues.push({
        severity: "error",
        code: "URDF_DUPLICATE_LINK",
        message: `Duplicate <link name="${name}"> declaration.`,
      });
    }
    linkNames.add(name);

    const inertialEl = findChild(linkEl, "inertial");
    const hasInertial = Boolean(inertialEl);
    const hasVisual = Boolean(findChild(linkEl, "visual"));
    const hasCollision = Boolean(findChild(linkEl, "collision"));

    let inertial: UrdfInertial | undefined;
    if (inertialEl) {
      const massEl = findChild(inertialEl, "mass");
      const inertiaEl = findChild(inertialEl, "inertia");
      const mass = parseFiniteNum(massEl?.attrs.value);
      const ixx = parseFiniteNum(inertiaEl?.attrs.ixx) ?? 0;
      const iyy = parseFiniteNum(inertiaEl?.attrs.iyy) ?? 0;
      const izz = parseFiniteNum(inertiaEl?.attrs.izz) ?? 0;

      if (mass === undefined || !Number.isFinite(mass) || mass <= 0) {
        issues.push({
          severity: "error",
          code: "URDF_INVALID_MASS",
          message: `Link '${name}' must specify a strictly positive finite <mass value="..."/> (got ${massEl?.attrs.value ?? "missing"}).`,
        });
      } else {
        totalMassKg += mass;
      }

      if (inertiaEl) {
        if (
          !Number.isFinite(ixx) ||
          !Number.isFinite(iyy) ||
          !Number.isFinite(izz) ||
          ixx <= 0 ||
          iyy <= 0 ||
          izz <= 0
        ) {
          issues.push({
            severity: "warning",
            code: "URDF_INVALID_INERTIA",
            message: `Link '${name}' has non-positive diagonal inertia tensor values (ixx=${ixx}, iyy=${iyy}, izz=${izz}).`,
          });
        }
      } else {
        issues.push({
          severity: "warning",
          code: "URDF_MISSING_INERTIA_TENSOR",
          message: `Link '${name}' has <inertial> without an <inertia> tensor element.`,
        });
      }

      inertial = {
        mass: Number.isFinite(mass ?? NaN) ? (mass as number) : 0,
        ixx: Number.isFinite(ixx) ? ixx : 0,
        iyy: Number.isFinite(iyy) ? iyy : 0,
        izz: Number.isFinite(izz) ? izz : 0,
      };
    } else {
      issues.push({
        severity: "warning",
        code: "URDF_MISSING_INERTIAL",
        message: `Link '${name}' has no <inertial> block (required for dynamic simulation).`,
      });
    }

    if (!hasCollision) {
      issues.push({
        severity: "warning",
        code: "URDF_MISSING_COLLISION",
        message: `Link '${name}' has no <collision> geometry.`,
      });
    }

    links.push({
      name,
      hasInertial,
      hasVisual,
      hasCollision,
      inertial,
    });
  }

  if (links.length === 0) {
    issues.push({
      severity: "error",
      code: "URDF_NO_LINKS",
      message: "URDF <robot> defines zero <link> elements.",
    });
  }

  const joints: UrdfJoint[] = [];
  const jointNames = new Set<string>();

  for (const jointEl of findChildren(robotEl, "joint")) {
    const name = (jointEl.attrs.name || "").trim();
    const type = (jointEl.attrs.type || "").trim();

    if (!name) {
      issues.push({
        severity: "error",
        code: "URDF_UNNAMED_JOINT",
        message: "<joint> element is missing a 'name' attribute.",
      });
    } else {
      if (jointNames.has(name)) {
        issues.push({
          severity: "error",
          code: "URDF_DUPLICATE_JOINT",
          message: `Duplicate <joint name="${name}"> declaration.`,
        });
      }
      jointNames.add(name);
    }

    if (!VALID_JOINT_TYPES.has(type)) {
      issues.push({
        severity: "error",
        code: "URDF_INVALID_JOINT_TYPE",
        message: `Joint '${name || "(unnamed)"}' has invalid type '${type || "(missing)"}'.`,
      });
    }

    const parentEl = findChild(jointEl, "parent");
    const childEl = findChild(jointEl, "child");
    const parent = (parentEl?.attrs.link || "").trim();
    const child = (childEl?.attrs.link || "").trim();

    if (!parent || !linkNames.has(parent)) {
      issues.push({
        severity: "error",
        code: "URDF_MISSING_PARENT_LINK",
        message: `Joint '${name || "(unnamed)"}' references unknown parent link '${parent || "(missing)"}'.`,
      });
    }

    if (!child || !linkNames.has(child)) {
      issues.push({
        severity: "error",
        code: "URDF_MISSING_CHILD_LINK",
        message: `Joint '${name || "(unnamed)"}' references unknown child link '${child || "(missing)"}'.`,
      });
    }

    if (parent && child && parent === child) {
      issues.push({
        severity: "error",
        code: "URDF_SELF_LOOP_JOINT",
        message: `Joint '${name}' connects link '${parent}' to itself.`,
      });
    }

    const axisEl = findChild(jointEl, "axis");
    if (axisEl && (type === "revolute" || type === "continuous" || type === "prismatic")) {
      const xyz = (axisEl.attrs.xyz || "").trim().split(/\s+/).map(Number);
      if (xyz.length === 3 && xyz.every((v) => Number.isFinite(v))) {
        const mag = Math.hypot(xyz[0], xyz[1], xyz[2]);
        if (mag === 0) {
          issues.push({
            severity: "error",
            code: "URDF_ZERO_AXIS",
            message: `Joint '${name}' defines a zero-magnitude <axis xyz="0 0 0"/>.`,
          });
        }
      }
    }

    const limitEl = findChild(jointEl, "limit");
    const lowerLimit = parseFiniteNum(limitEl?.attrs.lower);
    const upperLimit = parseFiniteNum(limitEl?.attrs.upper);
    const effortLimit = parseFiniteNum(limitEl?.attrs.effort);
    const velocityLimit = parseFiniteNum(limitEl?.attrs.velocity);

    if (type === "revolute" || type === "prismatic") {
      if (!limitEl) {
        issues.push({
          severity: "error",
          code: "URDF_MISSING_JOINT_LIMITS",
          message: `Joint '${name}' of type '${type}' requires a <limit> element.`,
        });
      } else {
        if (
          lowerLimit === undefined ||
          upperLimit === undefined ||
          !Number.isFinite(lowerLimit) ||
          !Number.isFinite(upperLimit)
        ) {
          issues.push({
            severity: "error",
            code: "URDF_INVALID_JOINT_LIMITS",
            message: `Joint '${name}' (${type}) requires finite lower and upper limits.`,
          });
        } else if (lowerLimit > upperLimit) {
          issues.push({
            severity: "error",
            code: "URDF_INVALID_JOINT_LIMITS",
            message: `Joint '${name}' has lower limit (${lowerLimit}) > upper limit (${upperLimit}).`,
          });
        }
      }
    }

    if (limitEl) {
      if (effortLimit !== undefined && (!Number.isFinite(effortLimit) || effortLimit < 0)) {
        issues.push({
          severity: "error",
          code: "URDF_INVALID_JOINT_LIMITS",
          message: `Joint '${name}' has invalid negative/non-finite effort limit.`,
        });
      }
      if (velocityLimit !== undefined && (!Number.isFinite(velocityLimit) || velocityLimit < 0)) {
        issues.push({
          severity: "error",
          code: "URDF_INVALID_JOINT_LIMITS",
          message: `Joint '${name}' has invalid negative/non-finite velocity limit.`,
        });
      }
    }

    joints.push({
      name: name || "(unnamed)",
      type,
      parent,
      child,
      lowerLimit: Number.isFinite(lowerLimit ?? NaN) ? lowerLimit : undefined,
      upperLimit: Number.isFinite(upperLimit ?? NaN) ? upperLimit : undefined,
      effortLimit: Number.isFinite(effortLimit ?? NaN) ? effortLimit : undefined,
      velocityLimit: Number.isFinite(velocityLimit ?? NaN) ? velocityLimit : undefined,
    });
  }

  // Kinematic tree connectivity & cycle detection
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const name of linkNames) {
    inDegree.set(name, 0);
    adjacency.set(name, []);
  }

  for (const j of joints) {
    if (linkNames.has(j.parent) && linkNames.has(j.child) && j.parent !== j.child) {
      inDegree.set(j.child, (inDegree.get(j.child) ?? 0) + 1);
      adjacency.get(j.parent)!.push(j.child);
    }
  }

  for (const [linkName, deg] of inDegree.entries()) {
    if (deg > 1) {
      issues.push({
        severity: "error",
        code: "URDF_MULTIPLE_PARENTS",
        message: `Link '${linkName}' has ${deg} parent joints (kinematic tree requires at most 1 parent per link).`,
      });
    }
  }

  const rootLinks = Array.from(inDegree.entries())
    .filter(([, deg]) => deg === 0)
    .map(([name]) => name);

  if (links.length > 0) {
    if (rootLinks.length === 0) {
      issues.push({
        severity: "error",
        code: "URDF_CYCLE_DETECTED",
        message: "Kinematic cycle detected: no root link with zero parent joints exists.",
      });
    } else {
      if (rootLinks.length > 1) {
        issues.push({
          severity: "error",
          code: "URDF_MULTIPLE_ROOTS",
          message: `Disconnected kinematic tree: expected 1 root link, found ${rootLinks.length} (${rootLinks.join(", ")}).`,
        });
      }

      // Cycle + reachability check from rootLinks
      const state = new Map<string, "visiting" | "visited">();
      let cycleReported = false;

      const dfs = (node: string) => {
        state.set(node, "visiting");
        for (const next of adjacency.get(node) || []) {
          const st = state.get(next);
          if (st === "visiting") {
            if (!cycleReported) {
              cycleReported = true;
              issues.push({
                severity: "error",
                code: "URDF_CYCLE_DETECTED",
                message: `Kinematic cycle detected involving link '${next}'.`,
              });
            }
          } else if (!st) {
            dfs(next);
          }
        }
        state.set(node, "visited");
      };

      dfs(rootLinks[0]);

      if (rootLinks.length === 1 && state.size < linkNames.size) {
        const unreachable = Array.from(linkNames).filter((l) => !state.has(l));
        issues.push({
          severity: "error",
          code: "URDF_DISCONNECTED_TREE",
          message: `Disconnected kinematic sub-graph(s) unreachable from root '${rootLinks[0]}': ${unreachable.join(", ")}.`,
        });
      }
    }
  }

  const valid = issues.every((i) => i.severity !== "error");

  return {
    robotName,
    valid,
    links,
    joints,
    rootLinks,
    totalMassKg: Number(totalMassKg.toFixed(6)),
    issues,
  };
}
