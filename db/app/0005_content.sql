-- Supplied page snapshots, approved questions and reviewer answers.

create table snapshots (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  id uuid not null default uuidv7() unique,
  page text not null check (length(page) <= 4000),
  version int not null check (version > 0),
  captured_on date not null,
  media_type text not null check (media_type in ('text/html', 'text/plain')),
  -- Whether the supplied file shows what a visitor sees after scripts run. Unknown is never a gap.
  rendering text not null check (rendering in ('complete', 'source_only', 'unknown')),
  body text not null check (length(body) between 1 and 1000000),
  body_sha256 text not null,
  extracted_text text,
  extraction jsonb,
  rule_version text,
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (organization_id, project_id, site_id, id),
  unique (organization_id, project_id, site_id, page, version),
  foreign key (organization_id, project_id, site_id) references sites on delete cascade
);
call protect('snapshots', 'editor');
call worker_access('snapshots', 'select');
grant update (extracted_text, extraction, rule_version) on snapshots to worker;

create table snapshot_findings (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  snapshot_id uuid not null,
  rule text not null,
  result text not null check (result in ('pass', 'attention', 'unknown')),
  evidence text not null check (length(evidence) <= 2000),
  primary key (snapshot_id, rule),
  foreign key (organization_id, project_id, site_id, snapshot_id) references snapshots on delete cascade
);
call protect('snapshot_findings');
call worker_access('snapshot_findings', 'select, insert');

alter table review_versions add foreign key (organization_id, project_id, site_id, snapshot_id) references snapshots on delete cascade;

create table questions (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  id uuid not null default uuidv7() unique,
  text text not null check (length(btrim(text)) between 3 and 1000),
  page text not null check (length(page) <= 4000),
  origin text not null check (origin in ('manual', 'search_query')),
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (organization_id, project_id, site_id, id),
  unique (organization_id, project_id, site_id, page, text),
  foreign key (organization_id, project_id, site_id) references sites on delete cascade
);
call protect('questions', 'editor', null, 'editor');

-- Append-only. The newest row for a question is the current answer.
create table answers (
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  id uuid not null default uuidv7() unique,
  question_id uuid not null,
  snapshot_id uuid not null,
  status text not null check (status in ('covered', 'partial', 'missing', 'unknown')),
  passage text check (length(passage) <= 5000),
  reviewed_by text not null,
  reviewed_at timestamptz not null default now(),
  primary key (organization_id, project_id, site_id, id),
  foreign key (organization_id, project_id, site_id, question_id) references questions on delete cascade,
  foreign key (organization_id, project_id, site_id, snapshot_id) references snapshots on delete cascade,
  check ((status in ('covered', 'partial')) = (passage is not null and length(btrim(passage)) > 0))
);
create index answers_latest on answers (question_id, id desc);
call protect('answers', 'editor');

-- One rule for both reviews and answers: a passage must exist, word for word, in that page's snapshot,
-- and "missing" is only allowed when the snapshot shows the complete rendered page.
create function check_supporting_passage() returns trigger language plpgsql set search_path = app, pg_temp as $$
declare s snapshots; wanted_page text; answer text;
begin
  if tg_table_name = 'answers' then
    answer := new.status;
    select page into wanted_page from questions where id = new.question_id;
  else
    answer := new.answer_status;
    select page into wanted_page from reviews where id = new.review_id;
  end if;
  if new.snapshot_id is null then return new; end if;
  select * into s from snapshots where id = new.snapshot_id;
  if s.page is distinct from wanted_page then
    raise exception using errcode = 'SAK10', message = 'the snapshot belongs to a different page';
  end if;
  if new.passage is not null and strpos(coalesce(s.extracted_text, ''), new.passage) = 0 then
    raise exception using errcode = 'SAK11', message = 'the passage is not in the snapshot';
  end if;
  if answer = 'missing' and s.rendering <> 'complete' then
    raise exception using errcode = 'SAK12', message = 'missing needs a snapshot of the complete page';
  end if;
  return new;
end $$;
create trigger supporting_passage before insert on answers for each row execute function check_supporting_passage();
create trigger supporting_passage before insert on review_versions for each row execute function check_supporting_passage();
revoke execute on function check_supporting_passage from public;
