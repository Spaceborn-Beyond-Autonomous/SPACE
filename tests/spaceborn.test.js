import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import healthHandler from "../api/health.js";
import compileHandler from "../api/analyze/compile.js";
import llmHandler from "../api/llm/complete.js";
import compareHandler from "../api/llm/compare.js";
import {
  resolveSecureProviderTarget,
  validateCustomEndpointUrl,
} from "../server/core.js";
import { detectHostCompilers, handleRequest } from "../server/index.js";
import { analyzeSystemsCode } from "../.tmp-test/analyzer.js";
import { buildRoutingPreview } from "../.tmp-test/multiAi.js";
import { resolveModelRoute } from "../.tmp-test/router.js";
import { runRtlStaticReview } from "../.tmp-test/rtlPipeline.js";
import { compactPromptContext } from "../.tmp-test/tokenCompactor.js";
import { translateAiVibe } from "../.tmp-test/vibeBridge.js";

function invokeNodeHandler(fn, method, url, jsonBody, headers = {}) {
  return new Promise((resolve) => {
    const payload = jsonBody ? JSON.stringify(jsonBody) : "";
    const req = Readable.from(payload ? [Buffer.from(payload)] : []);
    req.method = method;
    req.url = url;
    req.headers = headers;
    if (jsonBody) req.body = jsonBody;

    let statusCode = 200;
    let rawBody = "";
    const res = {
      writeHead(code) {
        statusCode = code;
      },
      end(chunk) {
        if (chunk) rawBody += chunk;
        resolve({ statusCode, body: rawBody ? JSON.parse(rawBody) : null });
      },
    };
    fn(req, res);
  });
}

test("detectHostCompilers includes C, C++, Rust, and EDA tool capability flags", () => {
  const compilers = detectHostCompilers();
  for (const bin of ["gcc", "g++", "clang", "clang++", "rustc", "cargo", "iverilog", "verilator", "yosys"]) {
    assert.equal(typeof compilers[bin], "boolean");
  }
});

test("Security: SSRF protection and server credential isolation block attacker URLs", () => {
  assert.throws(() => validateCustomEndpointUrl("https://169.254.169.254/latest/meta-data"), /SSRF/);
  assert.throws(() => validateCustomEndpointUrl("http://169.254.169.254/latest/meta-data"), /HTTPS/);
  assert.throws(() => validateCustomEndpointUrl("http://10.0.0.5:8080/v1"), /HTTPS/);
  assert.throws(() => validateCustomEndpointUrl("https://192.168.1.10/v1"), /SSRF/);

  // Server env credentials must never pair with a client-supplied baseUrl
  const prevKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "sk-server-secret";
  try {
    assert.throws(
      () =>
        resolveSecureProviderTarget({
          provider: "anthropic",
          apiKey: "",
          baseUrl: "https://attacker.example/exfil",
        }),
      /Security policy/
    );
  } finally {
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevKey;
  }
});

test("Local server and Vercel handlers serve /api/health, /api/analyze/compile, /api/llm/complete, and /api/llm/compare", async () => {
  const localHealth = await invokeNodeHandler(handleRequest, "GET", "/api/health");
  assert.equal(localHealth.statusCode, 200);
  assert.equal(localHealth.body.service, "space-studio");

  const health = await invokeNodeHandler(healthHandler, "GET", "/api/health");
  assert.equal(health.statusCode, 200);
  assert.equal(health.body.runtime, "vercel-serverless");

  const compile = await invokeNodeHandler(compileHandler, "POST", "/api/analyze/compile", {
    language: "c",
    filename: "main.c",
    code: "int main(void) { return 0; }\n",
  });
  assert.equal(compile.statusCode, 200);

  const llm = await invokeNodeHandler(llmHandler, "POST", "/api/llm/complete", {
    language: "c",
    filename: "main.c",
    code: "int main(void) { return 0; }\n",
    prompt: "audit",
    llmSettings: { provider: "anthropic", apiKey: "" },
  });
  assert.equal(llm.statusCode, 502);

  const cmp = await invokeNodeHandler(compareHandler, "POST", "/api/llm/compare", {
    language: "rust",
    filename: "main.rs",
    code: "fn main() {}\n",
    prompt: "review",
  });
  assert.equal(cmp.statusCode, 200);
  assert.equal(cmp.body.results.length, 4);
});

test("Language-first router supports C, C++, Rust, Full-Stack, and Silicon RTL", () => {
  const standards = {
    misraC: true,
    cppCoreGuidelines: true,
    clippyPedantic: true,
    forbidUnsafeRust: false,
    compilerFeedbackLoop: true,
    tokenCompactor: true,
  };

  assert.match(resolveModelRoute("c", "c-baremetal", "frontier-cloud", standards).primaryModel, /GPT-6/);
  assert.match(resolveModelRoute("rust", "rust-borrow-lifetimes", "frontier-cloud", standards).primaryModel, /Claude/);
  assert.match(resolveModelRoute("rtl", "rtl-to-gdsii", "frontier-cloud", standards).primaryModel, /ChipNeMo/);
  assert.match(resolveModelRoute("fullstack", "fullstack-end-to-end", "frontier-cloud", standards).primaryModel, /Gemini/);
});

test("Honest RTL static review never fabricates EDA simulation or GDSII signoff", () => {
  const cleanRtl = runRtlStaticReview(
    "module alu(input logic clk, input logic rst_n, output logic q); always_ff @(posedge clk) q <= 1'b1; endmodule"
  );
  assert.equal(cleanRtl.verificationScope, "static-pattern-review-only");
  assert.equal(cleanRtl.staticLintClean, true);
  assert.equal(cleanRtl.stages[3].status, "REQUIRES_EDA_TOOL");
  assert.equal(cleanRtl.stages[4].status, "REQUIRES_EDA_TOOL");

  const incompleteRtl = runRtlStaticReview("module broken(input logic a);");
  assert.equal(incompleteRtl.staticLintClean, false);
  assert.equal(incompleteRtl.stages[0].status, "STATIC_FAIL");

  const rtlDiag = analyzeSystemsCode(
    "always_ff @(posedge clk) begin\n sum = 16'h0;\nend",
    "rtl",
    {
      misraC: true,
      cppCoreGuidelines: true,
      clippyPedantic: true,
      forbidUnsafeRust: false,
      compilerFeedbackLoop: true,
      tokenCompactor: true,
    }
  );
  assert.ok(rtlDiag.diagnostics.some((d) => d.ruleId === "RTL-SEQ-BLOCKING"));
});

test("Token compactor preserves string literals, Vibe Bridge transforms context, and Routing Preview labels unconfigured providers", () => {
  const code = '// comment\nconst char* s = "/* keep   spaces */";\n';
  const stats = compactPromptContext(code, "Fix", "c");
  assert.equal(stats.isApproximate, true);
  assert.ok(stats.compactedPayload.includes('"/* keep   spaces */"'));

  const bridge = translateAiVibe({
    sourceAi: "ChatGPT",
    targetAi: "Claude",
    inputContext: "fn step(x: &[u8]) -> Result<usize, &str> { Ok(x.len()) }",
    goal: "Keep exact Result signature",
  });
  assert.equal(bridge.detectedStack, "Rust");
  assert.match(bridge.handoffPrompt, /<vibe_handoff/);

  const preview = buildRoutingPreview({
    track: "rust",
    persona: "student",
    tokenStats: stats,
  });
  assert.equal(preview.length, 4);
  assert.equal(preview[0].status, "preview");
});
