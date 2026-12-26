-- Durable jobs and usage limits. The worker role reaches tenant rows only through a live lease.

create table jobs (
  organization_id uuid not null,
  project_id uuid not null,
  id uuid not null default uuidv7() unique,
  kind text not null check (kind in ('import', 'inspect_snapshot', 'google_properties', 'google_sync', 'geo_observe', 'explain', 'delete_project')),
  dedupe_key text not null check (length(dedupe_key) between 1 and 300),
  payload jsonb not null default '{}',
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'needs_reconciliation')),
  attempts int not null default 0,
  max_attempts int not null default 5 check (max_attempts between 1 and 20),
  run_after timestamptz not null default now(),
  lease_generation bigint not null default 0,
  lease_expires_at timestamptz,
  worker_id text,
  connection_id uuid,
  connection_generation int,
  error_code text,
  error_message text check (length(error_message) <= 500),
  created_by text not null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  primary key (organization_id, project_id, id),
  foreign key (organization_id, project_id) references projects on delete cascade
);
create unique index one_active_job on jobs (organization_id, project_id, kind, dedupe_key) where status in ('queued', 'running');
create index jobs_ready on jobs (run_after) where status = 'queued';
create index jobs_leased on jobs (lease_expires_at) where status = 'running';
call protect('jobs', 'editor', 'editor');
revoke insert on jobs from web_app;
grant insert (organization_id, project_id, kind, dedupe_key, payload, run_after, max_attempts, connection_id, connection_generation, created_by) on jobs to web_app;

