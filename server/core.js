import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CANONICAL_PROVIDER_URLS = Object.freeze({
  anthropic: "https://api.anthropic.com/v1/messages",
  openai: "https://api.openai.com/v1/chat/completions",
  gemini: "https://generativelanguage.googleapis.com/v1beta/models",
  deepseek: "https://api.deepseek.com/chat/completions",
});

export function detectHostCompilers() {
  const candidates = [
    "gcc",
    "g++",
    "clang",
    "clang++",
    "rustc",
    "cargo",
    "iverilog",
    "verilator",
    "yosys",
  ];
  const found = {};
  const pathDirs = (process.env.PATH || "").split(path.delimiter);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];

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

export function isAuthorizedRequest(req) {
  const expected = process.env.SPACEBORN_ACCESS_TOKEN?.trim();
  if (!expected) return true;

  const authHeader = String(req.headers?.authorization || "");
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const custom = String(req.headers?.["x-space-token"] || "").trim();
  const provided = bearer || custom;
  if (!provided || provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

export function validateCustomEndpointUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid custom endpoint URL.");
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost";

  if (parsed.protocol === "http:" && !isLoopback) {
    throw new Error("Custom non-loopback endpoints must use HTTPS.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Unsupported endpoint protocol.");
  }

  // Block cloud metadata & private LAN SSRF targets
  if (
    host === "169.254.169.254" ||
    host.startsWith("169.254.") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === "0.0.0.0" ||
    host === "::1"
  ) {
    throw new Error("Custom endpoint host is blocked by SSRF policy.");
  }

  return parsed.toString();
}

export function getJsonBody(req) {
  if (req.body && typeof req.body === "object") {
    return Promise.resolve(req.body);
  }
  if (typeof req.body === "string") {
    try {
      return Promise.resolve(req.body ? JSON.parse(req.body) : {});
    } catch (err) {
      return Promise.reject(err);
    }
  }
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 2_000_000) {
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

export function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Space-Token",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  });
  res.end(JSON.stringify(data));
}

export function runHostCompile(language, code, filename) {
  return new Promise((resolve) => {
    const compilers = detectHostCompilers();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "space-"));
    const defaultExt = language === "rust" ? "rs" : language === "rtl" ? "sv" : language;
    const safeName = path.basename(filename || `unit.${defaultExt}`).replace(/[^A-Za-z0-9._-]/g, "_");
    const filePath = path.join(tmpDir, safeName);
    fs.writeFileSync(filePath, String(code || ""), "utf8");

    let cmd = null;
    let args = [];

    if (language === "c" && (compilers.clang || compilers.gcc)) {
      cmd = compilers.clang ? "clang" : "gcc";
      args = ["-fsyntax-only", "-Wall", "-Wextra", "-std=c11", filePath];
    } else if (language === "cpp" && (compilers["clang++"] || compilers["g++"])) {
      cmd = compilers["clang++"] ? "clang++" : "g++";
      args = ["-fsyntax-only", "-Wall", "-Wextra", "-std=c++20", filePath];
    } else if (language === "rust" && compilers.rustc) {
      cmd = "rustc";
      args = ["--edition=2021", "--emit=metadata", "--out-dir", tmpDir, filePath];
    } else if (language === "rtl" && (compilers.verilator || compilers.iverilog)) {
      if (compilers.verilator) {
        cmd = "verilator";
        args = ["--lint-only", "-Wall", filePath];
      } else {
        cmd = "iverilog";
        args = ["-g2012", "-tnull", filePath];
      }
    }

    if (!cmd) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      return resolve({
        available: false,
        runtime: process.env.VERCEL ? "vercel-serverless" : "node-local",
        compilers,
        message:
          language === "rtl"
            ? "No native EDA tool (verilator/iverilog) on this host; static RTL review only (not synthesized or signed off)."
            : "No native C/C++/Rust compiler binary on this host; client-side static rules active.",
      });
    }

    execFile(cmd, args, { timeout: 10000 }, (error, stdout, stderr) => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      resolve({
        available: true,
        runtime: process.env.VERCEL ? "vercel-serverless" : "node-local",
        compilers,
        command: `${cmd} ${args.slice(0, -1).join(" ")} ${safeName}`,
        exitCode: error ? error.code ?? 1 : 0,
        stdout,
        stderr,
      });
    });
  });
}

/**
 * Resolves provider endpoint + credential with strict SSRF & secret isolation:
 * Server env secrets are NEVER combined with a client-supplied baseUrl.
 */
