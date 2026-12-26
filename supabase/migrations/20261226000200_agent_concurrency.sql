-- Prevent overlapping agent executions per user.
-- Preserve existing quotas and function privileges.

create or replace function public.reserve_agent_run(p_user_id uuid, p_operation text, p_per_minute integer, p_per_day integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  checked_at timestamptz;
  minute_count bigint;
  day_count bigint;
  minute_wait integer;
  day_wait integer;
  run_id uuid;
  active_wait integer;
begin
  if p_per_minute is null or p_per_day is null
    or p_per_minute not between 1 and 1000 or p_per_day not between 1 and 100000 then
    raise exception 'Invalid agent limits';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_operation, 0));
  checked_at := clock_timestamp();

  -- Only one active orchestration run per user.
  -- The advisory transaction lock above serializes reservations.
  if p_operation = 'run-agent' then

    -- Recover abandoned runs without removing quota history.
    update public.agent_runs
    set status = 'failed',
        completed_at = checked_at
    where user_id = p_user_id
      and operation = 'run-agent'
      and status = 'running'
      and created_at <= checked_at - interval '5 minutes';

    -- Reject overlapping executions.
    select ceil(extract(epoch from (
      max(r.created_at) + interval '5 minutes' - checked_at
    )))::integer
    into active_wait
    from public.agent_runs r
    where r.user_id = p_user_id
      and r.operation = 'run-agent'
      and r.status = 'running';

    if active_wait is not null then
      return jsonb_build_object(
        'retry_after', greatest(1, active_wait)
      );
    end if;

  end if;

  select
    count(*) filter (where r.created_at > checked_at - interval '1 minute'),
    count(*),
    ceil(extract(epoch from (min(r.created_at) filter (where r.created_at > checked_at - interval '1 minute')
      + interval '1 minute' - checked_at))),
    ceil(extract(epoch from (min(r.created_at) + interval '24 hours' - checked_at)))
  into minute_count, day_count, minute_wait, day_wait
  from public.agent_runs r
  where r.user_id = p_user_id and r.operation = p_operation
    and r.created_at > checked_at - interval '24 hours';

  if minute_count >= p_per_minute or day_count >= p_per_day then
    return jsonb_build_object('retry_after', greatest(1,
      case when minute_count >= p_per_minute then minute_wait else 0 end,
      case when day_count >= p_per_day then day_wait else 0 end
    ));
  end if;

  insert into public.agent_runs (user_id, operation, created_at)
    values (p_user_id, p_operation, checked_at) returning id into run_id;
  return jsonb_build_object('run_id', run_id);
end;
$$;
