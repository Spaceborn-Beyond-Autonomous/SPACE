-- ============================================================================
-- SPACE Full-Stack Initial PostgreSQL Schema (17 Tables + User Bootstrap)
-- ============================================================================

create extension if not exists "pgcrypto";

-- 1. profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  persona text default 'student',
  avatar_url text,
  created_at timestamptz default now()
);

-- 2. organizations
create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  owner_id uuid references public.profiles(id) on delete cascade not null,
  deployment_policy text default 'frontier-cloud',
  created_at timestamptz default now()
);

-- 3. org_members
create table if not exists public.org_members (
  org_id uuid references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  role text check (role in ('owner', 'admin', 'engineer', 'viewer')) not null,
  invited_by uuid references public.profiles(id),
  created_at timestamptz default now(),
  primary key (org_id, user_id)
);

-- 4. teams
create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations(id) on delete cascade not null,
  name text not null,
  description text,
  created_at timestamptz default now()
);

-- 5. team_members
create table if not exists public.team_members (
  team_id uuid references public.teams(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  primary key (team_id, user_id)
);

-- 6. projects
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations(id) on delete set null,
  owner_id uuid references public.profiles(id) on delete set null,
  name text not null,
  slug text,
  track text default 'c',
  description text,
  storage_prefix text,
  visibility text default 'private',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- 7. project_files
create table if not exists public.project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete cascade not null,
  path text not null,
  language text not null,
  content text,
  size_bytes int default 0,
  sha256 text,
  storage_key text,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz default now(),
  unique (project_id, path)
);

-- 8. project_snapshots
create table if not exists public.project_snapshots (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete cascade not null,
  label text not null,
  git_commit text,
  file_count int default 0,
  manifest jsonb not null,
  created_by uuid references public.profiles(id),
  created_at timestamptz default now()
);

-- 9. execution_jobs (project_id nullable for scratch verification runs)
create table if not exists public.execution_jobs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete cascade,
  created_by uuid references public.profiles(id),
  kind text not null,
  language text,
  status text check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'requires_tool')) not null,
  isolation_mode text not null,
  command text,
  exit_code int,
  stdout text,
  stderr text,
  artifacts jsonb default '[]'::jsonb,
  duration_ms int,
  created_at timestamptz default now(),
  finished_at timestamptz
);

-- 10. agent_runs
create table if not exists public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete cascade,
  created_by uuid references public.profiles(id),
  goal text not null,
  track text not null,
  status text not null,
  stages jsonb not null default '[]'::jsonb,
  verification_receipt jsonb,
  created_at timestamptz default now(),
  finished_at timestamptz
);

-- 11. mcp_servers
create table if not exists public.mcp_servers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations(id) on delete cascade not null,
  name text not null,
  transport text check (transport in ('builtin', 'http-sse', 'stdio')) not null,
  endpoint text,
  enabled boolean default true,
  capabilities jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);

-- 12. a2a_agents
create table if not exists public.a2a_agents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations(id) on delete cascade not null,
  name text not null,
  card_url text,
  agent_card jsonb not null,
  enabled boolean default true,
  created_at timestamptz default now()
);

-- 13. a2a_tasks
create table if not exists public.a2a_tasks (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid references public.a2a_agents(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  status text not null,
  input jsonb not null,
  output jsonb,
  artifacts jsonb default '[]'::jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- 14. eda_artifacts (project_id nullable for scratch EDA artifact records)
create table if not exists public.eda_artifacts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete cascade,
  job_id uuid references public.execution_jobs(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  artifact_type text check (artifact_type in ('vcd', 'netlist', 'gdsii', 'oasis', 'gerber', 'bom', 'urdf', 'report')) not null,
  filename text not null,
  storage_path text not null,
  sha256 text,
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);

-- 15. extensions_registry
create table if not exists public.extensions_registry (
  id text primary key,
  name text not null,
  version text not null,
  category text not null,
  description text not null,
  author text not null,
  permissions jsonb not null default '[]'::jsonb,
  sha256 text not null,
  manifest jsonb not null,
  builtin boolean default false,
  created_at timestamptz default now()
);

-- 16. installed_extensions
create table if not exists public.installed_extensions (
  org_id uuid references public.organizations(id) on delete cascade,
  extension_id text references public.extensions_registry(id) on delete cascade,
  enabled boolean default true,
  installed_by uuid references public.profiles(id),
  installed_at timestamptz default now(),
  primary key (org_id, extension_id)
);

-- 17. audit_logs
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations(id) on delete cascade,
  actor_id uuid references public.profiles(id),
  action text not null,
  resource_type text not null,
  resource_id text,
  details jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);

-- Helpful indexes
create index if not exists idx_projects_org on public.projects(org_id);
create index if not exists idx_projects_owner on public.projects(owner_id);
create index if not exists idx_project_files_project on public.project_files(project_id);
create index if not exists idx_execution_jobs_project on public.execution_jobs(project_id);
create index if not exists idx_agent_runs_project on public.agent_runs(project_id);
create index if not exists idx_eda_artifacts_project on public.eda_artifacts(project_id);
create index if not exists idx_audit_logs_org_created on public.audit_logs(org_id, created_at desc);

-- User Bootstrap Trigger (handle_new_user)
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  new_org_id uuid;
  personal_slug text;
  user_display text;
begin
  user_display := coalesce(
    new.raw_user_meta_data ->> 'display_name',
    split_part(coalesce(new.email, 'engineer'), '@', 1)
  );

  insert into public.profiles (id, email, display_name, persona)
  values (
    new.id,
    new.email,
    user_display,
    coalesce(new.raw_user_meta_data ->> 'persona', 'student')
  )
  on conflict (id) do nothing;

  personal_slug := 'personal-' || replace(new.id::text, '-', '');

  insert into public.organizations (slug, name, owner_id, deployment_policy)
  values (personal_slug, 'Personal Workspace', new.id, 'frontier-cloud')
  on conflict (slug) do update set name = excluded.name
  returning id into new_org_id;

  insert into public.org_members (org_id, user_id, role, invited_by)
  values (new_org_id, new.id, 'owner', new.id)
  on conflict (org_id, user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();