export function resolveSecureProviderTarget(llmSettings = {}) {
  const provider = llmSettings.provider || "anthropic";
  const clientKey = llmSettings.apiKey?.trim() || "";
  const clientBaseUrl = llmSettings.baseUrl?.trim() || "";

  // Case 1: Client supplied its own key
  if (clientKey) {
    if (provider === "openai-compatible") {
      if (!clientBaseUrl) {
        throw new Error("Custom OpenAI-compatible mode requires an explicit endpoint URL.");
      }
      return {
        provider,
        apiKey: clientKey,
        endpoint: validateCustomEndpointUrl(clientBaseUrl),
        credentialSource: "client-session",
      };
    }

    // Even with client key, pin canonical providers unless no canonical URL exists
    return {
      provider,
      apiKey: clientKey,
      endpoint: CANONICAL_PROVIDER_URLS[provider] || CANONICAL_PROVIDER_URLS.openai,
      credentialSource: "client-session",
    };
  }

  // Case 2: Server-side environment secret — STRICTLY ignore any client baseUrl
  if (clientBaseUrl) {
    throw new Error(
      "Security policy: client-supplied endpoint URLs cannot be used with server-side credentials."
    );
  }

  if (provider === "anthropic" && process.env.ANTHROPIC_API_KEY) {
    return {
      provider: "anthropic",
      apiKey: process.env.ANTHROPIC_API_KEY,
      endpoint: CANONICAL_PROVIDER_URLS.anthropic,
      credentialSource: "server-env",
    };
  }
  if (provider === "openai" && process.env.OPENAI_API_KEY) {
    return {
      provider: "openai",
      apiKey: process.env.OPENAI_API_KEY,
      endpoint: CANONICAL_PROVIDER_URLS.openai,
      credentialSource: "server-env",
    };
  }
  if (provider === "gemini" && process.env.GEMINI_API_KEY) {
    return {
      provider: "gemini",
      apiKey: process.env.GEMINI_API_KEY,
      endpoint: CANONICAL_PROVIDER_URLS.gemini,
      credentialSource: "server-env",
    };
  }
  if (provider === "deepseek" && process.env.DEEPSEEK_API_KEY) {
    return {
      provider: "deepseek",
      apiKey: process.env.DEEPSEEK_API_KEY,
      endpoint: CANONICAL_PROVIDER_URLS.deepseek,
      credentialSource: "server-env",
    };
  }
  if (
    provider === "openai-compatible" &&
    process.env.SPACEBORN_VLLM_URL &&
    process.env.SPACEBORN_VLLM_KEY
  ) {
    return {
      provider: "openai-compatible",
      apiKey: process.env.SPACEBORN_VLLM_KEY,
      endpoint: validateCustomEndpointUrl(process.env.SPACEBORN_VLLM_URL),
      credentialSource: "server-env",
    };
  }

  throw new Error(
    `Missing API key for provider "${provider}". Provide a session key in Settings or configure server environment variables.`
  );
}

async function invokeSingleProvider({
  provider,
  apiKey,
  endpoint,
  model,
  temperature,
  systemPrompt,
  userPrompt,
}) {
  const started = Date.now();

  if (provider === "anthropic") {
    const res = await fetch(CANONICAL_PROVIDER_URLS.anthropic, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: model || "claude-sonnet-4-5",
        max_tokens: 1800,
        temperature,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || JSON.stringify(data));
    const text = data?.content?.[0]?.text || "";
    const usageTokens =
      (data?.usage?.input_tokens || 0) + (data?.usage?.output_tokens || 0) || undefined;
    return { text, usageTokens, latencyMs: Date.now() - started };
  }

  if (provider === "gemini") {
    const requestedModel = model || "gemini-3.8-flash";
    const candidates =
      requestedModel === "gemini-3.8-flash"
        ? ["gemini-3.8-flash", "gemini-2.5-flash"]
        : [requestedModel];

    let lastErr = null;
    for (const geminiModel of candidates) {
      const url = `${CANONICAL_PROVIDER_URLS.gemini}/${encodeURIComponent(geminiModel)}:generateContent`;
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: "user", parts: [{ text: userPrompt }] }],
            generationConfig: { temperature },
          }),
          signal: AbortSignal.timeout(geminiModel === "gemini-3.8-flash" ? 10000 : 20000),
        });
        const data = await res.json();
        if (!res.ok) {
          const msg = data?.error?.message || JSON.stringify(data);
          lastErr = new Error(msg);
          if (res.status === 503 || res.status === 429 || /high demand|unavailable|overloaded/i.test(msg)) {
            continue;
          }
          throw lastErr;
        }
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
        const usageTokens = data?.usageMetadata?.totalTokenCount || undefined;
        return { text, usageTokens, latencyMs: Date.now() - started };
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        const msg = lastErr.message || "";
        if (
          candidates.length > 1 &&
          geminiModel === "gemini-3.8-flash" &&
          (lastErr.name === "TimeoutError" || /abort|timeout|high demand|503|429/i.test(msg))
        ) {
          continue;
        }
        throw lastErr;
      }
    }
    throw lastErr || new Error("Gemini request failed.");
  }

  // OpenAI / DeepSeek / OpenAI-Compatible
  const targetEndpoint =
    provider === "deepseek"
      ? CANONICAL_PROVIDER_URLS.deepseek
      : provider === "openai"
      ? CANONICAL_PROVIDER_URLS.openai
      : validateCustomEndpointUrl(endpoint);

  const res = await fetch(targetEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || (provider === "deepseek" ? "deepseek-chat" : "gpt-4.1"),
      temperature,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || JSON.stringify(data));
  const text = data?.choices?.[0]?.message?.content || "";
  const usageTokens = data?.usage?.total_tokens || undefined;
  return { text, usageTokens, latencyMs: Date.now() - started };
}

