<div align="center">

<img src="docs/images/ansa-brand-sheet.webp" alt="ANSA, the Spaceborn mascot" width="560">

# SPACE

### The Unified Engineering Workspace

**One workspace. Multiple intelligences. Real engineering.**

[Overview](#overview) · [Screenshots](#screenshots) · [Features](#features) · [ANSA](#meet-ansa) · [Architecture](#architecture) · [Quick start](#quick-start) · [API](#api-reference) · [Security](#security-and-engineering-integrity) · [Roadmap](#roadmap)

![SPACE](https://img.shields.io/badge/SPACE-Engineering%20Workspace-09090B?style=for-the-badge)
![ANSA](https://img.shields.io/badge/Powered%20by-ANSA-white?style=for-the-badge&labelColor=09090B)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-6-646CFF?style=flat-square&logo=vite&logoColor=white)
![Node](https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Status](https://img.shields.io/badge/status-early%20development-orange?style=flat-square)

</div>

---

## Overview

**SPACE is Spaceborn's AI-native engineering workspace.** It is being built to connect AI systems, software development, systems engineering and hardware workflows in one environment.

Engineering work is spread across code editors, AI assistants, compilers, simulators, research platforms and specialist tools. SPACE reduces that fragmentation through a unified workspace and **ANSA**, its native engineering assistant.

> **Goal:** move from AI that helps people write code to an engineering environment that helps people complete engineering projects.

| Domain | Scope |
|---|---|
| Software | C, C++, Rust and full-stack development |
| AI | Model routing, multi-model comparison and agent workflows |
| Systems | Static analysis, compiler feedback and engineering guardrails |
| Silicon | RTL development, review and connected EDA workflows |
| Interoperability | Portable project context across AI environments |
| Extensions | Connections to external tools, providers and workflows |

---

## Screenshots

A quick tour of the current workbench. Click a section to expand it.

<details open>
<summary><strong>1. Workbench: editor, language tracks and ANSA panel</strong></summary>

<br>

<div align="center">
  <img src="docs/images/01-workbench.png" alt="SPACE workbench showing a C file, language tabs, static findings and the ANSA chat panel" width="860">
  <br>
  <sub>Language tracks (C, C++, Rust, Full-Stack, Chip/RTL), the code editor with highlighted findings, a static score bar, and the ANSA assistant panel with quick actions.</sub>
</div>

</details>

<details>
<summary><strong>2. Routing &amp; Mode: student/employee personas, focus and deployment</strong></summary>

<br>

<div align="center">
  <img src="docs/images/02-routing-mode.png" alt="C Routing and Mode dialog with user mode, focus and deployment options" width="860">
  <br>
  <sub>Choose a persona, a task focus (firmware, UB and buffer-safety audit, C to Rust migration) and a deployment policy (Cloud, Air-Gapped, long context).</sub>
</div>

</details>

<details>
<summary><strong>3. Extensions &amp; ANSA identity</strong></summary>

<br>

<div align="center">
  <img src="docs/images/03-extensions-identity.png" alt="SPACE Extensions and ANSA Identity dialog with expressions and extension toggles" width="860">
  <br>
  <sub>ANSA's six expressions, the Orbit emblem, extension toggles and the research-paper architecture references.</sub>
</div>

</details>

<details>
<summary><strong>4. Cross-AI Vibe Bridge</strong></summary>

<br>

<div align="center">
  <img src="docs/images/04-vibe-bridge.png" alt="Cross-AI Vibe Bridge dialog converting a ChatGPT context into a Claude handoff" width="860">
  <br>
  <sub>Paste context from one AI tool and generate a structured handoff for another, with an estimated token count.</sub>
</div>

</details>

> Screenshots show the local build at `http://localhost:5173`. Some labels, for example model names in the routing dialog, are routing presets and not a guarantee that a model is available. See [Multi-AI intelligence](#multi-ai-intelligence).

---

## Meet ANSA

<div align="center">
  <img src="docs/images/ansa-brand-sheet.webp" alt="ANSA official mascot and expressions" width="640">
  <br>
  <strong>ANSA: Autonomous Native Systems Assistant</strong>
</div>

<br>

ANSA is the native intelligence layer inside SPACE. It understands engineering intent, prepares project context, routes tasks to suitable models, assists with implementation, coordinates connected tools and helps evaluate results.

- **Identity:** monochrome robotic character, rounded white helmet and body, black expressive face display, antenna and the Orbit emblem.
- **Expressions:** Neutral, Curious, Happy, Focused, Playful, Determined.
- **The Orbit** represents intelligence, autonomy and continuous exploration.

---

## Features

### Engineering workbench

| Track | Engineering focus |
|---|---|
| **C** | Systems programming, bare-metal and firmware |
| **C++** | Modern C++, RAII, performance and refactoring |
| **Rust** | Ownership, lifetimes, async and safety |
| **Full-Stack** | React, TypeScript, Node.js and Vercel |
| **Chip / RTL** | Verilog/SystemVerilog review and EDA workflows |

### Specialist task profiles

<details>
<summary><strong>C: Systems engineering</strong></summary>

- Bare-metal and flight firmware
- Undefined behaviour and buffer-safety review
- C-to-Rust migration

</details>

<details>
<summary><strong>C++: Modern systems development</strong></summary>

- Modern RAII and C++20/23
- Low-latency and lock-free programming
- Multi-file architecture refactoring

</details>

<details>
<summary><strong>Rust: Safety and performance</strong></summary>

- Borrow checker and lifetime engineering
- Async and zero-copy telemetry
- Unsafe FFI and soundness review

</details>

<details>
<summary><strong>Full-stack engineering</strong></summary>

- Frontend and backend workflows
- React and TypeScript
- Node.js API handlers
- Vercel deployment configuration

</details>

<details>
<summary><strong>Chip / RTL engineering</strong></summary>

- Verilog and SystemVerilog development
- RTL structural review
- Pre-synthesis checks
- External simulation and synthesis tool integration

</details>

### ANSA AI Copilot

- Language-aware task routing
- Built-in engineering assistance
- Optional live AI-provider integration
- Code-oriented responses and proposed changes
- Compiler-feedback-oriented repair workflows
- Student and employee personas
- Configurable deployment policies

### Multi-AI intelligence

SPACE includes provider integration paths for **Anthropic**, **OpenAI**, **Google Gemini** and **DeepSeek**.

When credentials are configured, the backend can request live provider responses. Unconfigured providers must be identified as unavailable. Routing previews must not be represented as live model responses.

### Cross-AI Vibe Bridge

Prepare destination-oriented project handoffs for ChatGPT, Claude, Gemini, DeepSeek and Antigravity.

A handoff can carry the task objective, relevant code context, technology stack and implementation constraints, which reduces context loss when switching AI tools. It does **not** access private conversations or bypass provider permissions.

### Token-aware context compaction

The compactor reduces eligible standalone comments and redundant blank lines while preserving selected safety and documentation comments, preprocessor directives and string literals.

> Token savings are estimates. Use provider-reported token metrics for actual usage.

### Systems code analyzer

| Language | Analysis focus |
|---|---|
| C | Safety patterns, pointers and buffer risks |
| C++ | RAII, ownership and modern C++ patterns |
| Rust | Unsafe blocks, unwrap patterns and safety documentation |
| RTL | Module structure, sequential assignments and latch-risk patterns |
| Full-stack | Selected source-pattern checks |

Diagnostics are heuristic static checks, not standards certification or formal verification.

### Compiler and toolchain integration

The local backend can detect installed tools and invoke supported host compilers or RTL utilities, depending on the environment:

`GCC` · `G++` · `Clang` · `Clang++` · `rustc` · `Cargo` · `Icarus Verilog` · `Verilator` · `Yosys`

Tool detection does not mean every tool is installed or every workflow is fully supported.

### RTL static review

Checks selected structural properties: module boundaries, sequential assignment patterns, reset patterns and potential latch risks. It also lists external tools needed for later stages.

> **Static review is not simulation, synthesis, physical signoff or tapeout certification.**

### Workspace and personas

- **Student:** accessible engineering assistance and economical usage.
- **Employee:** professional, task-oriented engineering workflows.
- **Persistence:** supported workspace state is stored in browser `localStorage`. It is not shared cloud storage.

---

## Architecture

```mermaid
flowchart TB
    USER["Developer · Student · Engineer"]
    UI["SPACE Workbench<br/>React + TypeScript"]
    ANSA["ANSA Engineering Intelligence"]
    ROUTER["Language & Task Router"]
    COPILOT["AI Copilot"]
    CONTEXT["Context Compactor"]
    BRIDGE["Cross-AI Vibe Bridge"]
    ANALYZER["Static Code Analyzer"]
    API["Node.js / Vercel API"]
    PROVIDERS["AI Provider Adapters"]
    TOOLS["Host Compilers & RTL Tools"]
    RESULTS["Responses · Diagnostics · Tool Results"]

    USER --> UI --> ANSA
    ANSA --> ROUTER
    ANSA --> COPILOT
    ANSA --> CONTEXT
    ANSA --> BRIDGE
    ANSA --> ANALYZER
    ROUTER --> COPILOT
    COPILOT --> API
    API --> PROVIDERS
    API --> TOOLS
    PROVIDERS --> RESULTS
    TOOLS --> RESULTS
    ANALYZER --> RESULTS
    RESULTS --> UI
```

<details>
<summary><strong>Technology stack</strong></summary>

| Layer | Technology |
|---|---|
| Frontend | React 19 |
| Language | TypeScript |
| Build system | Vite 6 |
| Icons | Lucide React |
| Backend | Node.js |
| Local API | Native HTTP server |
| Serverless deployment | Vercel Functions |
| AI integrations | Provider-specific API adapters |
| Workspace persistence | Browser `localStorage` |
| Compiler execution | Host-installed toolchains |
| RTL review | Built-in static review engine |

</details>

<details>
<summary><strong>Core modules</strong></summary>

| Module | Responsibility |
|---|---|
| `router.ts` | Language-aware model and task routing |
| `copilot.ts` | Engineering copilot and deterministic repair logic |
| `multiAi.ts` | Live provider comparison and routing previews |
| `analyzer.ts` | Language-specific static diagnostics |
| `tokenCompactor.ts` | Approximate context reduction |
| `vibeBridge.ts` | Cross-AI context transformation |
| `rtlPipeline.ts` | Pre-synthesis RTL static review |
| `starterFiles.ts` | Starter project content |
| `highlighter.ts` | Lightweight syntax highlighting |
| `types.ts` | Shared application and diagnostic types |
| `server/core.js` | Provider integration, compiler execution, server utilities |
| `server/index.js` | Local HTTP API and frontend serving |

</details>

### Model-routing flow

```mermaid
flowchart TD
    TASK["Engineering request"] --> DOMAIN["Detect language / domain"]
    DOMAIN --> PROFILE["Select task profile"]
    PROFILE --> POLICY["Apply deployment policy"]
    POLICY --> GUARD["Apply engineering guardrails"]
    GUARD --> ROUTE["Resolve model route"]
    ROUTE --> PRIMARY["Primary model"]
    ROUTE --> FALLBACK["Fallback model"]
    ROUTE --> TOOL["Relevant toolchain"]
```

Policies are intended to support frontier-cloud, air-gapped/on-premises and long-context deployments. Actual model availability depends on configured providers and infrastructure.

### Engineering task lifecycle

```mermaid
flowchart TD
    A["Engineering request"] --> B["ANSA intent and routing"]
    B --> C["Prepare project context"]
    C --> D["AI assistance"]
    D --> E["Proposed code / changes"]
    E --> F["Static analysis"]
    F --> G{"Diagnostics found?"}
    G -->|Yes| H["Review and repair"]
    H --> F
    G -->|No| I["Compiler / tool verification"]
    I --> J["Report actual results"]
```

The current implementation provides parts of this lifecycle. Fully autonomous multi-stage execution remains a development objective.

### Silicon and RTL direction

```mermaid
flowchart LR
    SPEC["Architecture<br/>and specification"] --> RTL["RTL development"]
    RTL --> TB["Testbench<br/>and assertions"]
    TB --> SIM["Simulation"]
    SIM --> FORMAL["Formal<br/>verification"]
    FORMAL --> SYN["Synthesis"]
    SYN --> PNR["Physical design"]
    PNR --> SIGNOFF["Timing / power<br/>and signoff"]
    SIGNOFF --> GDS["GDSII / OASIS<br/>handoff"]
```

Potential integrations include Icarus Verilog, Verilator, Yosys, OpenLane, OpenROAD and KLayout. Tool availability, PDKs, licences, foundry rules and signoff requirements are separate dependencies.

> **Engineering integrity:** the current RTL module performs static pattern review. It does not complete RTL-to-GDSII or certify tapeout readiness.

---

## Quick start

**Requirements:** Node.js 20+, npm, Windows / Linux / macOS. Optional: compiler or EDA toolchains and AI-provider API keys.

```bash
git clone https://github.com/YOUR-ORGANIZATION/space-studio.git
cd space-studio
npm install
npm start
```

Open **http://localhost:5173**.

| Command | Purpose |
|---|---|
| `npm start` | Run the app and local API |
| `npm run dev` | Development mode |
| `npm run build` | Production build |
| `npm test` | Run tests |

Run only the scripts defined in your checked-out `package.json`.

<details>
<summary><strong>Windows launcher</strong></summary>

If the repository includes `launch-spaceborn.bat`, run it from the extracted project directory after installing dependencies. Do not run it from inside a ZIP preview.

</details>

### Environment configuration

Create a local `.env` from `.env.example` if provided. Configure only the providers you intend to use.

```env
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
GEMINI_API_KEY=
DEEPSEEK_API_KEY=

SPACEBORN_VLLM_URL=
SPACEBORN_VLLM_KEY=

SPACEBORN_ACCESS_TOKEN=
```

| Variable | Purpose |
|---|---|
| `ANTHROPIC_API_KEY` | Anthropic provider access |
| `OPENAI_API_KEY` | OpenAI provider access |
| `GEMINI_API_KEY` | Google Gemini provider access |
| `DEEPSEEK_API_KEY` | DeepSeek provider access |
| `SPACEBORN_VLLM_URL` | Optional self-hosted inference endpoint |
| `SPACEBORN_VLLM_KEY` | Optional self-hosted inference credential |
| `SPACEBORN_ACCESS_TOKEN` | Optional API bearer-token protection |

Keep credentials server-side. Never commit `.env` files or expose provider keys in frontend code.

---

## API reference

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Service and host-tool status |
| `POST` | `/api/llm/complete` | Single-model completion |
| `POST` | `/api/llm/compare` | Multi-provider comparison |
| `POST` | `/api/analyze/compile` | Host compiler / RTL tool invocation |

<details>
<summary><strong>Example requests</strong></summary>

Health check:

```bash
curl http://localhost:5173/api/health
```

Compile request:

```bash
curl -X POST http://localhost:5173/api/analyze/compile \
  -H "Content-Type: application/json" \
  -d '{
    "language": "c",
    "filename": "main.c",
    "code": "#include <stdio.h>\nint main(void) { return 0; }"
  }'
```

If bearer-token protection is enabled, add:

```text
Authorization: Bearer YOUR_ACCESS_TOKEN
```

Confirm the exact request schema and authentication requirements against the current backend before integrating external clients.

</details>

---

## Deployment

A Vercel configuration is included.

```bash
npx vercel --prod
```

Set provider credentials and access-control variables in the deployment settings before enabling API functionality. Serverless hosting is not equivalent to a persistent local workstation: compiler availability, execution limits and filesystem persistence differ.

---

## Security and engineering integrity

- Keep provider credentials on the server.
- Protect API routes before public deployment.
- Restrict custom inference endpoints and prevent SSRF.
- Treat source code, prompts and tool inputs as untrusted.
- Use isolated workers for untrusted compilation in production.
- Do not expose internal networks or cloud metadata endpoints.
- Review generated code before merging or deployment.
- Do not treat static analysis as formal verification.
- Do not treat an AI response as proof of successful execution.
- Require authorised engineering review for hardware signoff and tapeout.

> **The host compiler runner is not a hardened sandbox. Do not expose it as an unrestricted public code-execution service.**

---

## Roadmap

The roadmap describes intended development, not capabilities that already exist.

<details open>
<summary><strong>Implemented foundations</strong></summary>

- [x] Language-aware routing foundation
- [x] C / C++ / Rust / Full-Stack / RTL tracks
- [x] ANSA mascot and Orbit identity
- [x] Built-in static analysis
- [x] Context compaction
- [x] Cross-AI handoff generation
- [x] Provider integration architecture
- [x] Multi-provider comparison endpoint
- [x] Host compiler and RTL tool detection
- [x] Pre-synthesis RTL static review

</details>

<details>
<summary><strong>Planned</strong></summary>

- [ ] Monaco-grade multi-file IDE
- [ ] Filesystem-backed project persistence
- [ ] Secure isolated execution workers
- [ ] MCP integration
- [ ] A2A agent interoperability
- [ ] LSP integration
- [ ] Verified multi-agent execution
- [ ] Git and repository workflows
- [ ] RTL simulation and synthesis orchestration
- [ ] Physical design and signoff integrations
- [ ] PCB and electronics workflows
- [ ] Robotics and simulation integrations
- [ ] Team collaboration and organisation controls
- [ ] Production extension registry

</details>

---

## Contributing

Contributions are welcome from developers, researchers and engineers interested in AI-assisted engineering infrastructure.

**Areas of interest:** systems programming and compiler tooling, model routing and evaluation, context management, static analysis and verification, RTL and EDA integrations, robotics and embedded systems, developer experience, security and execution isolation.

Before submitting:

1. Explain the problem being solved.
2. Include tests where applicable.
3. Document external tool and credential requirements.
4. Keep implementation claims measurable.
5. Distinguish static checks from actual execution.

## License

Add the project's chosen `LICENSE` file before redistribution. Until a licence is present, no open-source licence should be assumed.

---

<div align="center">

### SPACE · SPACEBORN

**One workspace. Multiple intelligences. Real engineering.**

*Built for engineers. Designed for exploration.*

**Powered by ANSA.**

<sub><a href="#space">Back to top</a></sub>

</div>
