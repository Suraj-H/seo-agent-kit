-- Fixes from the independent review of 26 December 2026: charging, cancelled imports, property changes and limits.

-- Spending counts on the day and in the month a request is sent, not when it was scheduled.
alter table usage_reservations add column dispatched_at timestamptz;

create function dispatch_spend(wanted_key text, daily_cap_micros bigint) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare org uuid := app.job_org(); r usage_reservations; this_month date := date_trunc('month', now() at time zone 'utc')::date;
begin
  perform pg_advisory_xact_lock(hashtext('sak_daily_cap'));
  perform from organizations where id = org for update;
  select * into r from usage_reservations
  where organization_id = org and meter = 'provider_cost_micros' and key = wanted_key and state = 'reserved' for update;
  if r.key is null then raise exception using errcode = 'SAK04', message = 'there is no open reservation for this request'; end if;
  if daily_cap_micros is null or r.reserved + (
      select coalesce(sum(case state when 'settled' then actual when 'released' then 0 else reserved end), 0) from usage_reservations u
      where u.meter = 'provider_cost_micros' and u.dispatched_at >= date_trunc('day', now(), 'UTC')
        and (u.organization_id, u.key) <> (org, wanted_key)) > daily_cap_micros then
    raise exception using errcode = 'SAK06', message = 'the daily platform limit is reached';
  end if;
  if r.period <> this_month and app.usage_total(org, 'provider_cost_micros') + r.reserved
      > (select provider_cost_micros_per_month from app.entitlements(org)) then
    raise exception using errcode = 'SAK06', message = 'usage limit reached';
  end if;
  update usage_reservations set dispatched_at = clock_timestamp(), period = this_month
  where organization_id = org and meter = 'provider_cost_micros' and key = wanted_key;
end $$;

create or replace function mark_dispatched(obs uuid, daily_cap_micros bigint) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if daily_cap_micros is not null then perform app.dispatch_spend(obs::text, daily_cap_micros); end if;
  update observations set dispatched_at = clock_timestamp()
  where id = obs and organization_id = app.job_org() and project_id = app.job_project() and status = 'scheduled' and dispatched_at is null;
  if not found then raise exception using errcode = 'SAK04', message = 'the observation is not ready to send'; end if;
end $$;

-- A request that left is free only when the provider clearly refused it. Every other ending keeps the reservation.
create or replace function close_observation() returns trigger
language plpgsql security definer set search_path = app, pg_temp as $$
declare obs uuid := (new.payload->>'observationId')::uuid;
begin
  if new.status = 'needs_reconciliation' or (new.error_code is distinct from 'provider_rejected'
      and exists (select from observations where id = obs and dispatched_at is not null)) then
    update observations set status = 'uncertain', exclusion = 'The provider may have accepted the request.' where id = obs and status = 'scheduled';
    update usage_reservations set state = 'uncertain' where organization_id = new.organization_id and key = obs::text and state = 'reserved';
  else
    update observations set status = case new.status when 'cancelled' then 'cancelled' else 'failed' end,
      exclusion = coalesce(new.error_code, new.status) where id = obs and status = 'scheduled';
    update usage_reservations set state = 'released', actual = 0 where organization_id = new.organization_id and key = obs::text and state = 'reserved';
  end if;
  return null;
end $$;