export async function forwardToLiveLlm({
  prompt,
  code,
  filename,
  language,
  route,
  llmSettings = {},
}) {
  const { provider, apiKey, endpoint } = resolveSecureProviderTarget(llmSettings);

  const guardrails = route?.systemGuardrails || [];
  const systemPrompt = [
    `You are ANSA inside SPACE for ${String(language).toUpperCase()} engineering.`,
    `Routed profile: ${route?.taskProfile || "default"}. Guardrails:`,
    ...guardrails.map((g) => `- ${g}`),
    `Be concise. If proposing code changes, include one fenced code block.`,
  ].join("\n");

  const userPrompt = `File: ${filename} (${String(language).toUpperCase()})\n\n\`\`\`${language}\n${code}\n\`\`\`\n\nRequest: ${prompt}`;
  const model = llmSettings.overrideModel?.trim() || "";
  const temperature = typeof route?.temperature === "number" ? route.temperature : 0.1;

  const { text, usageTokens, latencyMs } = await invokeSingleProvider({
    provider,
    apiKey,
    endpoint,
    model,
    temperature,
    systemPrompt,
    userPrompt,
  });

  return {
    ...extractCodeProposal(text, language, filename),
    usageTokens,
    latencyMs,
    provider,
  };
}

/**
 * Real parallel multi-provider comparison across configured providers.
 */
export async function compareAcrossProviders({
  prompt,
  code,
  filename,
  language,
  sessionKeys = {},
}) {
  const candidates = [
    { id: "anthropic", aiName: "Claude", defaultModel: "claude-sonnet-4-5" },
    { id: "openai", aiName: "GPT", defaultModel: "gpt-4.1" },
    { id: "gemini", aiName: "Gemini", defaultModel: "gemini-3.8-flash" },
    { id: "deepseek", aiName: "DeepSeek", defaultModel: "deepseek-chat" },
  ];

  const systemPrompt = `You are a concise ${String(language).toUpperCase()} systems reviewer inside SPACE. Give the highest-signal answer in under 90 words.`;
  const userPrompt = `File: ${filename}\n\`\`\`${language}\n${code}\n\`\`\`\nQuestion: ${prompt}`;

  const results = await Promise.all(
    candidates.map(async (c) => {
      try {
        const target = resolveSecureProviderTarget({
          provider: c.id,
          apiKey: sessionKeys[c.id] || "",
        });
        const out = await invokeSingleProvider({
          provider: target.provider,
          apiKey: target.apiKey,
          endpoint: target.endpoint,
          model: c.defaultModel,
          temperature: 0.15,
          systemPrompt,
          userPrompt,
        });
        return {
          aiName: c.aiName,
          modelId: c.defaultModel,
          status: "live",
          summary: out.text.slice(0, 360),
          tokenEstimate: out.usageTokens || null,
          latencyMs: out.latencyMs,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const unconfigured = msg.startsWith("Missing API key");
        return {
          aiName: c.aiName,
          modelId: c.defaultModel,
          status: unconfigured ? "unconfigured" : "error",
          summary: unconfigured
            ? "Provider key not configured on server or session."
            : msg,
          tokenEstimate: null,
          latencyMs: null,
        };
      }
    })
  );

  return {
    mode: results.some((r) => r.status === "live") ? "live" : "unconfigured",
    results,
  };
}

export function extractCodeProposal(text, defaultLang, filename) {
  const match =
    text.match(/```(rust|rs|cpp|c\+\+|sv|verilog|ts|tsx|c)?\r?\n([\s\S]*?)```/i) ||
    text.match(/```(rust|rs|cpp|c\+\+|sv|verilog|ts|tsx|c)?\r?\n([\s\S]+)$/i);
  if (!match) {
    return { explanation: text };
  }
  const rawLang = (match[1] || defaultLang).toLowerCase();
  const proposedLanguage =
    rawLang === "rs" || rawLang === "rust"
      ? "rust"
      : rawLang === "cpp" || rawLang === "c++"
      ? "cpp"
      : rawLang === "sv" || rawLang === "verilog"
      ? "rtl"
      : rawLang === "ts" || rawLang === "tsx"
      ? "fullstack"
      : "c";
  const proposedCode = match[2].trimEnd() + "\n";
  const explanation = text.replace(match[0], "").trim() || "Generated patch:";
  return {
    explanation,
    proposedCode,
    proposedLanguage,
    proposedFilename:
      proposedLanguage === "rust" && /\.(c|h)$/i.test(filename)
        ? filename.replace(/\.(c|h)$/i, ".rs")
        : filename,
    repairIterations: 1,
  };
}
