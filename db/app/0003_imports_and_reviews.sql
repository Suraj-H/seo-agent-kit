-- Versioned source data, the one comparison query, and the page review workflow.

create table imports (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  id uuid not null default uuidv7() unique,
  source text not null check (source in ('gsc_csv', 'gsc_api', 'ga4_api')),
  label text not null check (label in ('SYNTHETIC', 'AUTHORISED')),
  property short_text not null,
  search_type text not null,
  grain text not null,
  filters text not null check (length(filters) <= 1000),
  time_zone text not null,
  previous_start date not null, previous_end date not null,
  current_start date not null, current_end date not null,
  coverage text not null check (coverage in ('partial', 'complete')),
  exported_on date not null,
  source_revision text not null check (length(source_revision) <= 200),
  fingerprint text not null generated always as (
    md5(source || chr(31) || property || chr(31) || search_type || chr(31) || grain || chr(31) || filters || chr(31) || time_zone)
    || ':' || (previous_start - date '2000-01-01') || ':' || (previous_end - date '2000-01-01')
    || ':' || (current_start - date '2000-01-01') || ':' || (current_end - date '2000-01-01')) stored,
  input_sha256 text not null check (input_sha256 ~ '^[0-9a-f]{64}$'),
  revision int not null,
  state text not null default 'staged' check (state in ('staged', 'published', 'superseded', 'failed')),
  notes text[] not null default '{}',
  created_by text not null,
  created_at timestamptz not null default now(),
  published_at timestamptz,
  primary key (organization_id, project_id, site_id, id),
  unique (organization_id, project_id, site_id, fingerprint, revision),
  foreign key (organization_id, project_id, site_id) references sites on delete cascade,
  check (previous_start <= previous_end and previous_end < current_start and current_end < exported_on),
  check (previous_end - previous_start = current_end - current_start),
  check (extract(isodow from previous_start) = extract(isodow from current_start))
);
create unique index one_published_revision on imports (organization_id, project_id, site_id, fingerprint) where state = 'published';
create unique index same_input_once on imports (organization_id, project_id, site_id, fingerprint, input_sha256) where state in ('staged', 'published');
call protect('imports', 'editor');
call worker_access('imports', 'select, insert, update');

-- Raw input is kept apart from facts so retention can remove it without losing the revision record.
create table import_payloads (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  import_id uuid not null,
  csv bytea not null check (length(csv) <= 5242880),
  primary key (organization_id, project_id, site_id, import_id),
  foreign key (organization_id, project_id, site_id, import_id) references imports on delete cascade
);
call protect('import_payloads', 'editor');
call worker_access('import_payloads', 'select');

create table page_facts (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  import_id uuid not null,
  period text not null check (period in ('previous', 'current')),
  scope text not null check (scope in ('overall', 'generativeAi')),
  page text not null check (length(page) <= 4000),
  clicks bigint not null check (clicks >= 0),
  impressions bigint not null check (impressions >= 0),
  position numeric(10, 4),
  source_row int not null,
  -- The digest keeps long URLs inside the index size limit.
  page_key text not null generated always as (md5(page)) stored,
  primary key (import_id, page_key, period, scope),
  foreign key (organization_id, project_id, site_id, import_id) references imports on delete cascade
);
call protect('page_facts');
call worker_access('page_facts', 'select, insert');

create table query_facts (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  import_id uuid not null,
  period text not null check (period in ('previous', 'current')),
  page text not null check (length(page) <= 4000),
  query text not null check (length(query) <= 4000),
  clicks bigint not null check (clicks >= 0),
  impressions bigint not null check (impressions >= 0),
  position numeric(10, 4),
  row_key text not null generated always as (md5(page || chr(31) || query)) stored,
  primary key (import_id, row_key, period),
  foreign key (organization_id, project_id, site_id, import_id) references imports on delete cascade
);
create index query_facts_by_page on query_facts (import_id, md5(page));
call protect('query_facts');
call worker_access('query_facts', 'select, insert');

