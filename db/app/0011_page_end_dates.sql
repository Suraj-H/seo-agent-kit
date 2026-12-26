-- End dates for pages that are only useful until a day: an event, an offer, a job. The customer supplies them.
-- Nothing here is guessed from traffic. A page without a row has no known end date.

create table page_dates (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  page text not null check (length(page) <= 4000),
  ends_on date not null,
  added_at timestamptz not null default now(),
  page_key text not null generated always as (md5(page)) stored,
  primary key (organization_id, project_id, site_id, page_key),
  foreign key (organization_id, project_id, site_id) references sites on delete cascade
);
call protect('page_dates', 'editor', null, 'editor');

-- The comparison with end dates beside it. The only place that decides what "finished" means: the end date is
-- before the last day of the current window. Today's date plays no part, so an old review never changes by itself.
create function review_pages(wanted_import uuid) returns table (
  page text,
  previous_clicks bigint, previous_impressions bigint, previous_row int,
  current_clicks bigint, current_impressions bigint, current_row int,
  ai_previous_clicks bigint, ai_previous_impressions bigint, ai_previous_row int,
  ai_current_clicks bigint, ai_current_impressions bigint, ai_current_row int,
  loss bigint, status text, ends_on date, finished boolean)
language sql stable set search_path = app, pg_temp as $$
  select c.*, d.ends_on, coalesce(d.ends_on < i.current_end, false)
  from imports i cross join lateral compare_pages(i.id) c
  left join page_dates d on (d.organization_id, d.project_id, d.site_id, d.page_key) = (i.organization_id, i.project_id, i.site_id, md5(c.page))
    and d.page = c.page
  where i.id = wanted_import
$$;
grant execute on function review_pages to web_app;
