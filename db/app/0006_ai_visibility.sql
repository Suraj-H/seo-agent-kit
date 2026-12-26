-- Prompts, brands, experiments and observations for AI answer platforms.

-- Platform-wide permission register. It changes only through a reviewed migration.
create table provider_modes (
  provider text not null check (provider in ('openai', 'anthropic', 'google', 'perplexity')),
  mode text not null,
  title text not null,
  state text not null default 'pending' check (state in ('pending', 'approved', 'disabled')),
  may_collect boolean not null default false,
  may_store boolean not null default false,
  may_analyse boolean not null default false,
  may_display boolean not null default false,
  may_export boolean not null default false,
  max_cost_micros bigint,
  expires_on date,
  reason text not null,
  terms_url text not null,
  primary key (provider, mode)
);
insert into provider_modes (provider, mode, title, state, reason, terms_url) values
  ('openai', 'responses_web_search', 'OpenAI Responses with web search', 'pending', 'Terms, account and cost limit are not reviewed.', 'https://developers.openai.com/api/docs/guides/tools-web-search'),
  ('anthropic', 'messages_web_search', 'Claude with web search', 'pending', 'Terms, account and cost limit are not reviewed.', 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool'),
  ('anthropic', 'explanation', 'Claude wording for recommendations', 'pending', 'Terms, account and cost limit are not reviewed.', 'https://www.anthropic.com/legal/commercial-terms'),
  ('google', 'gemini_direct', 'Gemini without search', 'pending', 'Terms, account and cost limit are not reviewed.', 'https://ai.google.dev/gemini-api/terms'),
  ('google', 'gemini_grounded', 'Gemini with Google Search grounding', 'disabled', 'Grounding terms restrict storing and analysing results. Disabled until written permission exists.', 'https://ai.google.dev/gemini-api/terms'),
  ('perplexity', 'agent_api', 'Perplexity Agent API', 'pending', 'Terms, account and cost limit are not reviewed.', 'https://docs.perplexity.ai/docs/agent-api/migrate-from-sonar/overview');
grant select on provider_modes to web_app, worker;

create table brands (
  organization_id uuid not null,
  project_id uuid not null,
  id uuid not null default uuidv7() unique,
  name short_text not null,
  aliases text[] not null default '{}' check (cardinality(aliases) <= 20),
  -- Text that contains the name but means something else, such as a namesake company.
  not_this text[] not null default '{}' check (cardinality(not_this) <= 20),
  domains text[] not null default '{}' check (cardinality(domains) <= 20),
  is_own boolean not null,
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  primary key (organization_id, project_id, id),
  foreign key (organization_id, project_id) references projects on delete cascade
);
create unique index one_active_brand_name on brands (organization_id, project_id, lower(name)) where retired_at is null;
call protect('brands', 'editor', 'editor');
grant update (retired_at) on brands to web_app;
call worker_access('brands', 'select');

create table prompts (
  organization_id uuid not null,
  project_id uuid not null,
  id uuid not null default uuidv7() unique,
  text text not null check (length(btrim(text)) between 3 and 2000),
  kind text not null check (kind in ('neutral', 'branded')),
  revision int not null default 1,
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  primary key (organization_id, project_id, id),
  foreign key (organization_id, project_id) references projects on delete cascade
);
call protect('prompts', 'editor', 'editor');
grant update (retired_at) on prompts to web_app;
call worker_access('prompts', 'select');

-- One run freezes its prompts, brands, providers and locale. Two runs with the same cohort are comparable.
create table runs (
  organization_id uuid not null,
  project_id uuid not null,
  id uuid not null default uuidv7() unique,
  transport text not null check (transport in ('fixture', 'live')),
  fixture_set text,
  locale text not null check (locale ~ '^[a-z]{2}-[A-Z]{2}$'),
  brand_ids uuid[] not null check (cardinality(brand_ids) between 1 and 20),
  prompt_ids uuid[] not null check (cardinality(prompt_ids) between 1 and 50),
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (organization_id, project_id, id),
  foreign key (organization_id, project_id) references projects on delete cascade,
  check ((transport = 'fixture') = (fixture_set is not null))
);
call protect('runs');
call worker_access('runs', 'select');

create table observations (
  organization_id uuid not null,
  project_id uuid not null,
  id uuid not null default uuidv7() unique,
  run_id uuid not null,
  prompt_id uuid not null,
  provider text not null,
  mode text not null,
  requested_model text not null,
  actual_model text,
  status text not null default 'scheduled' check (status in ('scheduled', 'succeeded', 'failed', 'uncertain', 'cancelled')),
  -- Request success and search success are separate facts.
  search_status text check (search_status in ('completed', 'not_run', 'failed')),
  eligible boolean not null default false,
  exclusion text,
  answer text check (length(answer) <= 200000),
  usage jsonb,
  cost_micros bigint,
  provider_request_id text,
  extraction_version text,
  -- Committed before the request leaves. If it is set and there is no result, the request may have been charged.
  dispatched_at timestamptz,
  observed_at timestamptz,
  primary key (organization_id, project_id, id),
  unique (run_id, prompt_id, provider, mode),
  foreign key (organization_id, project_id, run_id) references runs on delete cascade,
  foreign key (organization_id, project_id, prompt_id) references prompts on delete cascade,
  foreign key (provider, mode) references provider_modes,
  check (eligible = (exclusion is null and status = 'succeeded'))
);
call protect('observations');
call worker_access('observations', 'select, update');

create table observation_brands (
  organization_id uuid not null,
  project_id uuid not null,
  observation_id uuid not null,
  brand_id uuid not null,
  mentioned boolean not null,
  -- Null means the rules could not tell. It is not counted as "not recommended".
  recommended boolean,
  cited boolean not null,
  passage text,
  primary key (observation_id, brand_id),
  foreign key (organization_id, project_id, observation_id) references observations on delete cascade,
  foreign key (organization_id, project_id, brand_id) references brands on delete cascade
);
call protect('observation_brands');
call worker_access('observation_brands', 'select, insert');

create table observation_sources (
  organization_id uuid not null,
  project_id uuid not null,
  observation_id uuid not null,
  position int not null,
  url text not null check (length(url) <= 4000),
  title text,
  domain text not null,
  kind text not null check (kind in ('retrieved', 'cited')),
  primary key (observation_id, kind, position),
  foreign key (organization_id, project_id, observation_id) references observations on delete cascade
);
call protect('observation_sources');
call worker_access('observation_sources', 'select, insert');

-- Creates the run, its observations, usage reservations and jobs in one transaction, or nothing at all.
create function schedule_run(project uuid, wanted_transport text, wanted_fixture text, wanted_locale text,
  wanted_prompts uuid[], wanted_brands uuid[], targets jsonb) returns uuid
language plpgsql security definer set search_path = app, pg_temp as $$
declare org uuid := app.org_id(); new_run uuid; target jsonb; m provider_modes; prompt uuid; obs uuid;
begin
  if not app.can('editor') then raise insufficient_privilege using message = 'editor role required'; end if;
  if exists (select from projects where organization_id = org and id = project and archived_at is not null) then
    raise exception using errcode = 'SAK13', message = 'the project is archived';
  end if;
  if (select count(*) from brands where organization_id = org and project_id = project and id = any (wanted_brands) and retired_at is null) <> cardinality(wanted_brands)
     or (select count(*) from prompts where organization_id = org and project_id = project and id = any (wanted_prompts) and retired_at is null) <> cardinality(wanted_prompts) then
    raise no_data_found using message = 'unknown prompt or brand';
  end if;
  insert into runs (organization_id, project_id, transport, fixture_set, locale, prompt_ids, brand_ids, created_by)
  values (org, project, wanted_transport, wanted_fixture, wanted_locale,
    (select array_agg(x order by x) from unnest(wanted_prompts) x), (select array_agg(x order by x) from unnest(wanted_brands) x), app.user_id())
  returning id into new_run;
  for target in select * from jsonb_array_elements(targets) loop
    select * into m from provider_modes where provider = target->>'provider' and mode = target->>'mode';
    if m.provider is null or m.state = 'disabled' or m.mode = 'explanation' then
      raise exception using errcode = 'SAK14', message = 'this provider mode is disabled';
    end if;
    if wanted_transport = 'live' and not (m.state = 'approved' and m.may_collect and m.may_store and m.may_analyse and m.may_display
        and m.max_cost_micros is not null and m.expires_on >= current_date) then
      raise exception using errcode = 'SAK14', message = 'this provider mode is not approved for live use';
    end if;
    foreach prompt in array wanted_prompts loop
      insert into observations (organization_id, project_id, run_id, prompt_id, provider, mode, requested_model)
      values (org, project, new_run, prompt, m.provider, m.mode, target->>'model') returning id into obs;
      perform app.reserve_usage(org, project, 'observations', obs::text, 1);
      if wanted_transport = 'live' then
        perform app.reserve_usage(org, project, 'provider_cost_micros', obs::text, m.max_cost_micros);
      end if;
      insert into jobs (organization_id, project_id, kind, dedupe_key, payload, created_by, max_attempts)
      values (org, project, 'geo_observe', obs::text, jsonb_build_object('observationId', obs), app.user_id(), 3);
    end loop;
  end loop;
  perform app.audit('run.schedule', new_run::text, jsonb_build_object('transport', wanted_transport), project);
  return new_run;
end $$;

-- A job that ends without a result also closes its observation and gives its reservation back.
-- An unclear outcome keeps the reservation, because the provider may have charged for it.
create function close_observation() returns trigger
language plpgsql security definer set search_path = app, pg_temp as $$
declare obs uuid := (new.payload->>'observationId')::uuid;
begin
  if new.status = 'needs_reconciliation' or (new.error_code = 'attempts_exhausted'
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
create trigger close_observation after update of status on jobs for each row
  when (new.kind = 'geo_observe' and new.status in ('failed', 'cancelled', 'needs_reconciliation') and new.status <> old.status)
  execute function close_observation();

-- A retried observation job cannot reuse a closed observation, so only unrelated job kinds may be retried.
create or replace function control_job(job uuid, wanted text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if not app.can('editor') then raise insufficient_privilege using message = 'editor role required'; end if;
  if wanted = 'cancel' then
    update jobs set status = 'cancelled', finished_at = now()
    where id = job and organization_id = app.org_id() and status = 'queued' and kind <> 'delete_project';
  elsif wanted = 'retry' then
    update jobs j set status = 'queued', attempts = 0, run_after = now(), finished_at = null, error_code = null, error_message = null
    where j.id = job and j.organization_id = app.org_id() and j.status = 'failed' and j.kind not in ('geo_observe', 'explain', 'import')
      and (j.connection_id is null or exists (select from connections c where c.id = j.connection_id and c.generation = j.connection_generation));
  end if;
  if not found then raise exception using errcode = 'SAK03', message = 'the job is not in a state that allows this'; end if;
end $$;

-- Metric version: visibility-1. Eligible answers only. Null when there is nothing to divide by.
create function run_metrics(wanted_run uuid) returns table (
  provider text, mode text, brand_id uuid, scheduled bigint, eligible bigint, excluded bigint, failed bigint, uncertain bigint, pending bigint,
  mentions bigint, recommendations bigint, recommendation_known bigint, citations bigint)
language sql stable set search_path = app, pg_temp as $$
  select o.provider, o.mode, b.brand_id,
    count(*), count(*) filter (where o.eligible),
    count(*) filter (where o.status = 'succeeded' and not o.eligible),
    count(*) filter (where o.status in ('failed', 'cancelled')),
    count(*) filter (where o.status = 'uncertain'),
    count(*) filter (where o.status = 'scheduled'),
    count(*) filter (where o.eligible and ob.mentioned),
    count(*) filter (where o.eligible and ob.recommended),
    count(*) filter (where o.eligible and ob.recommended is not null),
    count(*) filter (where o.eligible and ob.cited)
  from runs r cross join unnest(r.brand_ids) b(brand_id)
  join observations o on o.run_id = r.id
  left join observation_brands ob on ob.observation_id = o.id and ob.brand_id = b.brand_id
  where r.id = wanted_run group by o.provider, o.mode, b.brand_id
$$;

-- Records that a request is about to leave, and applies the platform-wide daily limit for paid calls.
create function mark_dispatched(obs uuid, daily_cap_micros bigint) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if daily_cap_micros is not null then
    perform pg_advisory_xact_lock(hashtext('sak_daily_cap'));
    if (select coalesce(sum(case state when 'settled' then actual when 'released' then 0 else reserved end), 0)
        from usage_reservations u where u.meter = 'provider_cost_micros' and u.created_at >= date_trunc('day', now(), 'UTC')) > daily_cap_micros then
      raise exception using errcode = 'SAK06', message = 'the daily platform limit is reached';
    end if;
  end if;
  update observations set dispatched_at = clock_timestamp()
  where id = obs and organization_id = app.job_org() and project_id = app.job_project() and status = 'scheduled' and dispatched_at is null;
  if not found then raise exception using errcode = 'SAK04', message = 'the observation is not ready to send'; end if;
end $$;

revoke execute on function mark_dispatched, schedule_run, close_observation, run_metrics from public;
grant execute on function schedule_run, run_metrics to web_app;
grant execute on function mark_dispatched to worker;