-- Each wording request is reserved under its own job, so a repeated request is always counted.
create or replace function request_explanation(recommendation uuid, wanted_transport text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare r recommendations; m provider_modes; new_job uuid;
begin
  if not app.can('editor') then raise insufficient_privilege using message = 'editor role required'; end if;
  select * into r from recommendations where id = recommendation and organization_id = app.org_id();
  if r.id is null then raise no_data_found using message = 'recommendation not found'; end if;
  insert into jobs (organization_id, project_id, kind, dedupe_key, payload, created_by, max_attempts)
  values (r.organization_id, r.project_id, 'explain', r.id::text, jsonb_build_object('recommendationId', r.id, 'transport', wanted_transport), app.user_id(), 1)
  returning id into new_job;
  if wanted_transport <> 'fixture' then
    select * into m from provider_modes where provider = 'anthropic' and mode = 'explanation';
    if not (m.state = 'approved' and m.may_collect and m.may_store and m.may_display and m.max_cost_micros is not null and m.expires_on >= current_date) then
      raise exception using errcode = 'SAK14', message = 'this provider mode is not approved for live use';
    end if;
    perform app.reserve_usage(r.organization_id, r.project_id, 'provider_cost_micros', new_job::text, m.max_cost_micros);
  end if;
end $$;

create function close_explanation() returns trigger
language plpgsql security definer set search_path = app, pg_temp as $$
declare refused boolean := new.status <> 'needs_reconciliation' and coalesce(new.error_code in ('provider_rejected', 'provider_unreachable'), false);
begin
  update usage_reservations set state = case when refused or dispatched_at is null then 'released' else 'uncertain' end,
    actual = case when refused or dispatched_at is null then 0 end
  where organization_id = new.organization_id and key = new.id::text and state = 'reserved';
  return null;
end $$;
create trigger close_explanation after update of status on jobs for each row
  when (new.kind = 'explain' and new.status in ('failed', 'cancelled', 'needs_reconciliation') and new.status <> old.status)
  execute function close_explanation();

-- An import whose check was cancelled or gave up is closed, so the same file can be uploaded again.
create function close_import() returns trigger
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  update imports set state = 'failed', notes = array['The check did not finish. Upload the file again.']
  where organization_id = new.organization_id and id = (new.payload->>'importId')::uuid and state = 'staged';
  return null;
end $$;
create trigger close_import after update of status on jobs for each row
  when (new.kind = 'import' and new.status in ('failed', 'cancelled') and new.status <> old.status)
  execute function close_import();

-- A sync of the earlier property must not publish, or count as a sync, after another property is chosen.
create or replace function select_property(connection uuid, wanted text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare choice jsonb; earlier text;
begin
  if not app.can('owner') then raise insufficient_privilege using message = 'owner role required'; end if;
  select p, c.property into choice, earlier from connections c, jsonb_array_elements(c.available_properties) p
  where c.id = connection and c.organization_id = app.org_id() and c.state in ('choose_property', 'active') and p->>'id' = wanted;
  -- Only a property that Google listed for this connection can be chosen.
  if choice is null then raise no_data_found using message = 'property not available'; end if;
  if earlier is distinct from wanted then
    update jobs set status = 'cancelled', finished_at = now(), lease_expires_at = null
    where connection_id = connection and organization_id = app.org_id() and kind = 'google_sync' and status in ('queued', 'running');
    update connections set last_synced_at = null where id = connection and organization_id = app.org_id();
  end if;
  update connections set property = wanted, property_name = choice->>'name', property_time_zone = choice->>'timeZone', state = 'active'
  where id = connection and organization_id = app.org_id();
  perform app.audit('connection.select_property', connection::text, jsonb_build_object('property', wanted));
end $$;

-- A property that was never synced is due at once.
create or replace function queue_due_syncs() returns int
language plpgsql security definer set search_path = app, pg_temp as $$
declare queued int;
begin
  insert into jobs (organization_id, project_id, kind, dedupe_key, connection_id, connection_generation, created_by)
  select c.organization_id, c.project_id, 'google_sync', c.id::text, c.id, c.generation, 'schedule'
  from connections c join projects p on p.organization_id = c.organization_id and p.id = c.project_id
  where c.state = 'active' and p.archived_at is null
    and (c.last_synced_at is null or c.last_synced_at < now() - interval '7 days')
    -- A sync that failed today is left for a person to look at, or for tomorrow.
    and not exists (select from jobs j where j.connection_id = c.id and j.kind = 'google_sync' and j.status <> 'cancelled'
      and j.created_at > now() - interval '1 day')
  on conflict do nothing;
  get diagnostics queued = row_count;
  return queued;
end $$;

-- Restoring an archived project takes a place in the plan, like creating one.
create trigger project_limit_on_restore before update of archived_at on projects for each row
  when (old.archived_at is not null and new.archived_at is null) execute function enforce_project_limit();

create or replace function apply_retention() returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare payloads int; old_reports int; keys int; answers_removed int; states int;
begin
  delete from import_payloads p using imports i where i.id = p.import_id and i.created_at < now() - interval '90 days' and i.state <> 'staged';
  get diagnostics payloads = row_count;
  delete from reports where expires_at < now();
  get diagnostics old_reports = row_count;
  delete from request_keys where created_at < now() - interval '2 days';
  get diagnostics keys = row_count;
  -- The quoted sentence is answer text too.
  update observation_brands b set passage = null from observations o
  where o.id = b.observation_id and o.observed_at < now() - interval '180 days' and b.passage is not null;
  update observations set answer = null where observed_at < now() - interval '180 days' and answer is not null;
  get diagnostics answers_removed = row_count;
  delete from oauth_states where expires_at < now();
  get diagnostics states = row_count;
  return jsonb_build_object('payloads', payloads, 'reports', old_reports, 'requestKeys', keys, 'answers', answers_removed, 'oauthStates', states);
end $$;

revoke execute on function dispatch_spend, close_explanation, close_import from public;
grant execute on function dispatch_spend to worker;
