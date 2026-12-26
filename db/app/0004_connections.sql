-- Customer-owned Google connections. Tokens are sealed by the web app and opened only by the worker.

create table connections (
  organization_id uuid not null,
  project_id uuid not null,
  id uuid not null default uuidv7() unique,
  site_id uuid not null,
  provider text not null check (provider in ('gsc', 'ga4')),
  scopes text[] not null,
  -- The Google account that consented. Reconnecting with another account starts property selection again.
  google_subject text not null,
  property text check (length(property) <= 300),
  property_name text check (length(property_name) <= 300),
  property_time_zone text,
  available_properties jsonb not null default '[]',
  state text not null default 'choose_property' check (state in ('choose_property', 'active', 'reconnect_needed', 'disconnected')),
  generation int not null default 1,
  last_synced_at timestamptz,
  connected_by text not null,
  connected_at timestamptz not null default now(),
  primary key (organization_id, project_id, id),
  unique (organization_id, project_id, site_id, provider),
  foreign key (organization_id, project_id, site_id) references sites on delete cascade,
  check (state <> 'active' or property is not null)
);
call protect('connections');
call worker_access('connections', 'select');
grant update (available_properties, state, property_time_zone, last_synced_at) on connections to worker;

create table connection_credentials (
  organization_id uuid not null,
  project_id uuid not null,
  connection_id uuid not null,
  generation int not null,
  sealed bytea not null,
  key_reference text not null,
  primary key (organization_id, project_id, connection_id),
  foreign key (organization_id, project_id, connection_id) references connections on delete cascade
);
alter table connection_credentials enable row level security;
call worker_access('connection_credentials', 'select');

-- One-use OAuth state, bound to user, project, site and provider.
create table oauth_states (
  state_sha256 bytea primary key,
  organization_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  provider text not null check (provider in ('gsc', 'ga4')),
  user_id text not null,
  sealed_verifier bytea not null,
  expires_at timestamptz not null default now() + interval '10 minutes',
  foreign key (organization_id, project_id, site_id) references sites on delete cascade
);
alter table oauth_states enable row level security;

create function start_oauth(raw_state text, project uuid, site uuid, wanted text, verifier bytea) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if not app.can('owner') then raise insufficient_privilege using message = 'owner role required'; end if;
  delete from oauth_states where expires_at < now();
  insert into oauth_states values (sha256(convert_to(raw_state, 'UTF8')), app.org_id(), project, site, wanted, app.user_id(), verifier);
end $$;

-- Consumes the state even when the rest of the callback later fails, so it can never be replayed.
create function take_oauth(raw_state text) returns oauth_states
language plpgsql security definer set search_path = app, pg_temp as $$
declare taken oauth_states;
begin
  delete from oauth_states where state_sha256 = sha256(convert_to(raw_state, 'UTF8')) returning * into taken;
  if taken.state_sha256 is null or taken.expires_at < now() or taken.user_id is distinct from app.user_id() then return null; end if;
  return taken;
end $$;

create function save_connection(project uuid, site uuid, wanted text, granted text[], subject text, connection uuid, token bytea, key_ref text) returns uuid
language plpgsql security definer set search_path = app, pg_temp as $$
declare saved connections;
begin
  if not app.can('owner') then raise insufficient_privilege using message = 'owner role required'; end if;
  insert into connections as c (organization_id, project_id, id, site_id, provider, scopes, google_subject, connected_by)
  values (app.org_id(), project, connection, site, wanted, granted, subject, app.user_id())
  on conflict (organization_id, project_id, site_id, provider) do update set
    scopes = excluded.scopes, connected_by = excluded.connected_by, connected_at = now(), generation = c.generation + 1,
    property = case when c.google_subject = excluded.google_subject then c.property end,
    property_name = case when c.google_subject = excluded.google_subject then c.property_name end,
    property_time_zone = case when c.google_subject = excluded.google_subject then c.property_time_zone end,
    state = 'choose_property', available_properties = '[]', google_subject = excluded.google_subject
  returning * into saved;
  if saved.id <> connection then
    raise exception using errcode = 'SAK09', message = 'connection id changed', detail = saved.id::text;
  end if;
  insert into connection_credentials values (app.org_id(), project, saved.id, saved.generation, token, key_ref)
  on conflict (organization_id, project_id, connection_id) do update
    set generation = excluded.generation, sealed = excluded.sealed, key_reference = excluded.key_reference;
  update jobs set status = 'cancelled', finished_at = now(), lease_expires_at = null
  where organization_id = app.org_id() and connection_id = saved.id and status in ('queued', 'running');
  insert into jobs (organization_id, project_id, kind, dedupe_key, connection_id, connection_generation, created_by)
  values (app.org_id(), project, 'google_properties', saved.id::text || ':' || saved.generation, saved.id, saved.generation, app.user_id());
  perform app.audit('connection.save', saved.id::text, jsonb_build_object('provider', wanted), project);
  return saved.id;
end $$;

create function select_property(connection uuid, wanted text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare choice jsonb;
begin
  if not app.can('owner') then raise insufficient_privilege using message = 'owner role required'; end if;
  select p into choice from connections c, jsonb_array_elements(c.available_properties) p
  where c.id = connection and c.organization_id = app.org_id() and c.state in ('choose_property', 'active') and p->>'id' = wanted;
  -- Only a property that Google listed for this connection can be chosen.
  if choice is null then raise no_data_found using message = 'property not available'; end if;
  update connections set property = wanted, property_name = choice->>'name', property_time_zone = choice->>'timeZone', state = 'active'
  where id = connection and organization_id = app.org_id();
  perform app.audit('connection.select_property', connection::text, jsonb_build_object('property', wanted));
end $$;

create function disconnect(connection uuid) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if not app.can('owner') then raise insufficient_privilege using message = 'owner role required'; end if;
  update connections set state = 'disconnected', generation = generation + 1, available_properties = '[]'
  where id = connection and organization_id = app.org_id();
  if not found then raise no_data_found using message = 'connection not found'; end if;
  delete from connection_credentials where connection_id = connection and organization_id = app.org_id();
  -- Running work loses its lease here, so it cannot publish after the disconnect.
  update jobs set status = 'cancelled', finished_at = now(), lease_expires_at = null
  where connection_id = connection and organization_id = app.org_id() and status in ('queued', 'running');
  perform app.audit('connection.disconnect', connection::text);
end $$;

revoke execute on all functions in schema app from public;
grant execute on function start_oauth, take_oauth, save_connection, select_property, disconnect to web_app;