-- Property totals come from their own request. They are never rebuilt from page or query rows.
create table property_totals (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  import_id uuid not null,
  day date not null,
  scope text not null check (scope in ('overall', 'generativeAi')),
  clicks bigint not null check (clicks >= 0),
  impressions bigint not null check (impressions >= 0),
  primary key (import_id, scope, day),
  foreign key (organization_id, project_id, site_id, import_id) references imports on delete cascade
);
call protect('property_totals');
call worker_access('property_totals', 'select, insert');

create table ga4_facts (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  import_id uuid not null,
  period text not null check (period in ('previous', 'current')),
  page text not null check (length(page) <= 4000),
  sessions bigint not null check (sessions >= 0),
  key_events numeric(20, 4) not null check (key_events >= 0),
  page_key text not null generated always as (md5(page)) stored,
  primary key (import_id, page_key, period),
  foreign key (organization_id, project_id, site_id, import_id) references imports on delete cascade
);
call protect('ga4_facts');
call worker_access('ga4_facts', 'select, insert');

-- The only place click loss is calculated. Version: comparison-1.
-- Runs with the caller's rights, so RLS decides which rows exist.
create function compare_pages(wanted_import uuid) returns table (
  page text,
  previous_clicks bigint, previous_impressions bigint, previous_row int,
  current_clicks bigint, current_impressions bigint, current_row int,
  ai_previous_clicks bigint, ai_previous_impressions bigint, ai_previous_row int,
  ai_current_clicks bigint, ai_current_impressions bigint, ai_current_row int,
  loss bigint, status text)
language sql stable set search_path = app, pg_temp as $$
  with wide as (
    select f.page,
      max(clicks) filter (where period = 'previous' and scope = 'overall') pc,
      max(impressions) filter (where period = 'previous' and scope = 'overall') pi,
      max(source_row) filter (where period = 'previous' and scope = 'overall') pr,
      max(clicks) filter (where period = 'current' and scope = 'overall') cc,
      max(impressions) filter (where period = 'current' and scope = 'overall') ci,
      max(source_row) filter (where period = 'current' and scope = 'overall') cr,
      max(clicks) filter (where period = 'previous' and scope = 'generativeAi') apc,
      max(impressions) filter (where period = 'previous' and scope = 'generativeAi') api,
      max(source_row) filter (where period = 'previous' and scope = 'generativeAi') apr,
      max(clicks) filter (where period = 'current' and scope = 'generativeAi') acc,
      max(impressions) filter (where period = 'current' and scope = 'generativeAi') aci,
      max(source_row) filter (where period = 'current' and scope = 'generativeAi') acr,
      bool_or(clicks > impressions) impossible
    from page_facts f where f.import_id = wanted_import group by f.page
  ), judged as (
    select w.*, case
      when impossible then 'Check impressions'
      when apc > pc or api > pi or acc > cc or aci > ci then 'Check AI and overall scopes'
      when pc is null or cc is null then 'Missing overall comparison' end issue
    from wide w
  )
  select j.page, pc, pi, pr, cc, ci, cr, apc, api, apr, acc, aci, acr,
    case when issue is null then pc - cc end,
    coalesce(issue, case when pc > cc then 'Review decline' else 'No decline' end)
  from judged j
$$;

-- Reviews -------------------------------------------------------------------------------------------

create table reviews (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  id uuid not null default uuidv7() unique,
  import_id uuid not null,
  page text not null check (length(page) <= 4000),
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (organization_id, project_id, site_id, id),
  unique (import_id, page),
  foreign key (organization_id, project_id, site_id, import_id) references imports on delete cascade
);
call protect('reviews', 'editor');

