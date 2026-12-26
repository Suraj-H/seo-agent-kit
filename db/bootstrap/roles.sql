-- Runs once per cluster as the administrator, before any migration.
-- Passwords arrive as psql-style settings so they never appear in this file.
-- Owner roles run migrations only. Runtime roles own nothing and cannot bypass RLS.
do $$
declare r text;
begin
  foreach r in array array['auth_owner','app_owner','web_auth','web_app','worker'] loop
    if not exists (select from pg_roles where rolname = r) then
      execute format('create role %I login nosuperuser nocreatedb nocreaterole nobypassrls', r);
    end if;
    begin
      execute format('alter role %I password %L', r, current_setting('bootstrap.' || r));
    exception when others then
      -- The original error would put this statement, with its password, in the server log.
      raise exception 'could not set the password of role % (%)', r, sqlstate;
    end;
  end loop;
end $$;

-- A managed administrator is not a superuser. It must hold the owner roles to give them their schemas.
do $$ begin
  if not (select rolsuper from pg_roles where rolname = current_user) then
    execute format('grant auth_owner, app_owner to %I', current_user);
  end if;
end $$;

-- In each application database:
revoke all on schema public from public;
create schema if not exists auth;
create schema if not exists app;
alter schema auth owner to auth_owner;
alter schema app owner to app_owner;
alter role web_app set statement_timeout = '10s';
alter role web_app set idle_in_transaction_session_timeout = '15s';
alter role web_auth set statement_timeout = '10s';
alter role worker set statement_timeout = '60s';
alter role worker set idle_in_transaction_session_timeout = '60s';
