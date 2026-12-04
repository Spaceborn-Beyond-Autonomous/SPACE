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

const VALID_JOINT_TYPES = new Set([
  "revolute",
  "continuous",
  "prismatic",
  "fixed",
  "floating",
  "planar",
]);

function detectRoboticsTools() {
  const candidates = ["ros2", "gz", "ign", "simulate", "check_urdf"];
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

function execTool(cmd, args, cwd, timeoutMs = 15_000) {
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

function parseXmlAttributes(attrStr) {
  const attrs = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(String(attrStr || ""))) !== null) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];
  }
  return attrs;
}

function extractXmlElements(xml, tagName) {
  const results = [];
  const openRe = new RegExp(`<${tagName}(\\s[^>]*?)?(/>|>)`, "gi");
  let m;
  while ((m = openRe.exec(xml)) !== null) {
    const attrs = parseXmlAttributes(m[1] || "");
    if (m[2] === "/>") {
      results.push({ attrs, inner: "" });
      continue;
    }
    const closeTag = `</${tagName}>`;
    const closeIdx = xml.toLowerCase().indexOf(closeTag.toLowerCase(), openRe.lastIndex);
    if (closeIdx === -1) {
      results.push({ attrs, inner: xml.slice(openRe.lastIndex) });
      break;
    }
    results.push({ attrs, inner: xml.slice(openRe.lastIndex, closeIdx) });
    openRe.lastIndex = closeIdx + closeTag.length;
  }
  return results;
}

