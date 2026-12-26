-- Rule-based recommendations, saved reports, repeat-safe requests and retention.

create table recommendations (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  id uuid not null default uuidv7() unique,
  import_id uuid not null,
  page text not null check (length(page) <= 4000),
  rule text not null,
  rule_version text not null,
  -- Numbers are stored as facts and rendered from here. The text never carries a number of its own.
  facts jsonb not null,
  sources_missing text[] not null,
  explanation text,
  explanation_source text not null default 'template' check (explanation_source in ('template', 'model')),
  created_at timestamptz not null default now(),
  primary key (organization_id, project_id, site_id, id),
  unique (import_id, page, rule, rule_version),
  foreign key (organization_id, project_id, site_id, import_id) references imports on delete cascade
);
call protect('recommendations', 'editor');
call worker_access('recommendations', 'select');
grant update (explanation, explanation_source) on recommendations to worker;

create table recommendation_decisions (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  id uuid not null default uuidv7(),
  recommendation_id uuid not null,
  decision text not null check (decision in ('accepted', 'dismissed')),
  reason text not null check (length(btrim(reason)) between 1 and 2000),
  decided_by text not null,
  decided_at timestamptz not null default now(),
  primary key (organization_id, project_id, site_id, id),
  foreign key (organization_id, project_id, site_id, recommendation_id) references recommendations on delete cascade
);
call protect('recommendation_decisions', 'editor');

create table reports (
  organization_id uuid not null,
  project_id uuid not null,
  id uuid not null default uuidv7() unique,
  title short_text not null,
  import_id uuid not null,
  cutoff timestamptz not null default now(),
  body jsonb not null,
  body_sha256 text not null,
  created_by text not null,
  expires_at timestamptz not null default now() + interval '180 days',
  primary key (organization_id, project_id, id),
  foreign key (organization_id, project_id) references projects on delete cascade,
  foreign key (import_id) references imports (id) on delete cascade
);
call protect('reports', 'editor', null, 'editor');

create table request_keys (
  organization_id uuid not null references organizations on delete cascade,
  user_id text not null,
  key uuid not null,
  operation text not null,
  input_sha256 text not null,
  result jsonb,
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id, key)
);
alter table request_keys enable row level security;
grant select, insert, update (result) on request_keys to web_app;
create policy own_keys on request_keys to web_app
  using (organization_id = (select app.org_id()) and user_id = (select app.user_id()))
  with check (organization_id = (select app.org_id()) and user_id = (select app.user_id()));

-- Bounded clean-up the worker runs once an hour. It needs no tenant context and returns only counts.
create function apply_retention() returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare payloads int; old_reports int; keys int; answers_removed int; states int;
begin
  delete from import_payloads p using imports i where i.id = p.import_id and i.created_at < now() - interval '90 days' and i.state <> 'staged';
  get diagnostics payloads = row_count;
  delete from reports where expires_at < now();
  get diagnostics old_reports = row_count;
  delete from request_keys where created_at < now() - interval '2 days';
  get diagnostics keys = row_count;
  update observations set answer = null where observed_at < now() - interval '180 days' and answer is not null;
  get diagnostics answers_removed = row_count;
  delete from oauth_states where expires_at < now();
  get diagnostics states = row_count;
  return jsonb_build_object('payloads', payloads, 'reports', old_reports, 'requestKeys', keys, 'answers', answers_removed, 'oauthStates', states);
end $$;

-- After restoring a backup, an operator passes the tombstones saved from the newer database.
create function reapply_deletions(deleted uuid[]) returns int
language plpgsql set search_path = app, pg_temp as $$
declare removed int;
begin
  insert into deletion_tombstones (project_id, organization_id, requested_by, requested_at)
  select id, organization_id, 'restore', now() from projects where id = any (deleted) on conflict do nothing;
  delete from projects where id = any (deleted);
  get diagnostics removed = row_count;
  return removed;
end $$;

-- Used before a Better Auth identity is deleted.
create function forget_member() returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare org uuid;
begin
  if app.user_id() is null then raise insufficient_privilege using message = 'verified identity required'; end if;
  for org in select organization_id from memberships where user_id = app.user_id() and status = 'active' order by 1 loop
    perform from organizations where id = org for update;
    if not exists (select from memberships where organization_id = org and role = 'owner' and status = 'active' and user_id <> app.user_id()) then
      raise exception using errcode = 'SAK02', message = 'an organisation needs at least one owner';
    end if;
  end loop;
  update memberships set status = 'removed', email = 'deleted', updated_at = now() where user_id = app.user_id();
end $$;

-- Optional model wording. One attempt only, so a paid request is never repeated automatically.
create function request_explanation(recommendation uuid, wanted_transport text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare r recommendations; m provider_modes;
begin
  if not app.can('editor') then raise insufficient_privilege using message = 'editor role required'; end if;
  select * into r from recommendations where id = recommendation and organization_id = app.org_id();
  if r.id is null then raise no_data_found using message = 'recommendation not found'; end if;
  select * into m from provider_modes where provider = 'anthropic' and mode = 'explanation';
  if wanted_transport <> 'fixture' then
    if not (m.state = 'approved' and m.may_collect and m.may_store and m.may_display and m.max_cost_micros is not null and m.expires_on >= current_date) then
      raise exception using errcode = 'SAK14', message = 'this provider mode is not approved for live use';
    end if;
    perform app.reserve_usage(r.organization_id, r.project_id, 'provider_cost_micros', r.id::text, m.max_cost_micros);
  end if;
  insert into jobs (organization_id, project_id, kind, dedupe_key, payload, created_by, max_attempts)
  values (r.organization_id, r.project_id, 'explain', r.id::text, jsonb_build_object('recommendationId', r.id, 'transport', wanted_transport), app.user_id(), 1);
end $$;
grant execute on function request_explanation to web_app;

revoke execute on function request_explanation from public;
revoke execute on function apply_retention, reapply_deletions, forget_member from public;
grant execute on function apply_retention to worker;
grant execute on function forget_member to web_app;
