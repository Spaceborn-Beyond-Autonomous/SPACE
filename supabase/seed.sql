-- ============================================================================
-- SPACE Built-in Extensions Registry Seed
-- ============================================================================

insert into public.extensions_registry (id, name, version, category, description, author, permissions, sha256, manifest, builtin)
values
  (
    'ext-misra',
    'MISRA-C / CERT-C',
    '1.0.0',
    'Systems',
    'Bounds & pointer static rules for bare-metal C',
    'Spaceborn ANSA',
    '["diagnostics:read","editor:markers"]'::jsonb,
    '2ad6986d8bffbe1add336e964deefd38d3cccaa16603abe18956d08bc730ffd8',
    '{"id":"ext-misra","name":"MISRA-C / CERT-C","version":"1.0.0","category":"Systems","description":"Bounds & pointer static rules for bare-metal C","author":"Spaceborn ANSA","permissions":["diagnostics:read","editor:markers"],"entrypoint":"builtin://ext-misra"}'::jsonb,
    true
  ),
  (
    'ext-cpp',
    'C++20 Core Tidy',
    '1.0.0',
    'Systems',
    'RAII & std::span static rules for modern C++',
    'Spaceborn ANSA',
    '["diagnostics:read","editor:markers"]'::jsonb,
    'f77b17e107da1cd6998780e05a7eaf1e6c0ac910b607462b9cee984eda3e4ed3',
    '{"id":"ext-cpp","name":"C++20 Core Tidy","version":"1.0.0","category":"Systems","description":"RAII & std::span static rules for modern C++","author":"Spaceborn ANSA","permissions":["diagnostics:read","editor:markers"],"entrypoint":"builtin://ext-cpp"}'::jsonb,
    true
  ),
  (
    'ext-rust',
    'Rust Soundness',
    '1.0.0',
    'Systems',
    'Clippy & // SAFETY static rules for Rust',
    'Spaceborn ANSA',
    '["diagnostics:read","editor:markers"]'::jsonb,
    '84f8dd90cb8775835dc73810ac74379542883dfa4b4827a331f71652cd1022fd',
    '{"id":"ext-rust","name":"Rust Soundness","version":"1.0.0","category":"Systems","description":"Clippy & // SAFETY static rules for Rust","author":"Spaceborn ANSA","permissions":["diagnostics:read","editor:markers"],"entrypoint":"builtin://ext-rust"}'::jsonb,
    true
  ),
  (
    'ext-rtl',
    'RTL Pre-Synth Lint',
    '1.0.0',
    'Silicon',
    'Static lint + host Verilator/Icarus orchestration',
    'Spaceborn ANSA',
    '["eda:lint","worker:execute"]'::jsonb,
    '73874320d57b018bef7a90860417cd552830f156e8e01b706c0d3f29db106190',
    '{"id":"ext-rtl","name":"RTL Pre-Synth Lint","version":"1.0.0","category":"Silicon","description":"Static lint + host Verilator/Icarus orchestration","author":"Spaceborn ANSA","permissions":["eda:lint","worker:execute"],"entrypoint":"builtin://ext-rtl"}'::jsonb,
    true
  ),
  (
    'ext-tokens',
    'Safe Context Compactor',
    '1.0.0',
    'AI Bridge',
    'Non-destructive comment trimming for prompt budgets',
    'Spaceborn ANSA',
    '["context:compact"]'::jsonb,
    '3527958afe3c58dfd50cd400c9156ac9471b13b800f02dba310db0b6b89b1fb0',
    '{"id":"ext-tokens","name":"Safe Context Compactor","version":"1.0.0","category":"AI Bridge","description":"Non-destructive comment trimming for prompt budgets","author":"Spaceborn ANSA","permissions":["context:compact"],"entrypoint":"builtin://ext-tokens"}'::jsonb,
    true
  ),
  (
    'ext-vibe',
    'Cross-AI Vibe Bridge',
    '1.0.0',
    'AI Bridge',
    'Portable handoff capsule across AI tools',
    'Spaceborn ANSA',
    '["context:export"]'::jsonb,
    '4b986c1c257e474e0d524abb7299a40afcbf5a5bd3b3af0b755b9d84499a546c',
    '{"id":"ext-vibe","name":"Cross-AI Vibe Bridge","version":"1.0.0","category":"AI Bridge","description":"Portable handoff capsule across AI tools","author":"Spaceborn ANSA","permissions":["context:export"],"entrypoint":"builtin://ext-vibe"}'::jsonb,
    true
  ),
  (
    'ext-multi',
    'Multi-AI Compare',
    '1.0.0',
    'AI Bridge',
    'Parallel provider comparison API',
    'Spaceborn ANSA',
    '["llm:compare"]'::jsonb,
    '6de9781f29f33268741e32e3d8a2f7173bc3b14d2228307bfcee746bed85f6de',
    '{"id":"ext-multi","name":"Multi-AI Compare","version":"1.0.0","category":"AI Bridge","description":"Parallel provider comparison API","author":"Spaceborn ANSA","permissions":["llm:compare"],"entrypoint":"builtin://ext-multi"}'::jsonb,
    true
  ),
  (
    'ext-fullstack',
    'Vercel Full-Stack',
    '1.0.0',
    'Full-Stack',
    'Frontend + Serverless /api deployment integration',
    'Spaceborn ANSA',
    '["deploy:vercel"]'::jsonb,
    '165fe8193e6c9559cf963889e268569da9f3231ab8d263c401a36e811c6cf38a',
    '{"id":"ext-fullstack","name":"Vercel Full-Stack","version":"1.0.0","category":"Full-Stack","description":"Frontend + Serverless /api deployment integration","author":"Spaceborn ANSA","permissions":["deploy:vercel"],"entrypoint":"builtin://ext-fullstack"}'::jsonb,
    true
  ),
  (
    'ext-mcp',
    'MCP Protocol Bridge',
    '1.0.0',
    'AI Bridge',
    'Model Context Protocol JSON-RPC tools & resources',
    'Spaceborn ANSA',
    '["mcp:rpc","network:https"]'::jsonb,
    'edf345c4c8daebac5d086c77f073d7056bc221d76c30475b7eecadb6b204610b',
    '{"id":"ext-mcp","name":"MCP Protocol Bridge","version":"1.0.0","category":"AI Bridge","description":"Model Context Protocol JSON-RPC tools & resources","author":"Spaceborn ANSA","permissions":["mcp:rpc","network:https"],"entrypoint":"builtin://ext-mcp"}'::jsonb,
    true
  ),
  (
    'ext-a2a',
    'A2A Agent Interop',
    '1.0.0',
    'AI Bridge',
    'Agent-to-Agent discovery & delegated task execution',
    'Spaceborn ANSA',
    '["a2a:tasks","network:https"]'::jsonb,
    '23a6ed97004a0a6f8625bd9dc1bd30538f4358120586a29ceb1bfc44fcb33ea1',
    '{"id":"ext-a2a","name":"A2A Agent Interop","version":"1.0.0","category":"AI Bridge","description":"Agent-to-Agent discovery & delegated task execution","author":"Spaceborn ANSA","permissions":["a2a:tasks","network:https"],"entrypoint":"builtin://ext-a2a"}'::jsonb,
    true
  ),
  (
    'ext-lsp',
    'LSP Language Intelligence',
    '1.0.0',
    'Systems',
    'Language Server Protocol diagnostics, hover, and symbols',
    'Spaceborn ANSA',
    '["lsp:bridge"]'::jsonb,
    '69da8f7d6626f509fb3a7e1a4e4f09d7e2130cd6209b5998da13cb47088daea6',
    '{"id":"ext-lsp","name":"LSP Language Intelligence","version":"1.0.0","category":"Systems","description":"Language Server Protocol diagnostics, hover, and symbols","author":"Spaceborn ANSA","permissions":["lsp:bridge"],"entrypoint":"builtin://ext-lsp"}'::jsonb,
    true
  ),
  (
    'ext-eda-signoff',
    'Silicon EDA & Physical Signoff',
    '1.0.0',
    'Silicon',
    'Yosys synthesis, OpenLane/OpenROAD physical design & VCD waveforms',
    'Spaceborn ANSA',
    '["eda:simulate","eda:physical"]'::jsonb,
    'c17eea1267475597e9e7b39792e70dbc2a5e42b35135c6df011b1c9aa4c8a513',
    '{"id":"ext-eda-signoff","name":"Silicon EDA & Physical Signoff","version":"1.0.0","category":"Silicon","description":"Yosys synthesis, OpenLane/OpenROAD physical design & VCD waveforms","author":"Spaceborn ANSA","permissions":["eda:simulate","eda:physical"],"entrypoint":"builtin://ext-eda-signoff"}'::jsonb,
    true
  ),
  (
    'ext-pcb-kicad',
    'KiCad PCB & SPICE Suite',
    '1.0.0',
    'Hardware',
    'KiCad ERC/DRC/BOM extraction and ngspice simulation',
    'Spaceborn ANSA',
    '["pcb:erc","pcb:spice"]'::jsonb,
    'c73176aae9a1507d28aa89c08594fdbb4f0916b485825d102d7c4aed42ba907c',
    '{"id":"ext-pcb-kicad","name":"KiCad PCB & SPICE Suite","version":"1.0.0","category":"Hardware","description":"KiCad ERC/DRC/BOM extraction and ngspice simulation","author":"Spaceborn ANSA","permissions":["pcb:erc","pcb:spice"],"entrypoint":"builtin://ext-pcb-kicad"}'::jsonb,
    true
  ),
  (
    'ext-robotics-ros2',
    'ROS 2 & URDF Kinematics',
    '1.0.0',
    'Robotics',
    'URDF kinematic tree validation, ROS 2 scaffold & Gazebo checks',
    'Spaceborn ANSA',
    '["robotics:urdf","robotics:sim"]'::jsonb,
    'd0b7650ac6b7c23bf4b47b6b58f2c11ee2a4ce2ed8ff14466eb0835b0e8aba31',
    '{"id":"ext-robotics-ros2","name":"ROS 2 & URDF Kinematics","version":"1.0.0","category":"Robotics","description":"URDF kinematic tree validation, ROS 2 scaffold & Gazebo checks","author":"Spaceborn ANSA","permissions":["robotics:urdf","robotics:sim"],"entrypoint":"builtin://ext-robotics-ros2"}'::jsonb,
    true
  )
on conflict (id) do update set
  name = excluded.name,
  version = excluded.version,
  category = excluded.category,
  description = excluded.description,
  sha256 = excluded.sha256,
  manifest = excluded.manifest,
  builtin = excluded.builtin;
