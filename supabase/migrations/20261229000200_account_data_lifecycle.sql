-- Account deletion uses a durable write barrier before storage/database cleanup.
-- The identity row lock serializes the barrier with all guarded user writes.
create table public.account_deletion_locks (
  user_id uuid primary key references auth.users(id) on delete cascade,
  requested_at timestamptz not null default clock_timestamp()
);
alter table public.account_deletion_locks enable row level security;
revoke all on public.account_deletion_locks from public, anon, authenticated, authenticator, service_role;

create function public.account_writes_allowed()
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then return false; end if;
  perform 1 from auth.users as u where u.id = v_user_id for key share;
  if not found then return false; end if;
  return not exists (select 1 from public.account_deletion_locks as l where l.user_id = v_user_id);
end;
$$;
revoke all on function public.account_writes_allowed() from public, anon, authenticator, service_role;
grant execute on function public.account_writes_allowed() to authenticated;

create function public.guard_account_data_write()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id is null then
    raise exception 'Account is unavailable for writes' using errcode = '42501';
  end if;
  -- KEY SHARE serializes normal row writes with begin_account_deletion's
  -- UPDATE lock on auth.users. Transactions that began earlier finish first;
  -- later transactions observe the durable deletion lock and fail closed.
  perform 1 from auth.users as u where u.id = new.user_id for key share;
  if not found then
    raise exception 'Account is unavailable for writes' using errcode = '42501';
  end if;
  if exists (select 1 from public.account_deletion_locks as l where l.user_id = new.user_id) then
    -- An already-running agent may finish its run marker while the deletion
    -- endpoint waits for it. Its result/material writes remain blocked.
    if tg_table_name = 'agent_runs' and tg_op = 'UPDATE' then
      if old.status = 'running' and new.status in ('completed', 'partial', 'failed')
        and new.id = old.id and new.user_id = old.user_id and new.operation = old.operation
        and new.created_at = old.created_at and new.completed_at is not null then
        return new;
      end if;
    end if;
    raise exception 'Account deletion is in progress' using errcode = '55000';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_account_data_write() from public, anon, authenticated, authenticator, service_role;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'candidate_profiles', 'resumes', 'job_matches', 'applications', 'application_events',
    'agent_runs', 'agent_run_results', 'agent_run_jobs', 'job_match_resume_scores'
  ] loop
    execute format('create trigger account_data_write_guard before insert or update on public.%I for each row execute function public.guard_account_data_write()', v_table);
  end loop;
end;
$$;

alter policy resume_file_insert on storage.objects with check (
  bucket_id = 'resumes'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
  and owner_id = (select auth.uid()::text)
  and public.account_writes_allowed()
);

create function public.begin_account_deletion(p_user_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_user_id is null then raise exception 'Authenticated account required' using errcode = '42501'; end if;
  -- This exclusive row lock waits for guarded writes that already acquired
  -- KEY SHARE. Once the lock row commits, all new writes are blocked.
  perform 1 from auth.users as u where u.id = p_user_id for update;
  if not found then raise exception 'Account is unavailable' using errcode = '42501'; end if;
  insert into public.account_deletion_locks (user_id) values (p_user_id) on conflict (user_id) do nothing;
  return jsonb_build_object('status', 'pending');
end;
$$;
revoke all on function public.begin_account_deletion(uuid) from public, anon, authenticated, authenticator;
grant execute on function public.begin_account_deletion(uuid) to service_role;

create function public.account_deletion_verified(p_user_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user_id is not null
    and not exists (select 1 from auth.users as u where u.id = p_user_id)
    and not exists (select 1 from public.account_deletion_locks as l where l.user_id = p_user_id)
$$;
revoke all on function public.account_deletion_verified(uuid) from public, anon, authenticated, authenticator;
grant execute on function public.account_deletion_verified(uuid) to service_role;

create function public.account_deletion_pending(p_user_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user_id is not null
    and exists (select 1 from auth.users as u where u.id = p_user_id)
    and exists (select 1 from public.account_deletion_locks as l where l.user_id = p_user_id)
$$;
revoke all on function public.account_deletion_pending(uuid) from public, anon, authenticated, authenticator;
grant execute on function public.account_deletion_pending(uuid) to service_role;

comment on table public.account_deletion_locks is
  'Durable per-account write barrier used while the server removes private Storage objects and account rows.';
