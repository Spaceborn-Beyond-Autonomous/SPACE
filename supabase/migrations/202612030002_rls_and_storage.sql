-- ============================================================================
-- SPACE Row-Level Security (RLS) & Private Storage Buckets
-- ============================================================================

-- Helper functions
create or replace function public.is_org_member(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.org_members m
    where m.org_id = org and m.user_id = auth.uid()
  );
$$;

create or replace function public.has_org_role(org uuid, roles text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.org_members m
    where m.org_id = org and m.user_id = auth.uid() and m.role = any(roles)
  );
$$;

create or replace function public.is_org_owner_match(org uuid, expected_owner uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.organizations o
    where o.id = org and o.owner_id = expected_owner
  );
$$;

-- Enable RLS on all 17 tables
alter table public.profiles enable row level security;
alter table public.organizations enable row level security;
alter table public.org_members enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.projects enable row level security;
alter table public.project_files enable row level security;
alter table public.project_snapshots enable row level security;
alter table public.execution_jobs enable row level security;
alter table public.agent_runs enable row level security;
alter table public.mcp_servers enable row level security;
alter table public.a2a_agents enable row level security;
alter table public.a2a_tasks enable row level security;
alter table public.eda_artifacts enable row level security;
alter table public.extensions_registry enable row level security;
alter table public.installed_extensions enable row level security;
alter table public.audit_logs enable row level security;

-- profiles
create policy "profiles_select_self_or_org" on public.profiles
  for select using (
    id = auth.uid() or exists (
      select 1 from public.org_members a
      join public.org_members b on a.org_id = b.org_id
      where a.user_id = auth.uid() and b.user_id = profiles.id
    )
  );

create policy "profiles_update_self" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

-- organizations
create policy "organizations_select_member" on public.organizations
  for select using (owner_id = auth.uid() or public.is_org_member(id));

create policy "organizations_insert_owner" on public.organizations
  for insert with check (owner_id = auth.uid());

create policy "organizations_update_admin" on public.organizations
  for update using (public.has_org_role(id, array['owner', 'admin']))
  with check (
    public.has_org_role(id, array['owner'])
    or (
      public.has_org_role(id, array['admin'])
      and public.is_org_owner_match(id, owner_id)
    )
  );

create policy "organizations_delete_owner" on public.organizations
  for delete using (owner_id = auth.uid() or public.has_org_role(id, array['owner']));

-- org_members (includes Org Bootstrap RLS policy)
create policy "org_members_select_member" on public.org_members
  for select using (public.is_org_member(org_id));

create policy "org_members_insert_bootstrap_or_admin" on public.org_members
  for insert with check (
    public.has_org_role(org_id, array['owner', 'admin'])
    or exists (
      select 1 from public.organizations o
      where o.id = org_id and o.owner_id = auth.uid()
    )
  );

create policy "org_members_update_admin" on public.org_members
  for update using (
    public.has_org_role(org_id, array['owner'])
    or (
      public.has_org_role(org_id, array['admin'])
      and role <> 'owner'
    )
  )
  with check (
    public.has_org_role(org_id, array['owner'])
    or (
      public.has_org_role(org_id, array['admin'])
      and role in ('admin', 'engineer', 'viewer')
    )
  );

create policy "org_members_delete_admin" on public.org_members
  for delete using (
    public.has_org_role(org_id, array['owner'])
    or (
      public.has_org_role(org_id, array['admin'])
      and role <> 'owner'
    )
    or user_id = auth.uid()
  );

-- teams & team_members
create policy "teams_select_member" on public.teams
  for select using (public.is_org_member(org_id));

create policy "teams_manage_admin" on public.teams
  for all using (public.has_org_role(org_id, array['owner', 'admin']))
  with check (public.has_org_role(org_id, array['owner', 'admin']));

create policy "team_members_select_member" on public.team_members
  for select using (
    exists (
      select 1 from public.teams t
      where t.id = team_id and public.is_org_member(t.org_id)
    )
  );

