-- Fixes from the phase-by-phase review of 26 December 2026.

-- Outcomes ------------------------------------------------------------------------------------------

-- Finds the window to compare a follow-up with. Two windows that touch leave no day for the publication between
-- them, so the window that was reviewed is used when the follow-up's own earlier window is too late.
create function outcome_baseline(publication uuid, follow_up uuid) returns table (import_id uuid, period text)
language sql stable set search_path = app, pg_temp as $$
  select b.id, b.period
  from publications p
  join reviews r on r.id = p.review_id
  join imports i on i.id = r.import_id
  join imports f on f.id = follow_up and f.site_id = p.site_id and f.source in ('gsc_csv', 'gsc_api') and f.state in ('published', 'superseded')
  cross join lateral (select (p.published_at at time zone f.time_zone)::date went_live) d
  cross join lateral (
    select 1 choice, f.id, 'previous' period where f.previous_end < d.went_live
    union all
    select 2, i.id, 'current' where i.current_end < d.went_live and i.state <> 'withdrawn'
      and (i.source, i.label, i.property, i.search_type, i.grain, i.filters, i.time_zone) = (f.source, f.label, f.property, f.search_type, f.grain, f.filters, f.time_zone)
      and i.current_end - i.current_start = f.current_end - f.current_start
      -- Whole weeks hold every weekday equally often. Other lengths must start on the same weekday.
      and ((f.current_end - f.current_start + 1) % 7 = 0 or extract(isodow from i.current_start) = extract(isodow from f.current_start))
  ) b
  where p.id = publication and f.current_start > d.went_live
  order by b.choice limit 1
$$;

create or replace function outcome_window_follows_publication() returns trigger language plpgsql set search_path = app, pg_temp as $$
begin
  if new.follow_up_import_id is not null and not exists (select from app.outcome_baseline(new.publication_id, new.follow_up_import_id)) then
    raise exception using errcode = 'SAK08', message = 'the follow-up needs a comparable window before the publication date and one after it';
  end if;
  return new;
end $$;

-- Imports -------------------------------------------------------------------------------------------

alter table imports drop constraint imports_state_check;
alter table imports add constraint imports_state_check check (state in ('staged', 'published', 'superseded', 'failed', 'withdrawn'));

-- Takes a wrong import out of use. Its rows and reviews stay readable, and the revision it replaced comes back.
create function withdraw_import(import uuid) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare taken imports;
begin
  if not app.can('editor') then raise insufficient_privilege using message = 'editor role required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(site_id::text, 1)), pg_advisory_xact_lock(hashtextextended(site_id::text || fingerprint, 0))
  from imports where id = import and organization_id = app.org_id();
  update imports set state = 'withdrawn' where id = import and organization_id = app.org_id() and state = 'published' returning * into taken;
  if taken.id is null then raise no_data_found using message = 'import not in use'; end if;
  update imports set state = 'published' where id = (
    select o.id from imports o where o.organization_id = taken.organization_id and o.site_id = taken.site_id and o.fingerprint = taken.fingerprint
      and o.state = 'superseded' and not exists (select from imports s where s.site_id = o.site_id and s.fingerprint = o.fingerprint
        and s.input_sha256 = o.input_sha256 and s.state in ('staged', 'published'))
    order by o.revision desc limit 1);
  perform app.audit('import.withdraw', import::text, '{}', taken.project_id);
end $$;

-- Suggestions and reports ----------------------------------------------------------------------------

-- A suggestion whose facts changed is retired, not edited, so reports and decisions keep what they were based on.
alter table recommendations add column retired_at timestamptz;
alter table recommendations drop constraint recommendations_import_id_page_rule_rule_version_key;
create unique index one_current_suggestion on recommendations (import_id, page) where retired_at is null;
create policy web_update on recommendations for update to web_app
  using (organization_id = (select app.org_id()) and (select app.can('editor'))) with check (organization_id = (select app.org_id()));
grant update (retired_at) on recommendations to web_app;

-- It was taken before storage as jsonb, which reorders keys, so no reader could ever check it.
alter table reports drop column body_sha256;

-- Google connections ----------------------------------------------------------------------------------

alter table connections add column property_selected_at timestamptz;