export function validateUrdfXml(urdfText) {
  let xml = String(urdfText || "");
  let prevXml;
  do {
    prevXml = xml;
    xml = xml.replace(/<!--[\s\S]*?-->/g, "");
  } while (xml !== prevXml);
  const issues = [];

  const robotMatch = xml.match(/<robot(\s[^>]*)?>/i);
  if (!robotMatch) {
    issues.push({
      severity: "error",
      code: "URDF-NO-ROBOT",
      message: "Missing <robot> root element in URDF XML.",
    });
    return {
      robotName: "unknown_robot",
      valid: false,
      links: [],
      joints: [],
      rootLinks: [],
      totalMassKg: 0,
      issues,
    };
  }

  const robotAttrs = parseXmlAttributes(robotMatch[1] || "");
  const robotName = robotAttrs.name || "unnamed_robot";
  if (!robotAttrs.name) {
    issues.push({
      severity: "warning",
      code: "URDF-ROBOT-NAME",
      message: "<robot> element is missing a 'name' attribute.",
    });
  }

  const rawLinks = extractXmlElements(xml, "link");
  const links = [];
  const linkNames = new Set();
  let totalMassKg = 0;

  for (const el of rawLinks) {
    const name = el.attrs.name || "";
    if (!name) {
      issues.push({
        severity: "error",
        code: "URDF-LINK-NO-NAME",
        message: "Found <link> element without a 'name' attribute.",
      });
      continue;
    }
    if (linkNames.has(name)) {
      issues.push({
        severity: "error",
        code: "URDF-DUPLICATE-LINK",
        message: `Duplicate link name '${name}'.`,
      });
    }
    linkNames.add(name);

    const inertialEls = extractXmlElements(el.inner, "inertial");
    const visualEls = extractXmlElements(el.inner, "visual");
    const collisionEls = extractXmlElements(el.inner, "collision");
    const hasInertial = inertialEls.length > 0;
    const hasVisual = visualEls.length > 0;
    const hasCollision = collisionEls.length > 0;

    let inertial;
    if (hasInertial) {
      const massEls = extractXmlElements(inertialEls[0].inner, "mass");
      const inertiaEls = extractXmlElements(inertialEls[0].inner, "inertia");
      const massVal = massEls[0] ? Number(massEls[0].attrs.value) : NaN;
      const ixx = inertiaEls[0] ? Number(inertiaEls[0].attrs.ixx ?? 0) : 0;
      const iyy = inertiaEls[0] ? Number(inertiaEls[0].attrs.iyy ?? 0) : 0;
      const izz = inertiaEls[0] ? Number(inertiaEls[0].attrs.izz ?? 0) : 0;

      if (!Number.isFinite(massVal) || massVal <= 0) {
        issues.push({
          severity: "error",
          code: "URDF-INVALID-MASS",
          message: `Link '${name}' must have strictly positive inertial mass (got '${massEls[0]?.attrs.value ?? "missing"}').`,
        });
      } else {
        totalMassKg += massVal;
      }

      if (inertiaEls.length === 0) {
        issues.push({
          severity: "warning",
          code: "URDF-INERTIA-CHECK",
          message: `Link '${name}' has <inertial> without an <inertia> tensor element.`,
        });
      } else if (
        !Number.isFinite(ixx) ||
        !Number.isFinite(iyy) ||
        !Number.isFinite(izz) ||
        ixx < 0 ||
        iyy < 0 ||
        izz < 0 ||
        (Number.isFinite(massVal) && massVal > 0 && (ixx <= 0 || iyy <= 0 || izz <= 0))
      ) {
        issues.push({
          severity: "warning",
          code: "URDF-INERTIA-CHECK",
          message: `Link '${name}' should define strictly positive diagonal <inertia> (ixx, iyy, izz) when mass > 0.`,
        });
      }

      inertial = {
        mass: Number.isFinite(massVal) ? massVal : 0,
        ixx: Number.isFinite(ixx) ? ixx : 0,
        iyy: Number.isFinite(iyy) ? iyy : 0,
        izz: Number.isFinite(izz) ? izz : 0,
      };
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
      code: "URDF-NO-LINKS",
      message: "URDF must declare at least one <link>.",
    });
  }

  const rawJoints = extractXmlElements(xml, "joint");
  const joints = [];
  const jointNames = new Set();
  const childrenSet = new Set();
  const adj = new Map();

  for (const el of rawJoints) {
    const name = el.attrs.name || "";
    const type = el.attrs.type || "";
    if (!name) {
      issues.push({
        severity: "error",
        code: "URDF-JOINT-NO-NAME",
        message: "Found <joint> without 'name' attribute.",
      });
      continue;
    }
    if (jointNames.has(name)) {
      issues.push({
        severity: "error",
        code: "URDF-DUPLICATE-JOINT",
        message: `Duplicate joint name '${name}'.`,
      });
    }
    jointNames.add(name);

    if (!VALID_JOINT_TYPES.has(type)) {
      issues.push({
        severity: "error",
        code: "URDF-INVALID-JOINT-TYPE",
        message: `Joint '${name}' has invalid type '${type}'.`,
      });
    }

    const parentEls = extractXmlElements(el.inner, "parent");
    const childEls = extractXmlElements(el.inner, "child");
    const limitEls = extractXmlElements(el.inner, "limit");

    const parent = parentEls[0]?.attrs.link || "";
    const child = childEls[0]?.attrs.link || "";

    if (!parent || !linkNames.has(parent)) {
      issues.push({
        severity: "error",
        code: "URDF-MISSING-PARENT-LINK",
        message: `Joint '${name}' references unknown parent link '${parent}'.`,
      });
    }
    if (!child || !linkNames.has(child)) {
      issues.push({
        severity: "error",
        code: "URDF-MISSING-CHILD-LINK",
        message: `Joint '${name}' references unknown child link '${child}'.`,
      });
    }
    if (parent && child && parent === child) {
      issues.push({
        severity: "error",
        code: "URDF-SELF-JOINT",
        message: `Joint '${name}' cannot connect link '${parent}' to itself.`,
      });
    }
    if (child) {
      if (childrenSet.has(child)) {
        issues.push({
          severity: "error",
          code: "URDF-MULTIPLE-PARENTS",
          message: `Link '${child}' has multiple parent joints (not a kinematic tree).`,
        });
      }
      childrenSet.add(child);
    }

    if (parent && child) {
      if (!adj.has(parent)) adj.set(parent, []);
      adj.get(parent).push(child);
    }

    const axisEls = extractXmlElements(el.inner, "axis");
    if (axisEls.length > 0 && (type === "revolute" || type === "continuous" || type === "prismatic")) {
      const xyz = String(axisEls[0].attrs.xyz || "").trim().split(/\s+/).map(Number);
      if (xyz.length === 3 && xyz.every((v) => Number.isFinite(v))) {
        const mag = Math.hypot(xyz[0], xyz[1], xyz[2]);
        if (mag === 0) {
          issues.push({
            severity: "error",
            code: "URDF-ZERO-AXIS",
            message: `Joint '${name}' defines a zero-magnitude <axis xyz="0 0 0"/>.`,
          });
        }
      }
    }

    const parseOptNum = (raw) => {
      if (raw === undefined || String(raw).trim() === "") return undefined;
      return Number(raw);
    };
    const limitAttrs = limitEls[0]?.attrs || {};
    const lowerLimit = parseOptNum(limitAttrs.lower);
    const upperLimit = parseOptNum(limitAttrs.upper);
    const effortLimit = parseOptNum(limitAttrs.effort);
    const velocityLimit = parseOptNum(limitAttrs.velocity);

    if (type === "revolute" || type === "prismatic") {
      if (limitEls.length === 0) {
        issues.push({
          severity: "error",
          code: "URDF-MISSING-LIMIT",
          message: `${type} joint '${name}' requires a <limit> element.`,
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
            code: "URDF-INVALID-LIMIT-RANGE",
            message: `Joint '${name}' (${type}) requires finite lower and upper limits.`,
          });
        } else if (lowerLimit > upperLimit) {
          issues.push({
            severity: "error",
            code: "URDF-INVALID-LIMIT-RANGE",
            message: `Joint '${name}' has lower limit (${lowerLimit}) > upper limit (${upperLimit}).`,
          });
        }
      }
    }

    if (limitEls.length > 0) {
      if (effortLimit !== undefined && (!Number.isFinite(effortLimit) || effortLimit < 0)) {
        issues.push({
          severity: "error",
          code: "URDF-INVALID-EFFORT",
          message: `Joint '${name}' has invalid negative or non-finite effort limit.`,
        });
      } else if (effortLimit !== undefined && effortLimit === 0) {
        issues.push({
          severity: "warning",
          code: "URDF-ZERO-EFFORT",
          message: `Joint '${name}' effort limit should be > 0.`,
        });
      }
      if (velocityLimit !== undefined && (!Number.isFinite(velocityLimit) || velocityLimit < 0)) {
        issues.push({
          severity: "error",
          code: "URDF-INVALID-VELOCITY",
          message: `Joint '${name}' has invalid negative or non-finite velocity limit.`,
        });
      }
    }

    joints.push({
      name,
      type,
      parent,
      child,
      lowerLimit,
      upperLimit,
      effortLimit,
      velocityLimit,
    });
  }

  // Root link & tree connectivity check
  const rootLinks = links.map((l) => l.name).filter((n) => !childrenSet.has(n));
  if (links.length > 0 && rootLinks.length === 0) {
    issues.push({
      severity: "error",
      code: "URDF-KINEMATIC-CYCLE",
      message: "No root link found; kinematic graph contains a cycle.",
    });
  } else if (rootLinks.length > 1) {
    issues.push({
      severity: "error",
      code: "URDF-DISCONNECTED-TREE",
      message: `Disconnected kinematic tree: multiple root links found (${rootLinks.join(", ")}).`,
    });
  } else if (rootLinks.length === 1) {
    const state = new Map();
    let cycleReported = false;
    const dfs = (node) => {
      state.set(node, "visiting");
      for (const next of adj.get(node) || []) {
        const st = state.get(next);
        if (st === "visiting") {
          if (!cycleReported) {
            cycleReported = true;
            issues.push({
              severity: "error",
              code: "URDF-KINEMATIC-CYCLE",
              message: `Cycle detected reaching link '${next}'.`,
            });
          }
        } else if (!st) {
          dfs(next);
        }
      }
      state.set(node, "visited");
    };
    dfs(rootLinks[0]);
    for (const l of links) {
      if (!state.has(l.name)) {
        issues.push({
          severity: "error",
          code: "URDF-UNREACHABLE-LINK",
          message: `Link '${l.name}' is disconnected from root link '${rootLinks[0]}'.`,
        });
      }
    }
  }

  return {
    robotName,
    valid: !issues.some((i) => i.severity === "error"),
    links,
    joints,
    rootLinks,
    totalMassKg: Number(totalMassKg.toFixed(6)),
    issues,
  };
}