-- Each save is a new immutable version. The unique key is the optimistic concurrency check.
create table review_versions (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  review_id uuid not null,
  version int not null check (version > 0),
  question text not null default '' check (length(question) <= 1000),
  snapshot_id uuid,
  passage text check (length(passage) <= 5000),
  answer_status text not null check (answer_status in ('covered', 'partial', 'missing', 'unknown')),
  observation text not null check (length(observation) <= 5000),
  alternative_explanation text not null check (length(btrim(alternative_explanation)) between 1 and 5000),
  proposed_edit text check (length(proposed_edit) <= 5000),
  decision text not null check (decision in ('hold', 'leave_unchanged', 'propose_edit', 'approve_edit', 'dismiss')),
  reason text not null check (length(btrim(reason)) between 1 and 5000),
  measure text check (measure in ('clicks', 'ctr', 'sessions', 'key_events')),
  guardrail text check (length(guardrail) <= 1000),
  comparison_pages text[] not null default '{}' check (cardinality(comparison_pages) <= 10),
  follow_up_on date,
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (organization_id, project_id, site_id, review_id, version),
  foreign key (organization_id, project_id, site_id, review_id) references reviews on delete cascade,
  check (decision not in ('propose_edit', 'approve_edit') or length(btrim(proposed_edit)) > 0),
  -- Success measures are fixed before anything is published.
  check (decision <> 'approve_edit' or (measure is not null and length(btrim(guardrail)) > 0 and follow_up_on is not null)),
  check (answer_status not in ('covered', 'partial') or (snapshot_id is not null and length(passage) > 0)),
  check (answer_status <> 'missing' or snapshot_id is not null)
);
call protect('review_versions', 'editor');

create table publications (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  id uuid not null default uuidv7() unique,
  review_id uuid not null,
  review_version int not null,
  published_at timestamptz not null,
  content_version short_text not null,
  note text not null default '' check (length(note) <= 2000),
  recorded_by text not null,
  recorded_at timestamptz not null default now(),
  primary key (organization_id, project_id, site_id, id),
  unique (review_id, review_version),
  foreign key (organization_id, project_id, site_id, review_id, review_version) references review_versions on delete cascade,
  check (published_at <= recorded_at + interval '5 minutes')
);
call protect('publications', 'editor');

create function publication_needs_approval() returns trigger language plpgsql set search_path = app, pg_temp as $$
begin
  if not exists (select from review_versions v where v.review_id = new.review_id and v.version = new.review_version
      and v.decision = 'approve_edit'
      and not exists (select from review_versions n where n.review_id = v.review_id and n.version > v.version)) then
    raise exception using errcode = 'SAK07', message = 'only the latest approved version can be published';
  end if;
  return new;
end $$;
create trigger publication_needs_approval before insert on publications for each row execute function publication_needs_approval();

create table outcomes (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  id uuid not null default uuidv7() unique,
  publication_id uuid not null,
  follow_up_import_id uuid,
  result text not null check (result in ('improved', 'declined', 'no_clear_change', 'insufficient_evidence')),
  limitations text not null check (length(btrim(limitations)) between 1 and 5000),
  recorded_by text not null,
  recorded_at timestamptz not null default now(),
  primary key (organization_id, project_id, site_id, id),
  foreign key (organization_id, project_id, site_id, publication_id) references publications on delete cascade,
  foreign key (organization_id, project_id, site_id, follow_up_import_id) references imports on delete cascade,
  -- A direction needs a measurement to point at.
  check (result = 'insufficient_evidence' or follow_up_import_id is not null)
);
call protect('outcomes', 'editor');

create function outcome_window_follows_publication() returns trigger language plpgsql set search_path = app, pg_temp as $$
begin
  if new.follow_up_import_id is not null and not exists (
    select from imports i join publications p on p.id = new.publication_id
    where i.id = new.follow_up_import_id and i.state in ('published', 'superseded')
      and i.current_start > (p.published_at at time zone i.time_zone)::date
      and i.previous_end < (p.published_at at time zone i.time_zone)::date) then
    raise exception using errcode = 'SAK08', message = 'the follow-up windows must sit before and after the publication date';
  end if;
  return new;
end $$;
create trigger outcome_window before insert on outcomes for each row execute function outcome_window_follows_publication();

revoke execute on all functions in schema app from public;
grant execute on function compare_pages to web_app, worker;