create policy "team_members_manage_admin" on public.team_members
  for all using (
    exists (
      select 1 from public.teams t
      where t.id = team_id and public.has_org_role(t.org_id, array['owner', 'admin'])
    )
  )
  with check (
    exists (
      select 1 from public.teams t
      where t.id = team_id and public.has_org_role(t.org_id, array['owner', 'admin'])
    )
  );

-- projects
create policy "projects_select_access" on public.projects
  for select using (
    owner_id = auth.uid()
    or (org_id is not null and public.is_org_member(org_id))
    or visibility = 'public'
  );

create policy "projects_insert_engineer" on public.projects
  for insert with check (
    owner_id = auth.uid()
    and (org_id is null or public.has_org_role(org_id, array['owner', 'admin', 'engineer']))
  );

create policy "projects_update_engineer" on public.projects
  for update using (
    owner_id = auth.uid()
    or (org_id is not null and public.has_org_role(org_id, array['owner', 'admin', 'engineer']))
  );

create policy "projects_delete_owner_or_admin" on public.projects
  for delete using (
    owner_id = auth.uid()
    or (org_id is not null and public.has_org_role(org_id, array['owner', 'admin']))
  );

-- project_files
create policy "project_files_select_access" on public.project_files
  for select using (
    exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.is_org_member(p.org_id))
      )
    )
  );

create policy "project_files_write_engineer" on public.project_files
  for all using (
    exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.has_org_role(p.org_id, array['owner', 'admin', 'engineer']))
      )
    )
  )
  with check (
    exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.has_org_role(p.org_id, array['owner', 'admin', 'engineer']))
      )
    )
  );

-- project_snapshots
create policy "project_snapshots_select_access" on public.project_snapshots
  for select using (
    exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.is_org_member(p.org_id))
      )
    )
  );

create policy "project_snapshots_insert_engineer" on public.project_snapshots
  for insert with check (
    exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.has_org_role(p.org_id, array['owner', 'admin', 'engineer']))
      )
    )
  );

-- execution_jobs
create policy "execution_jobs_select_access" on public.execution_jobs
  for select using (
    created_by = auth.uid()
    or exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.is_org_member(p.org_id))
      )
    )
  );

create policy "execution_jobs_write_engineer" on public.execution_jobs
  for all using (
    (project_id is null and created_by = auth.uid())
    or exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.has_org_role(p.org_id, array['owner', 'admin', 'engineer']))
      )
    )
  )
  with check (
    (project_id is null and created_by = auth.uid())
    or exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.has_org_role(p.org_id, array['owner', 'admin', 'engineer']))
      )
    )
  );

-- agent_runs
create policy "agent_runs_select_access" on public.agent_runs
  for select using (
    created_by = auth.uid()
    or exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.is_org_member(p.org_id))
      )
    )
  );

create policy "agent_runs_write_engineer" on public.agent_runs
  for all using (
    (project_id is null and created_by = auth.uid())
    or exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.has_org_role(p.org_id, array['owner', 'admin', 'engineer']))
      )
    )
  )
  with check (
    (project_id is null and created_by = auth.uid())
    or exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.has_org_role(p.org_id, array['owner', 'admin', 'engineer']))
      )
    )
  );

-- mcp_servers & a2a_agents
create policy "mcp_servers_select_member" on public.mcp_servers
  for select using (public.is_org_member(org_id));

create policy "mcp_servers_manage_engineer" on public.mcp_servers
  for all using (public.has_org_role(org_id, array['owner', 'admin', 'engineer']))
  with check (public.has_org_role(org_id, array['owner', 'admin', 'engineer']));

create policy "a2a_agents_select_member" on public.a2a_agents
  for select using (public.is_org_member(org_id));

create policy "a2a_agents_manage_engineer" on public.a2a_agents
  for all using (public.has_org_role(org_id, array['owner', 'admin', 'engineer']))
  with check (public.has_org_role(org_id, array['owner', 'admin', 'engineer']));