function buildRos2Scaffold(body) {
  const packageName =
    String(body.packageName || body.name || "space_robot_pkg")
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "_")
      .replace(/^_+/, "") || "space_robot_pkg";
  const distro = String(body.distro || "jazzy").replace(/[^a-z0-9_-]/gi, "") || "jazzy";
  const buildType = body.buildType === "ament_python" ? "ament_python" : "ament_cmake";
  const description = String(body.description || "SPACE generated ROS 2 robotics package");
  const maintainer = String(body.maintainer || "SPACE Robotics");
  const email = String(body.email || "robotics@space.local");
  const urdfFile = String(body.urdfFile || "urdf/robot.urdf");

  const packageXml = `<?xml version="1.0"?>
<?xml-model href="http://download.ros.org/schema/package_format3.xsd" schematypens="http://www.w3.org/2001/XMLSchema"?>
<package format="3">
  <name>${packageName}</name>
  <version>0.1.0</version>
  <description>${description}</description>
  <maintainer email="${email}">${maintainer}</maintainer>
  <license>Apache-2.0</license>

  <buildtool_depend>${buildType}</buildtool_depend>
  <exec_depend>robot_state_publisher</exec_depend>
  <exec_depend>joint_state_publisher</exec_depend>
  <exec_depend>ros_gz_sim</exec_depend>

  <export>
    <build_type>${buildType}</build_type>
  </export>
</package>
`;

  const launchPy = `import os
from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch_ros.actions import Node


def generate_launch_description():
    pkg_share = get_package_share_directory('${packageName}')
    urdf_path = os.path.join(pkg_share, '${urdfFile}')
    with open(urdf_path, 'r', encoding='utf-8') as f:
        robot_desc = f.read()

    return LaunchDescription([
        Node(
            package='robot_state_publisher',
            executable='robot_state_publisher',
            name='robot_state_publisher',
            output='screen',
            parameters=[{'robot_description': robot_desc}],
        ),
        Node(
            package='joint_state_publisher',
            executable='joint_state_publisher',
            name='joint_state_publisher',
            output='screen',
        ),
    ])
`;

  const files = [
    { path: `${packageName}/package.xml`, content: packageXml },
    { path: `${packageName}/launch/${packageName}_launch.py`, content: launchPy },
  ];

  if (buildType === "ament_cmake") {
    const cmake = `cmake_minimum_required(VERSION 3.8)
project(${packageName})

if(CMAKE_COMPILER_IS_GNUCXX OR CMAKE_CXX_COMPILER_ID MATCHES "Clang")
  add_compile_options(-Wall -Wextra -Wpedantic)
endif()

find_package(ament_cmake REQUIRED)

install(DIRECTORY launch urdf
  DESTINATION share/\${PROJECT_NAME}
)

ament_package()
`;
    files.push({ path: `${packageName}/CMakeLists.txt`, content: cmake });
  } else {
    const setupPy = `from setuptools import find_packages, setup
import os
from glob import glob

package_name = '${packageName}'

setup(
    name=package_name,
    version='0.1.0',
    packages=find_packages(exclude=['test']),
    data_files=[
        ('share/ament_index/resource_index/packages', ['resource/' + package_name]),
        ('share/' + package_name, ['package.xml']),
        (os.path.join('share', package_name, 'launch'), glob('launch/*_launch.py')),
        (os.path.join('share', package_name, 'urdf'), glob('urdf/*.urdf')),
    ],
    install_requires=['setuptools'],
    zip_safe=True,
    maintainer='${maintainer}',
    maintainer_email='${email}',
    description='${description.replace(/'/g, "")}',
    license='Apache-2.0',
)
`;
    files.push({ path: `${packageName}/setup.py`, content: setupPy });
    files.push({
      path: `${packageName}/setup.cfg`,
      content: `[develop]\nscript_dir=$base/lib/${packageName}\n[install]\ninstall_scripts=$base/lib/${packageName}\n`,
    });
  }

  return {
    packageName,
    distro,
    files,
  };
}

