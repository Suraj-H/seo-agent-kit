-- Tenancy: identity context, organisations, memberships, invitations, projects, sites, audit.
--
-- The web app sets app.user_id, app.user_email and app.org_id with transaction-local settings.
-- app.org_id() returns the organisation only while the user holds an active membership, so every
-- policy fails closed and a revoked member loses access on the next statement.

create domain short_text as text check (length(btrim(value)) between 1 and 200);
create domain long_text as text check (length(value) between 1 and 20000);

create table organizations (
  id uuid primary key default uuidv7(),
  name short_text not null,
  created_by text not null,
  created_at timestamptz not null default now()
);

create table memberships (
  organization_id uuid not null references organizations on delete cascade,
  user_id text not null,
  email text not null,
  role text not null check (role in ('owner', 'editor', 'viewer')),
  status text not null default 'active' check (status in ('active', 'removed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);
create index memberships_by_user on memberships (user_id) where status = 'active';

create table invitations (
  id uuid primary key default uuidv7(),
  organization_id uuid not null references organizations on delete cascade,
  email text not null check (email = lower(email) and length(email) <= 320),
  role text not null check (role in ('editor', 'viewer')),
  token_hash bytea not null unique check (length(token_hash) = 32),
  invited_by text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  revoked_at timestamptz
);
create unique index one_open_invitation on invitations (organization_id, email)
  where accepted_at is null and revoked_at is null;

create table projects (
  organization_id uuid not null references organizations on delete cascade,
  id uuid not null default uuidv7() unique,
  name short_text not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  deletion_requested_at timestamptz,
  primary key (organization_id, id)
);

create table sites (
  organization_id uuid not null,
  project_id uuid not null,
  id uuid not null default uuidv7(),
  origin text not null check (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  created_at timestamptz not null default now(),
  primary key (organization_id, project_id, id),
  unique (organization_id, project_id, origin),
  foreign key (organization_id, project_id) references projects on delete cascade
);

create table audit_log (
  id bigint generated always as identity primary key,
  organization_id uuid not null references organizations on delete cascade,
  project_id uuid,
  actor text not null,
  action text not null,
  resource text not null,
  detail jsonb not null default '{}',
  at timestamptz not null default now()
);
create index audit_by_org on audit_log (organization_id, id desc);

-- Outlives the project on purpose. A restored backup is reconciled against it.
create table deletion_tombstones (
  project_id uuid primary key,
  organization_id uuid not null,
  requested_by text not null,
  requested_at timestamptz not null,
  completed_at timestamptz not null default now()
);

-- Context functions -------------------------------------------------------------------------

create function user_id() returns text language sql stable
as $$ select nullif(current_setting('app.user_id', true), '') $$;

create function user_email() returns text language sql stable
as $$ select nullif(lower(current_setting('app.user_email', true)), '') $$;

create function member_role() returns text language sql stable security definer set search_path = app, pg_temp
as $$
  select role from memberships
  where user_id = app.user_id() and status = 'active'
    and organization_id = nullif(current_setting('app.org_id', true), '')::uuid
$$;

create function org_id() returns uuid language sql stable security definer set search_path = app, pg_temp
as $$ select nullif(current_setting('app.org_id', true), '')::uuid where app.member_role() is not null $$;

create function can(needed text) returns boolean language sql stable
as $$
  select coalesce(
    array_position(array['viewer', 'editor', 'owner'], app.member_role())
      >= array_position(array['viewer', 'editor', 'owner'], needed), false)
$$;

-- Every tenant table goes through this one procedure, so no table can get a weaker policy by accident.
-- insert_role and update_role are the lowest roles that may write. Null means the web app cannot.
create procedure protect(tbl regclass, insert_role text default null, update_role text default null, delete_role text default null)
language plpgsql set search_path = app, pg_temp as $$
begin
  execute format('alter table %s enable row level security', tbl);
  execute format('grant select on %s to web_app', tbl);
  execute format('create policy web_read on %s for select to web_app using (organization_id = (select app.org_id()))', tbl);
  if insert_role is not null then
    execute format('grant insert on %s to web_app', tbl);
    execute format('create policy web_insert on %s for insert to web_app with check (organization_id = (select app.org_id()) and (select app.can(%L)))', tbl, insert_role);
  end if;
  if update_role is not null then
    -- Column grants for UPDATE are given separately, next to each table.
    execute format('create policy web_update on %s for update to web_app using (organization_id = (select app.org_id()) and (select app.can(%L))) with check (organization_id = (select app.org_id()))', tbl, update_role);
  end if;
  if delete_role is not null then
    execute format('grant delete on %s to web_app', tbl);
    execute format('create policy web_delete on %s for delete to web_app using (organization_id = (select app.org_id()) and (select app.can(%L)))', tbl, delete_role);
  end if;
end $$;
revoke execute on procedure protect from public;

create function audit(action text, resource text, detail jsonb default '{}', project uuid default null) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if app.org_id() is null then raise insufficient_privilege using message = 'no active membership'; end if;
  insert into audit_log (organization_id, project_id, actor, action, resource, detail)
  values (app.org_id(), project, app.user_id(), action, resource, detail);
end $$;

-- Reviewed privileged operations ---------------------------------------------------------------

create function create_organization(org_name text) returns uuid
language plpgsql security definer set search_path = app, pg_temp as $$
declare new_id uuid;
begin
  if app.user_id() is null or app.user_email() is null then
    raise insufficient_privilege using message = 'verified identity required';
  end if;
  insert into organizations (name, created_by) values (org_name, app.user_id()) returning id into new_id;
  insert into memberships (organization_id, user_id, email, role) values (new_id, app.user_id(), app.user_email(), 'owner');
  insert into audit_log (organization_id, actor, action, resource) values (new_id, app.user_id(), 'organization.create', new_id::text);
  return new_id;
end $$;

create function accept_invitation(token bytea) returns uuid
language plpgsql security definer set search_path = app, pg_temp as $$
declare invite invitations;
begin
  if app.user_id() is null then raise insufficient_privilege using message = 'verified identity required'; end if;
  select * into invite from invitations where token_hash = sha256(token) for update;
  -- One message for every failure, so a caller cannot probe which part was wrong.
  if invite.id is null or invite.accepted_at is not null or invite.revoked_at is not null
     or invite.expires_at <= now() or invite.email is distinct from app.user_email() then
    raise exception using errcode = 'SAK01', message = 'invitation is not valid for this account';
  end if;
  update invitations set accepted_at = now() where id = invite.id;
  insert into memberships as m (organization_id, user_id, email, role)
  values (invite.organization_id, app.user_id(), app.user_email(), invite.role)
  -- An active member keeps their current role. Only a removed member is restored with the invited role.
  on conflict (organization_id, user_id) do update
    set role = case when m.status = 'active' then m.role else excluded.role end, status = 'active', updated_at = now();
  insert into audit_log (organization_id, actor, action, resource, detail)
  values (invite.organization_id, app.user_id(), 'invitation.accept', invite.id::text, jsonb_build_object('role', invite.role));
  return invite.organization_id;
end $$;

create function change_member(target text, new_role text, new_status text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare org uuid;
begin
  -- Locking the organisation row serialises every membership change in it.
  select id into org from organizations where id = app.org_id() for update;
  if org is null then raise insufficient_privilege using message = 'no active membership'; end if;
  -- Read the role again after the lock: a concurrent change may have removed it. Members may remove themselves.
  if not app.can('owner') and not (app.can('viewer') and target = app.user_id() and new_status = 'removed') then
    raise insufficient_privilege using message = 'owner role required';
  end if;
  update memberships set status = new_status, updated_at = now(),
    role = case when new_status = 'removed' then role else new_role end
  where organization_id = org and user_id = target;
  if not found then raise no_data_found using message = 'member not found'; end if;
  if not exists (select from memberships where organization_id = org and role = 'owner' and status = 'active') then
    raise exception using errcode = 'SAK02', message = 'an organisation needs at least one owner';
  end if;
  insert into audit_log (organization_id, actor, action, resource, detail)
  values (org, app.user_id(), 'member.change', target, jsonb_build_object('role', new_role, 'status', new_status));
end $$;

-- Policies and grants ----------------------------------------------------------------------------

grant usage on schema app to web_app, worker;
revoke execute on all functions in schema app from public;
grant execute on function user_id, user_email, member_role, org_id, can, audit, create_organization, accept_invitation, change_member to web_app;

alter table organizations enable row level security;
grant select, update (name) on organizations to web_app;
create policy web_read on organizations for select to web_app using (id = (select app.org_id()));
create policy web_update on organizations for update to web_app
  using (id = (select app.org_id()) and (select app.can('owner'))) with check (id = (select app.org_id()));

alter table memberships enable row level security;
grant select on memberships to web_app;
create policy own_memberships on memberships for select to web_app using (user_id = (select app.user_id()));
create policy web_read on memberships for select to web_app using (organization_id = (select app.org_id()));

-- The organisation switcher needs names of the user's own organisations before one is selected.
create function my_organizations() returns table (id uuid, name text, role text)
language sql stable security definer set search_path = app, pg_temp as $$
  select o.id, o.name::text, m.role from memberships m join organizations o on o.id = m.organization_id
  where m.user_id = app.user_id() and m.status = 'active' order by o.name, o.id
$$;
revoke execute on function my_organizations from public;
grant execute on function my_organizations to web_app;

call protect('invitations', 'owner', 'owner');
drop policy web_read on invitations;
create policy web_read on invitations for select to web_app using (organization_id = (select app.org_id()) and (select app.can('owner')));
grant update (revoked_at) on invitations to web_app;

call protect('projects', 'owner', 'owner');
grant update (name, archived_at) on projects to web_app;
call protect('sites', 'editor');
call protect('audit_log');
drop policy web_read on audit_log;
create policy web_read on audit_log for select to web_app using (organization_id = (select app.org_id()) and (select app.can('owner')));

alter table deletion_tombstones enable row level security;
alter table schema_migrations enable row level security;