create or replace function select_property(connection uuid, wanted text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare c connections; choice jsonb;
begin
  if not app.can('owner') then raise insufficient_privilege using message = 'owner role required'; end if;
  -- The connection is locked before its jobs, in the same order as a disconnect and the end of a sync.
  select * into c from connections where id = connection and organization_id = app.org_id() and state in ('choose_property', 'active') for update;
  select p into choice from jsonb_array_elements(c.available_properties) p where p->>'id' = wanted;
  -- Only a property that Google listed for this connection can be chosen.
  if choice is null then raise no_data_found using message = 'property not available'; end if;
  update connections set property = wanted, property_name = choice->>'name', property_time_zone = choice->>'timeZone', state = 'active',
    last_synced_at = case when c.property = wanted then last_synced_at end,
    property_selected_at = case when c.property = wanted and c.state = 'active' then property_selected_at else clock_timestamp() end
  where id = c.id;
  if c.property is distinct from wanted then
    update jobs set status = 'cancelled', finished_at = now(), lease_expires_at = null
    where connection_id = c.id and organization_id = c.organization_id and kind = 'google_sync' and status in ('queued', 'running');
  end if;
  perform app.audit('connection.select_property', connection::text, jsonb_build_object('property', wanted), c.project_id);
end $$;

create or replace function queue_due_syncs() returns int
language plpgsql security definer set search_path = app, pg_temp as $$
declare queued int;
begin
  insert into jobs (organization_id, project_id, kind, dedupe_key, connection_id, connection_generation, created_by)
  select c.organization_id, c.project_id, 'google_sync', c.id::text, c.id, c.generation, 'schedule'
  from connections c join projects p on p.organization_id = c.organization_id and p.id = c.project_id
  where c.state = 'active' and p.archived_at is null
    and (c.last_synced_at is null or c.last_synced_at < now() - interval '7 days')
    -- A sync that failed or was cancelled today is left for a person, or for tomorrow. Syncs of an earlier property do not count.
    and not exists (select from jobs j where j.connection_id = c.id and j.kind = 'google_sync'
      and j.created_at > greatest(now() - interval '1 day', c.property_selected_at))
  on conflict do nothing;
  get diagnostics queued = row_count;
  return queued;
end $$;

-- Organisation locks ----------------------------------------------------------------------------------

-- Any insert that points at an organisation holds a share lock on its row. FOR UPDATE waits for that lock, so two
-- people who each insert and then reserve usage would wait for each other. NO KEY UPDATE still allows one at a time.
do $$
declare f regproc;
begin
  foreach f in array array['reserve_usage', 'enforce_project_limit', 'dispatch_spend']::regproc[] loop
    execute replace(pg_get_functiondef(f), 'for update', 'for no key update');
  end loop;
end $$;

create or replace function change_member(target text, new_role text, new_status text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare org uuid;
begin
  -- Locking the organisation row serialises every membership change in it.
  select id into org from organizations where id = app.org_id() for no key update;
  if org is null then raise insufficient_privilege using message = 'no active membership'; end if;
  -- Read the role again after the lock: a concurrent change may have removed it. Members may remove themselves.
  if not app.can('owner') and not (app.can('viewer') and target = app.user_id() and new_status = 'removed') then
    raise insufficient_privilege using message = 'owner role required';
  end if;
  -- Only an invitation brings back a person who was removed or who deleted their account.
  update memberships set status = new_status, updated_at = now(),
    role = case when new_status = 'removed' then role else new_role end
  where organization_id = org and user_id = target and status = 'active';
  if not found then raise no_data_found using message = 'member not found'; end if;
  if not exists (select from memberships where organization_id = org and role = 'owner' and status = 'active') then
    raise exception using errcode = 'SAK02', message = 'an organisation needs at least one owner';
  end if;
  insert into audit_log (organization_id, actor, action, resource, detail)
  values (org, app.user_id(), 'member.change', target, jsonb_build_object('role', new_role, 'status', new_status));
end $$;

-- Deletion --------------------------------------------------------------------------------------------

-- Kept outside the deleted rows on purpose, like the project tombstones, so a restored backup can be corrected.
create table identity_tombstones (
  kind text not null check (kind in ('account', 'organization')),
  id text not null,
  deleted_at timestamptz not null default now(),
  primary key (kind, id)
);
alter table identity_tombstones enable row level security;

create function delete_organization() returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare org uuid;
begin
  select id into org from organizations where id = app.org_id() for update;
  if org is null or not app.can('owner') then raise insufficient_privilege using message = 'owner role required'; end if;
  if exists (select from projects where organization_id = org) then
    raise exception using errcode = 'SAK15', message = 'delete the projects first';
  end if;
  insert into identity_tombstones (kind, id) values ('organization', org::text) on conflict do nothing;
  delete from organizations where id = org;
end $$;

-- Running work loses its lease, and the job triggers close its reservations. A second request is allowed only
-- when the first one gave up.
create or replace function request_project_deletion(project uuid) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if not app.can('owner') then raise insufficient_privilege using message = 'owner role required'; end if;
  update projects p set deletion_requested_at = now(), archived_at = coalesce(archived_at, now())
  where organization_id = app.org_id() and id = project and (deletion_requested_at is null
    or not exists (select from jobs j where j.project_id = p.id and j.kind = 'delete_project' and j.status in ('queued', 'running')));
  if not found then raise no_data_found using message = 'project not found'; end if;
  update jobs set status = 'cancelled', finished_at = now(), lease_expires_at = null
  where organization_id = app.org_id() and project_id = project and status in ('queued', 'running');
  insert into jobs (organization_id, project_id, kind, dedupe_key, created_by, max_attempts)
  values (app.org_id(), project, 'delete_project', 'delete', app.user_id(), 20);
  perform app.audit('project.delete', project::text, '{}', project);
end $$;

-- Also removes the address from invitations and ends Google access that this person gave.
create or replace function forget_member() returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare org uuid;
begin
  if app.user_id() is null then raise insufficient_privilege using message = 'verified identity required'; end if;
  for org in select organization_id from memberships where user_id = app.user_id() and status = 'active' order by 1 loop
    perform from organizations where id = org for no key update;
    if not exists (select from memberships where organization_id = org and role = 'owner' and status = 'active' and user_id <> app.user_id()) then
      raise exception using errcode = 'SAK02', message = 'an organisation needs at least one owner';
    end if;
  end loop;
  update memberships set status = 'removed', email = 'deleted', updated_at = now() where user_id = app.user_id();
  delete from invitations where email = app.user_email();
  update audit_log set resource = 'deleted' where action = 'invitation.create' and resource = app.user_email();
  update connections set state = 'disconnected', generation = generation + 1, available_properties = '[]'
  where connected_by = app.user_id() and state <> 'disconnected';
  delete from connection_credentials k using connections c where c.id = k.connection_id and c.connected_by = app.user_id();
  update jobs j set status = 'cancelled', finished_at = now(), lease_expires_at = null
  from connections c where c.id = j.connection_id and c.connected_by = app.user_id() and j.status in ('queued', 'running');
  insert into identity_tombstones (kind, id) values ('account', app.user_id()) on conflict do nothing;
end $$;

-- After a restore, for accounts and organisations that were deleted since the backup. The operator also deletes
-- the same accounts from auth."user".
create function reapply_identity_deletions(accounts text[], deleted_organizations uuid[]) returns void
language plpgsql set search_path = app, pg_temp as $$
begin
  insert into identity_tombstones (kind, id) select 'account', unnest(accounts) union select 'organization', unnest(deleted_organizations)::text on conflict do nothing;
  delete from organizations where id = any (deleted_organizations);
  delete from invitations i using memberships m where m.user_id = any (accounts) and i.email = m.email;
  update audit_log a set resource = 'deleted' from memberships m where a.action = 'invitation.create' and m.user_id = any (accounts) and a.resource = m.email;
  update memberships set status = 'removed', email = 'deleted', updated_at = now() where user_id = any (accounts);
  delete from connection_credentials k using connections c where c.id = k.connection_id and c.connected_by = any (accounts);
  update connections set state = 'disconnected', generation = generation + 1, available_properties = '[]' where connected_by = any (accounts);
end $$;

-- Billing ---------------------------------------------------------------------------------------------

-- A plan ends by itself when no later event extends it, so one lost cancellation cannot give it away for ever.
alter table subscriptions add column paid_through timestamptz;

create or replace function entitlements(org uuid) returns plans language sql stable security definer set search_path = app, pg_temp
as $$
  select p.* from plans p where p.code = coalesce(
    -- Three days cover a late event.
    (select plan from subscriptions where organization_id = org and status <> 'cancelled' and paid_through + interval '3 days' > now()), 'trial')
$$;

drop function apply_billing_event(text, uuid, text, text, text, timestamptz, bytea);
create function apply_billing_event(event_id text, org uuid, event_kind text, new_plan text, new_status text, happened timestamptz, paid timestamptz, body bytea) returns text
language plpgsql security definer set search_path = app, pg_temp as $$
declare known billing_events; is_newer boolean;
begin
  perform from organizations where id = org for no key update;
  if not found then raise no_data_found using message = 'unknown organisation'; end if;
  select * into known from billing_events where external_id = event_id;
  if found then
    if known.body_sha256 <> sha256(body) then raise exception using errcode = 'SAK05', message = 'event id reused with different content'; end if;
    return 'duplicate';
  end if;
  -- Of two events in the same instant, the cancellation wins in either order.
  is_newer := not exists (select from subscriptions where organization_id = org
    and (last_event_at > happened or (last_event_at = happened and new_status <> 'cancelled')));
  insert into billing_events values (event_id, org, event_kind, happened, sha256(body), is_newer);
  if not is_newer then return 'stale'; end if;
  insert into subscriptions values (org, new_plan, new_status, happened, paid)
  on conflict (organization_id) do update set plan = excluded.plan, status = excluded.status, last_event_at = excluded.last_event_at, paid_through = excluded.paid_through;
  return 'applied';
end $$;

revoke execute on function outcome_baseline, withdraw_import, delete_organization, reapply_identity_deletions, apply_billing_event from public;
grant execute on function outcome_baseline, withdraw_import, delete_organization, apply_billing_event to web_app;

-- AI visibility -----------------------------------------------------------------------------------------

-- "not (true and null)" is null, so an approval without an end date passed the old check.
do $$
declare f regproc;
begin
  foreach f in array array['schedule_run', 'request_explanation']::regproc[] loop
    execute replace(pg_get_functiondef(f), 'm.expires_on >= current_date', 'coalesce(m.expires_on >= current_date, false)');
  end loop;
end $$;

alter table prompts drop column revision; -- Never used: a prompt is replaced, not edited.
-- Null means the provider gave sources in a way that does not show which ones the answer cites, or gave none by design.
alter table observation_brands alter column cited drop not null;

-- Metric version: visibility-2. A prompt that names a brand almost always gets that brand back, so the two kinds stay apart.
drop function run_metrics(uuid);
create function run_metrics(wanted_run uuid) returns table (
  provider text, mode text, kind text, brand_id uuid, scheduled bigint, eligible bigint, excluded bigint, failed bigint, uncertain bigint, pending bigint,
  mentions bigint, recommendations bigint, recommendation_known bigint, citations bigint, citation_known bigint)
language sql stable set search_path = app, pg_temp as $$
  select o.provider, o.mode, p.kind, b.brand_id,
    count(*), count(*) filter (where o.eligible),
    count(*) filter (where o.status = 'succeeded' and not o.eligible),
    count(*) filter (where o.status in ('failed', 'cancelled')),
    count(*) filter (where o.status = 'uncertain'),
    count(*) filter (where o.status = 'scheduled'),
    count(*) filter (where o.eligible and ob.mentioned),
    count(*) filter (where o.eligible and ob.recommended),
    count(*) filter (where o.eligible and ob.recommended is not null),
    count(*) filter (where o.eligible and ob.cited),
    count(*) filter (where o.eligible and ob.cited is not null)
  from runs r cross join unnest(r.brand_ids) b(brand_id)
  join observations o on o.run_id = r.id
  join prompts p on p.id = o.prompt_id
  left join observation_brands ob on ob.observation_id = o.id and ob.brand_id = b.brand_id
  where r.id = wanted_run group by o.provider, o.mode, p.kind, b.brand_id
$$;
revoke execute on function run_metrics from public;
grant execute on function run_metrics to web_app;