export async function handleRoboticsRoute(req, res, pathname, url, authCtx) {
  const parsedUrl = url instanceof URL ? url : new URL(req.url || pathname || "/", "http://localhost");
  const cleanPath = pathname || parsedUrl.pathname;

  if (!cleanPath.startsWith("/api/robotics")) {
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

  // POST /api/robotics/urdf/validate
  if (cleanPath === "/api/robotics/urdf/validate") {
    const urdfXml = String(body.urdf || body.urdfXml || body.xml || body.content || "");
    if (!urdfXml.trim()) {
      sendJsonCors(res, 400, { error: "URDF XML content is required" }, req);
      return true;
    }
    const report = validateUrdfXml(urdfXml);
    sendJsonCors(res, 200, report, req);
    return true;
  }

  // POST /api/robotics/ros2/scaffold
  if (cleanPath === "/api/robotics/ros2/scaffold") {
    const scaffold = buildRos2Scaffold(body);
    sendJsonCors(res, 200, scaffold, req);
    return true;
  }

  // POST /api/robotics/sim/run
  if (cleanPath === "/api/robotics/sim/run") {
    const simulator = ["ros2", "gz", "mujoco"].includes(body.simulator)
      ? body.simulator
      : "gz";
    const packageName =
      String(body.packageName || body.name || "space_robot_pkg")
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, "_")
        .replace(/^_+/, "") || "space_robot_pkg";
    const urdfXml = String(body.urdf || body.urdfXml || body.xml || body.content || "");
    const urdfReport = urdfXml.trim()
      ? validateUrdfXml(urdfXml)
      : {
          robotName: "unspecified",
          valid: true,
          links: [],
          joints: [],
          rootLinks: [],
          totalMassKg: 0,
          issues: [],
        };

    const launchCommand =
      simulator === "ros2"
        ? `ros2 launch ${packageName} ${packageName}_launch.py`
        : simulator === "mujoco"
        ? "python3 -c \"import mujoco; m=mujoco.MjModel.from_xml_path('robot.urdf'); print(m.nq)\""
        : "gz sim -s -r --iterations 100 robot.sdf";

    const tools = detectRoboticsTools();
    const canCheckUrdf = Boolean(tools.check_urdf && urdfXml.trim());

    if (!canCheckUrdf) {
      sendJsonCors(
        res,
        200,
        {
          executed: false,
          status: "REQUIRES_SIM_TOOL",
          simulator,
          launchCommand,
          urdfReport,
        },
        req
      );
      return true;
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "space-sim-rob-"));
    try {
      fs.writeFileSync(path.join(workDir, "robot.urdf"), urdfXml, "utf8");
      const run = await execTool("check_urdf", ["robot.urdf"], workDir);
      sendJsonCors(
        res,
        200,
        {
          executed: true,
          status: run.ok ? "SUCCEEDED" : "FAILED",
          simulator: "check_urdf",
          launchCommand,
          urdfReport,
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