-- Editors may cancel queued work or queue a failed job again. Nothing else about a job is editable.
create function control_job(job uuid, wanted text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if not app.can('editor') then raise insufficient_privilege using message = 'editor role required'; end if;
  if wanted = 'cancel' then
    update jobs set status = 'cancelled', finished_at = now()
    where id = job and organization_id = app.org_id() and status = 'queued' and kind <> 'delete_project';
  elsif wanted = 'retry' then
    update jobs set status = 'queued', attempts = 0, run_after = now(), finished_at = null, error_code = null, error_message = null
    where id = job and organization_id = app.org_id() and status = 'failed';
  end if;
  if not found then raise exception using errcode = 'SAK03', message = 'the job is not in a state that allows this'; end if;
end $$;

-- Worker lease ------------------------------------------------------------------------------------

create function job_context() returns jobs language sql stable security definer set search_path = app, pg_temp
as $$
  select j.* from jobs j
  where j.id = nullif(current_setting('app.job_id', true), '')::uuid
    and j.lease_generation = nullif(current_setting('app.job_generation', true), '')::bigint
    and j.status = 'running' and j.lease_expires_at > clock_timestamp()
$$;
create function job_org() returns uuid language sql stable security definer set search_path = app, pg_temp
as $$ select (app.job_context()).organization_id $$;
create function job_project() returns uuid language sql stable security definer set search_path = app, pg_temp
as $$ select (app.job_context()).project_id $$;

create function claim_job(worker text, lease_seconds int) returns jobs
language plpgsql security definer set search_path = app, pg_temp as $$
declare picked jobs;
begin
  -- A crashed worker that used its last attempt leaves a job nobody may claim. Close it visibly.
  update jobs set status = 'failed', error_code = 'attempts_exhausted', finished_at = now(),
    error_message = 'The worker stopped before finishing and no attempts are left.'
  where status = 'running' and lease_expires_at < now() and attempts >= max_attempts;

  select j.* into picked from jobs j join projects p on p.organization_id = j.organization_id and p.id = j.project_id
  where ((j.status = 'queued' and j.run_after <= now()) or (j.status = 'running' and j.lease_expires_at < now()))
    and (j.kind = 'delete_project' or (p.archived_at is null and p.deletion_requested_at is null))
  order by j.run_after, j.id
  for update of j skip locked limit 1;
  if picked.id is null then return null; end if;

  update jobs set status = 'running', attempts = attempts + 1, worker_id = worker, lease_generation = lease_generation + 1,
    lease_expires_at = clock_timestamp() + make_interval(secs => lease_seconds)
  where id = picked.id returning * into picked;
  return picked;
end $$;

create function extend_lease(lease_seconds int) returns boolean
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  update jobs set lease_expires_at = clock_timestamp() + make_interval(secs => lease_seconds)
  where id = (app.job_context()).id;
  return found;
end $$;

-- Called in the same transaction as the results. A stale worker raises here, so its writes roll back.
create function finish_job(outcome text, code text default null, message text default null, retry_seconds int default null) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare current_job jobs;
begin
  select * into current_job from jobs
  where id = nullif(current_setting('app.job_id', true), '')::uuid for update;
  if current_job.id is null or current_job.status <> 'running'
     or current_job.lease_generation is distinct from nullif(current_setting('app.job_generation', true), '')::bigint then
    raise exception using errcode = 'SAK04', message = 'lease lost';
  end if;
  if outcome = 'retry' and current_job.attempts < current_job.max_attempts then
    update jobs set status = 'queued', run_after = now() + make_interval(secs => greatest(retry_seconds, 1)),
      lease_expires_at = null, error_code = code, error_message = left(message, 500) where id = current_job.id;
  else
    update jobs set status = case when outcome = 'retry' then 'failed' else outcome end, finished_at = now(),
      lease_expires_at = null, error_code = code, error_message = left(message, 500) where id = current_job.id;
  end if;
end $$;

create function purge_project() returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare j jobs := app.job_context();
begin
  if j.kind is distinct from 'delete_project' then raise insufficient_privilege using message = 'not a deletion job'; end if;
  insert into deletion_tombstones (project_id, organization_id, requested_by, requested_at)
  values (j.project_id, j.organization_id, j.created_by, j.created_at) on conflict do nothing;
  insert into audit_log (organization_id, project_id, actor, action, resource)
  values (j.organization_id, j.project_id, 'worker', 'project.purged', j.project_id::text);
  delete from projects where organization_id = j.organization_id and id = j.project_id;
end $$;

create function request_project_deletion(project uuid) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if not app.can('owner') then raise insufficient_privilege using message = 'owner role required'; end if;
  update projects set deletion_requested_at = now(), archived_at = coalesce(archived_at, now())
  where organization_id = app.org_id() and id = project and deletion_requested_at is null;
  if not found then raise no_data_found using message = 'project not found'; end if;
  update jobs set status = 'cancelled', finished_at = now()
  where organization_id = app.org_id() and project_id = project and status = 'queued';
  insert into jobs (organization_id, project_id, kind, dedupe_key, created_by, max_attempts)
  values (app.org_id(), project, 'delete_project', 'delete', app.user_id(), 20);
  perform app.audit('project.delete', project::text, '{}', project);
end $$;

-- Usage ---------------------------------------------------------------------------------------------

create table plans (
  code text primary key,
  name text not null,
  max_projects int not null,
  observations_per_month bigint not null,
  provider_cost_micros_per_month bigint not null
);
insert into plans values
  ('trial', 'Trial', 2, 100, 0),
  ('team', 'Team', 10, 5000, 50000000);
grant select on plans to web_app;

create table subscriptions (
  organization_id uuid primary key references organizations on delete cascade,
  plan text not null references plans,
  status text not null check (status in ('active', 'past_due', 'cancelled')),
  last_event_at timestamptz not null
);
call protect('subscriptions');

create table billing_events (
  external_id text primary key,
  organization_id uuid not null references organizations on delete cascade,
  kind text not null,
  occurred_at timestamptz not null,
  body_sha256 bytea not null,
  applied boolean not null,
  received_at timestamptz not null default now()
);
alter table billing_events enable row level security;

create function entitlements(org uuid) returns plans language sql stable security definer set search_path = app, pg_temp
as $$
  select p.* from plans p where p.code = coalesce(
    (select plan from subscriptions where organization_id = org and status <> 'cancelled'), 'trial')
$$;
create function my_entitlements() returns plans language sql stable security definer set search_path = app, pg_temp
as $$ select e.* from app.entitlements(app.org_id()) e where app.org_id() is not null $$;

-- Late and repeated events are recorded but never move the subscription backwards.
create function apply_billing_event(event_id text, org uuid, event_kind text, new_plan text, new_status text, happened timestamptz, body bytea) returns text
language plpgsql security definer set search_path = app, pg_temp as $$
declare known billing_events; is_newer boolean;
begin
  perform from organizations where id = org for update;
  if not found then raise no_data_found using message = 'unknown organisation'; end if;
  select * into known from billing_events where external_id = event_id;
  if found then
    if known.body_sha256 <> sha256(body) then raise exception using errcode = 'SAK05', message = 'event id reused with different content'; end if;
    return 'duplicate';
  end if;
  is_newer := not exists (select from subscriptions where organization_id = org and last_event_at >= happened);
  insert into billing_events values (event_id, org, event_kind, happened, sha256(body), is_newer);
  if not is_newer then return 'stale'; end if;
  insert into subscriptions values (org, new_plan, new_status, happened)
  on conflict (organization_id) do update set plan = excluded.plan, status = excluded.status, last_event_at = excluded.last_event_at;
  return 'applied';
end $$;

create table usage_reservations (
  organization_id uuid not null references organizations on delete cascade,
  key text not null,
  project_id uuid,
  meter text not null check (meter in ('observations', 'provider_cost_micros')),
  period date not null,
  reserved bigint not null check (reserved >= 0),
  actual bigint check (actual >= 0),
  state text not null default 'reserved' check (state in ('reserved', 'settled', 'released', 'uncertain')),
  created_at timestamptz not null default now(),
  primary key (organization_id, meter, key)
);
create index usage_by_period on usage_reservations (organization_id, meter, period);
call protect('usage_reservations');

-- Uncertain charges keep their full reservation until someone reconciles them.
create function usage_total(org uuid, wanted_meter text) returns bigint language sql stable security definer set search_path = app, pg_temp
as $$
  select coalesce(sum(case state when 'settled' then actual when 'released' then 0 else reserved end), 0)::bigint
  from usage_reservations
  where organization_id = org and meter = wanted_meter and period = date_trunc('month', now() at time zone 'utc')::date
$$;

create function reserve_usage(org uuid, project uuid, wanted_meter text, wanted_key text, amount bigint) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare allowed bigint;
begin
  perform from organizations where id = org for update;
  if exists (select from usage_reservations where organization_id = org and meter = wanted_meter and key = wanted_key) then return; end if;
  select case wanted_meter when 'observations' then observations_per_month else provider_cost_micros_per_month end
    into allowed from app.entitlements(org);
  if app.usage_total(org, wanted_meter) + amount > allowed then
    raise exception using errcode = 'SAK06', message = 'usage limit reached';
  end if;
  insert into usage_reservations (organization_id, project_id, meter, key, period, reserved)
  values (org, project, wanted_meter, wanted_key, date_trunc('month', now() at time zone 'utc')::date, amount);
end $$;

-- The worker settles only reservations that belong to its own job's organisation.
create function settle_usage(wanted_meter text, wanted_key text, new_state text, used bigint default null) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  update usage_reservations set state = new_state, actual = case when new_state = 'settled' then coalesce(used, reserved) else used end
  where organization_id = app.job_org() and meter = wanted_meter and key = wanted_key and state in ('reserved', 'uncertain');
end $$;

create function my_usage() returns table (meter text, used bigint, allowed bigint)
language sql stable security definer set search_path = app, pg_temp as $$
  select 'observations', app.usage_total(app.org_id(), 'observations'), e.observations_per_month from app.my_entitlements() e where e.code is not null
  union all
  select 'provider_cost_micros', app.usage_total(app.org_id(), 'provider_cost_micros'), e.provider_cost_micros_per_month from app.my_entitlements() e where e.code is not null
$$;

-- Project creation takes the plan limit under the same organisation lock.
create function enforce_project_limit() returns trigger
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  perform from organizations where id = new.organization_id for update;
  if (select count(*) from projects where organization_id = new.organization_id and archived_at is null)
     >= (select max_projects from app.entitlements(new.organization_id)) then
    raise exception using errcode = 'SAK06', message = 'project limit reached';
  end if;
  return new;
end $$;
create trigger project_limit before insert on projects for each row execute function enforce_project_limit();

create procedure worker_access(tbl regclass, privileges text)
language plpgsql set search_path = app, pg_temp as $$
begin
  execute format('grant %s on %s to worker', privileges, tbl);
  execute format('create policy worker_rows on %s to worker using (organization_id = (select app.job_org()) and project_id = (select app.job_project())) with check (organization_id = (select app.job_org()) and project_id = (select app.job_project()))', tbl);
end $$;

revoke execute on all functions in schema app from public;
revoke execute on all procedures in schema app from public;
grant execute on function control_job, request_project_deletion, my_entitlements, my_usage, apply_billing_event to web_app;
grant execute on function job_org, job_project, claim_job, extend_lease, finish_job, purge_project, settle_usage to worker;
call worker_access('sites', 'select');
