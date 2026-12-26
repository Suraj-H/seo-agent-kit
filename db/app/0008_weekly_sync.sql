-- Queues a sync for each active connection that has had none for a week. The worker calls it once an hour.
create function queue_due_syncs() returns int
language plpgsql security definer set search_path = app, pg_temp as $$
declare queued int;
begin
  insert into jobs (organization_id, project_id, kind, dedupe_key, connection_id, connection_generation, created_by)
  select c.organization_id, c.project_id, 'google_sync', c.id::text, c.id, c.generation, 'schedule'
  from connections c join projects p on p.organization_id = c.organization_id and p.id = c.project_id
  where c.state = 'active' and p.archived_at is null
    and coalesce(c.last_synced_at, c.connected_at) < now() - interval '7 days'
    -- A sync that failed today is left for a person to look at, or for tomorrow.
    and not exists (select from jobs j where j.connection_id = c.id and j.kind = 'google_sync' and j.created_at > now() - interval '1 day')
  on conflict do nothing;
  get diagnostics queued = row_count;
  return queued;
end $$;
revoke execute on function queue_due_syncs from public;
grant execute on function queue_due_syncs to worker;
