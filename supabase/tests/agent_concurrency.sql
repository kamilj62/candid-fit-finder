\set ON_ERROR_STOP on

begin;

select '1..1' as tap;

create function pg_temp.check_true(
  p_result boolean,
  p_description text
) returns void
language plpgsql as $$
begin
  if p_result is not true then
    raise exception 'Failed: %', p_description;
  end if;
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000011',
   'agent-owner@example.test'),
  ('00000000-0000-4000-8000-000000000012',
   'agent-other@example.test');

do $$
declare
  owner_id uuid :=
    '00000000-0000-4000-8000-000000000011';
  other_id uuid :=
    '00000000-0000-4000-8000-000000000012';

  first_run uuid;
  second_run uuid;
  result jsonb;
begin
  -- First execution is allowed.
  result := public.reserve_agent_run(
    owner_id, 'run-agent', 1, 5
  );

  first_run := (result->>'run_id')::uuid;

  perform pg_temp.check_true(
    first_run is not null,
    'First execution allowed'
  );

  -- Simulate an execution that has exceeded the
  -- one-minute quota window but remains active.
  update public.agent_runs
  set created_at = clock_timestamp() - interval '2 minutes'
  where id = first_run;

  result := public.reserve_agent_run(
    owner_id, 'run-agent', 1, 5
  );

  perform pg_temp.check_true(
    result ? 'retry_after'
      and not (result ? 'run_id'),
    'Overlapping execution blocked'
  );

  -- Other users remain independent.
  result := public.reserve_agent_run(
    other_id, 'run-agent', 1, 5
  );

  perform pg_temp.check_true(
    result ? 'run_id',
    'Independent user allowed'
  );

  -- Simulate an abandoned execution.
  update public.agent_runs
  set created_at = clock_timestamp() - interval '6 minutes'
  where id = first_run;

  result := public.reserve_agent_run(
    owner_id, 'run-agent', 1, 5
  );

  second_run := (result->>'run_id')::uuid;

  perform pg_temp.check_true(
    second_run is not null
      and second_run <> first_run,
    'New execution allowed after stale recovery'
  );

  perform pg_temp.check_true(
    (select status = 'failed'
       and completed_at is not null
     from public.agent_runs
     where id = first_run),
    'Abandoned execution marked failed'
  );

  -- A late completion cannot overwrite stale recovery.
  perform public.finish_agent_run(
    owner_id, first_run, 'completed'
  );

  perform pg_temp.check_true(
    (select status = 'failed'
     from public.agent_runs
     where id = first_run),
    'Late completion cannot overwrite failure'
  );

  -- Finish the current execution.
  perform public.finish_agent_run(
    owner_id, second_run, 'completed'
  );

  perform pg_temp.check_true(
    (select status = 'completed'
     from public.agent_runs
     where id = second_run),
    'Normal completion succeeds'
  );

  -- Completion does not bypass the minute quota.
  result := public.reserve_agent_run(
    owner_id, 'run-agent', 1, 5
  );

  perform pg_temp.check_true(
    result ? 'retry_after',
    'Minute quota remains enforced'
  );

  -- Stale executions still count toward daily usage.
  update public.agent_runs
  set created_at = clock_timestamp() - interval '10 minutes'
  where id = second_run;

  result := public.reserve_agent_run(
    owner_id, 'run-agent', 1, 2
  );

  perform pg_temp.check_true(
    result ? 'retry_after'
      and not (result ? 'run_id'),
    'Daily quota includes abandoned executions'
  );
end;
$$;

select 'ok 1 - agent concurrency, stale recovery and quotas' as tap;

rollback;
