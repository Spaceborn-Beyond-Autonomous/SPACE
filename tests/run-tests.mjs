import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const rootDir = path.resolve(import.meta.dirname, "..");
const tmpDir = path.join(rootDir, ".tmp-test");

fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

await build({
  entryPoints: [
    path.join(rootDir, "src/core/analyzer.ts"),
    path.join(rootDir, "src/core/router.ts"),
    path.join(rootDir, "src/core/rtlPipeline.ts"),
    path.join(rootDir, "src/core/tokenCompactor.ts"),
    path.join(rootDir, "src/core/multiAi.ts"),
    path.join(rootDir, "src/core/vibeBridge.ts"),
    path.join(rootDir, "src/core/vcdParser.ts"),
    path.join(rootDir, "src/core/kicadParser.ts"),
    path.join(rootDir, "src/core/urdfParser.ts"),
  ],
  outdir: tmpDir,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
});

const result = spawnSync(
  process.execPath,
  [
    "--test",
    path.join(rootDir, "tests/spaceborn.test.js"),
    path.join(rootDir, "tests/fullstack.test.js"),
  ],
  { stdio: "inherit" }
);

fs.rmSync(tmpDir, { recursive: true, force: true });
process.exit(result.status ?? 1);