-- a2a_tasks
create policy "a2a_tasks_select_access" on public.a2a_tasks
  for select using (
    exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.is_org_member(p.org_id))
      )
    )
    or exists (
      select 1 from public.a2a_agents a
      where a.id = agent_id and public.is_org_member(a.org_id)
    )
  );

create policy "a2a_tasks_write_engineer" on public.a2a_tasks
  for all using (
    exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.has_org_role(p.org_id, array['owner', 'admin', 'engineer']))
      )
    )
    or exists (
      select 1 from public.a2a_agents a
      where a.id = agent_id and public.has_org_role(a.org_id, array['owner', 'admin', 'engineer'])
    )
  );

-- eda_artifacts
create policy "eda_artifacts_select_access" on public.eda_artifacts
  for select using (
    (project_id is null and created_by = auth.uid())
    or exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.is_org_member(p.org_id))
      )
    )
  );

create policy "eda_artifacts_write_engineer" on public.eda_artifacts
  for all using (
    (project_id is null and created_by = auth.uid())
    or exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.has_org_role(p.org_id, array['owner', 'admin', 'engineer']))
      )
    )
  )
  with check (
    (project_id is null and created_by = auth.uid())
    or exists (
      select 1 from public.projects p
      where p.id = project_id and (
        p.owner_id = auth.uid()
        or (p.org_id is not null and public.has_org_role(p.org_id, array['owner', 'admin', 'engineer']))
      )
    )
  );

-- extensions_registry & installed_extensions
create policy "extensions_registry_select_all" on public.extensions_registry
  for select using (auth.role() = 'authenticated' or builtin = true);

create policy "extensions_registry_insert_authenticated" on public.extensions_registry
  for insert with check (auth.role() = 'authenticated' and builtin = false);

create policy "installed_extensions_select_member" on public.installed_extensions
  for select using (public.is_org_member(org_id));

create policy "installed_extensions_manage_admin" on public.installed_extensions
  for all using (public.has_org_role(org_id, array['owner', 'admin']))
  with check (public.has_org_role(org_id, array['owner', 'admin']));

-- audit_logs
create policy "audit_logs_select_admin" on public.audit_logs
  for select using (public.has_org_role(org_id, array['owner', 'admin']));

create policy "audit_logs_insert_member" on public.audit_logs
  for insert with check (org_id is null or public.is_org_member(org_id));

-- Private Storage Buckets
insert into storage.buckets (id, name, public)
values
  ('project-files', 'project-files', false),
  ('eda-artifacts', 'eda-artifacts', false),
  ('extension-bundles', 'extension-bundles', false)
on conflict (id) do nothing;

-- storage.objects policies (path convention: <org_id>/<project_id>/<file> or <org_id>/<file>)
create policy "storage_project_files_select" on storage.objects
  for select using (
    bucket_id in ('project-files', 'eda-artifacts')
    and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    and public.is_org_member(((storage.foldername(name))[1])::uuid)
  );

create policy "storage_project_files_write" on storage.objects
  for insert with check (
    bucket_id in ('project-files', 'eda-artifacts')
    and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    and public.has_org_role(((storage.foldername(name))[1])::uuid, array['owner', 'admin', 'engineer'])
  );

create policy "storage_project_files_delete" on storage.objects
  for delete using (
    bucket_id in ('project-files', 'eda-artifacts')
    and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    and public.has_org_role(((storage.foldername(name))[1])::uuid, array['owner', 'admin', 'engineer'])
  );

create policy "storage_extension_bundles_select" on storage.objects
  for select using (
    bucket_id = 'extension-bundles' and auth.role() = 'authenticated'
  );

create policy "storage_extension_bundles_write" on storage.objects
  for insert with check (
    bucket_id = 'extension-bundles' and auth.role() = 'authenticated'
  );
