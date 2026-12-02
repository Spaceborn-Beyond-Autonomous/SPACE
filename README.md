<div align="center">

<img src="public/ansa-brand-sheet.jpg" alt="ANSA — Spaceborn mascot" width="620">

# SPACE

### THE UNIFIED ENGINEERING WORKSPACE

**One workspace. Multiple intelligences. Real engineering.**

[Overview](#-overview) · [Features](#-features) · [Architecture](#-architecture) · [ANSA](#-meet-ansa) · [Quick start](#-quick-start) · [Roadmap](#-roadmap)

![SPACE](https://img.shields.io/badge/SPACE-Engineering%20Workspace-09090B?style=for-the-badge)
![ANSA](https://img.shields.io/badge/Powered%20by-ANSA-white?style=for-the-badge&labelColor=09090B)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript)
![Node](https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)

</div>

---

## 🌌 Overview

**SPACE is Spaceborn's AI-native engineering workspace.** It is being built to connect AI systems, software development, systems engineering and hardware workflows in one environment.

Engineering work is spread across code editors, AI assistants, compilers, simulators, research platforms and specialist engineering software. SPACE aims to reduce that fragmentation through a unified workspace and **ANSA**, its native engineering assistant.

> Our goal: move from AI that helps people write code to an engineering environment that helps people complete engineering projects.

### What SPACE brings together

| Domain | Scope |
|---|---|
| Software | C, C++, Rust and full-stack development |
| AI | Model routing, multi-model review and agent workflows |
| Systems | Static analysis, compiler feedback and engineering guardrails |
| Silicon | RTL development, review and connected EDA workflows |
| Interoperability | Portable project context across AI environments |
| Extensions | Connections to external tools, providers and workflows |

## 🤖 Meet ANSA

<div align="center">
  <img src="public/ansa-brand-sheet.jpg" alt="ANSA official mascot and expressions" width="680">
  <br>
  <strong>ANSA — Autonomous Native Systems Assistant</strong>
</div>

ANSA is the native intelligence layer inside SPACE. It is designed to understand engineering intent, prepare project context, route tasks to suitable models, assist with implementation, coordinate connected tools and help evaluate results.

**ANSA identity:** monochrome robotic character, rounded white helmet and body, black expressive face display, antenna and the Orbit emblem.

**The Orbit** represents intelligence, autonomy and continuous exploration.

## ✨ Features

### Engineering workbench

SPACE currently provides language-oriented tracks for:

| Track | Engineering focus |
|---|---|
| C | Systems programming, bare-metal and firmware |
| C++ | Modern C++, RAII, performance and refactoring |
| Rust | Ownership, lifetimes, async and safety |
| Full-Stack | React, TypeScript, Node.js and Vercel |
| Chip / RTL | Verilog/SystemVerilog review and EDA workflows |

### Specialist task profiles

<details>
<summary><strong>C — Systems engineering</strong></summary>

- Bare-metal and flight firmware
- Undefined behaviour and buffer-safety review
- C-to-Rust migration

</details>

<details>
<summary><strong>C++ — Modern systems development</strong></summary>

- Modern RAII and C++20/23
- Low-latency and lock-free programming
- Multi-file architecture refactoring

</details>

<details>
<summary><strong>Rust — Safety and performance</strong></summary>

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

SPACE includes provider integration paths for:

- Anthropic
- OpenAI
- Google Gemini
- DeepSeek

When credentials are configured, the backend can request live provider responses. Unconfigured providers must be identified as unavailable; routing previews must not be represented as live model responses.

### Cross-AI Vibe Bridge

Prepare destination-oriented project handoffs for tools such as ChatGPT, Claude, Gemini, DeepSeek and Antigravity.

A handoff can carry the task objective, relevant code context, technology stack and implementation constraints. It is designed to reduce context loss when switching AI environments. It does **not** automatically access private conversations or bypass provider permissions.

### Token-aware context compaction

The context compactor reduces eligible standalone comments and redundant blank lines while preserving selected safety and documentation comments, preprocessor directives and string literals.

Token savings are estimates. Actual usage should be taken from provider-reported token metrics.

### Systems code analyzer

| Language | Analysis focus |
|---|---|
| C | Safety patterns, pointers and buffer risks |
| C++ | RAII, ownership and modern C++ patterns |
| Rust | Unsafe blocks, unwrap patterns and safety documentation |
| RTL | Module structure, sequential assignments and latch-risk patterns |
| Full-stack | Selected source-pattern checks |

Diagnostics are heuristic static checks, not complete standards certification or formal verification.

### Compiler and toolchain integration

The local backend can detect installed tools and invoke supported host compilers or RTL utilities, depending on the environment:

`GCC` · `G++` · `Clang` · `Clang++` · `rustc` · `Cargo` · `Icarus Verilog` · `Verilator` · `Yosys`

Tool detection does not mean every tool is installed or that every workflow is fully supported.

### RTL static review

The current RTL review checks selected structural properties, including module boundaries, sequential assignment patterns, reset patterns and potential latch risks. It also identifies external tools needed for later stages.

**Static review is not simulation, synthesis, physical signoff or tapeout certification.**

### Workspace and personas

- Student persona: intended for accessible engineering assistance and economical usage.
- Employee persona: intended for professional, task-oriented engineering workflows.
- Browser-local persistence: supported workspace state is stored in `localStorage`; this is not shared cloud storage.

---

## 🧠 Architecture

SPACE is organised around a frontend workbench, ANSA intelligence modules and backend integrations.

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

    USER --> UI
    UI --> ANSA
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

### Technology stack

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

### Core modules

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
| `highlighter.ts` | Lightweight source syntax highlighting |
| `types.ts` | Shared application and diagnostic types |
| `server/core.js` | Provider integration, compiler execution and server utilities |
| `server/index.js` | Local HTTP API and frontend serving |

## 🔀 ANSA model-routing flow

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

Routing policies are intended to support frontier-cloud, air-gapped/on-premises and long-context deployments. Actual model availability depends on configured providers and infrastructure.

## 🛠️ Engineering task lifecycle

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

## 🔬 Silicon and RTL direction

The long-term digital-design workflow is intended to connect the following stages:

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

Potential tool integrations include Icarus Verilog, Verilator, Yosys, OpenLane, OpenROAD and KLayout. Tool availability, PDKs, licences, foundry rules and signoff requirements are separate dependencies.

> **Engineering integrity:** the current RTL module performs static pattern review. It does not independently complete RTL-to-GDSII or certify tapeout readiness.

---

## 🚀 Quick start

### Requirements

- Node.js 20 or newer
- npm
- Windows, Linux or macOS
- Optional compiler / EDA toolchains
- Optional AI-provider API credentials

### Install

```bash
git clone https://github.com/YOUR-ORGANIZATION/space-studio.git
cd space-studio
npm install
```

### Run locally

```bash
npm start
```

Open **http://localhost:5173**.

### Development and build

```bash
npm run dev
npm run build
npm test
```

Run scripts supported by the checked-out repository's `package.json`.

### Windows

The repository may include `launch-spaceborn.bat`. Run it from the extracted project directory after installing dependencies. Do not run it from inside the ZIP preview.

## 🔐 Environment configuration

Create a local `.env` file from `.env.example` if the repository provides one. Configure only the providers you intend to use.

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

## 🌐 API reference

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Service and host-tool status |
| `POST` | `/api/llm/complete` | Single-model completion |
| `POST` | `/api/llm/compare` | Multi-provider comparison |
| `POST` | `/api/analyze/compile` | Host compiler / RTL tool invocation |

Health check:

```bash
curl http://localhost:5173/api/health
```

Example compile request:

```bash
curl -X POST http://localhost:5173/api/analyze/compile \
  -H "Content-Type: application/json" \
  -d '{
    "language": "c",
    "filename": "main.c",
    "code": "#include <stdio.h>\nint main(void) { return 0; }"
  }'
```

If API bearer-token protection is enabled, send:

```text
Authorization: Bearer YOUR_ACCESS_TOKEN
```

Confirm the exact request schema and authentication requirements against the current backend before integrating external clients.

## ☁️ Deployment

A Vercel configuration is included in the project.

```bash
npx vercel --prod
```

Configure provider credentials and access-control variables in deployment settings before enabling API functionality.

Serverless hosting is not equivalent to a persistent local engineering workstation. Compiler availability, execution limits and filesystem persistence differ by environment.

## 🔒 Security and engineering integrity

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

**The current host compiler runner is not a hardened sandbox. Do not expose it as an unrestricted public code-execution service.**

---

## 🗺️ Roadmap

The roadmap describes intended development, not a claim that every capability is already implemented.

| Capability | Status |
|---|---|
| Language-aware routing foundation | Implemented foundation |
| C / C++ / Rust / Full-Stack / RTL tracks | Implemented foundation |
| ANSA mascot and Orbit identity | Implemented foundation |
| Built-in static analysis | Implemented foundation |
| Context compaction | Implemented foundation |
| Cross-AI handoff generation | Implemented foundation |
| Provider integration architecture | Implemented foundation |
| Multi-provider comparison endpoint | Implemented foundation |
| Host compiler and RTL tool detection | Implemented foundation |
| Pre-synthesis RTL static review | Implemented foundation |
| Monaco-grade multi-file IDE | Planned |
| Filesystem-backed project persistence | Planned |
| Secure isolated execution workers | Planned |
| MCP integration | Planned |
| A2A agent interoperability | Planned |
| LSP integration | Planned |
| Verified multi-agent execution | Planned |
| Git and repository workflows | Planned |
| RTL simulation and synthesis orchestration | Planned |
| Physical design and signoff integrations | Planned |
| PCB and electronics workflows | Planned |
| Robotics and simulation integrations | Planned |
| Team collaboration and organisation controls | Planned |
| Production extension registry | Planned |

## 🤝 Contributing

Contributions are welcome from developers, researchers and engineers interested in AI-assisted engineering infrastructure.

Areas of interest:

- Systems programming and compiler tooling
- AI model routing and evaluation
- Context management and token efficiency
- Static analysis and verification
- RTL and EDA integrations
- Robotics and embedded systems
- Developer experience and interface design
- Security and execution isolation

Before submitting a contribution:

1. Explain the problem being solved.
2. Include tests where applicable.
3. Document external tool and credential requirements.
4. Keep implementation claims measurable.
5. Distinguish static checks from actual execution.

## 📜 License

Add the project's chosen `LICENSE` file before redistribution. Until a licence is present, no open-source licence should be assumed.

---

<div align="center">

## 🛰️ SPACE · SPACEBORN

**One workspace. Multiple intelligences. Real engineering.**

*Built for engineers. Designed for exploration.*

**Powered by ANSA.**

</div>
