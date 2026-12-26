\set ON_ERROR_STOP on
begin;
select '1..1' as tap;

create function pg_temp.check_true(p_result boolean, p_description text) returns void
language plpgsql as $$
begin
  if p_result is not true then raise exception 'Failed: %', p_description; end if;
end;
$$;

create function pg_temp.expect_error(p_statement text, p_code text) returns void
language plpgsql as $$
begin
  begin
    execute p_statement;
  exception when others then
    if sqlstate = p_code then return; end if;
    raise;
  end;
  raise exception 'Expected SQLSTATE %: %', p_code, p_statement;
end;
$$;

set local role anon;
select pg_temp.expect_error('select * from public.job_provider_controls', '42501');
select pg_temp.expect_error('select * from public.job_provider_request_budget', '42501');
select pg_temp.expect_error($q$select public.reserve_job_provider_request('00000000-0000-4000-8000-000000000001', 'adzuna')$q$, '42501');
reset role;

set local role service_role;
do $$
declare
  first_result jsonb;
  second_result jsonb;
  blocked_result jsonb;
  disabled_result jsonb;
  permission_result jsonb;
  rollover_result jsonb;
  default_limits record;
  synthetic_user constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  select requests_per_minute, requests_per_day, requests_per_month
    into default_limits from public.job_provider_controls where provider = 'adzuna';
  perform pg_temp.check_true(default_limits.requests_per_minute = 6
    and default_limits.requests_per_day = 40
    and default_limits.requests_per_month = 1200,
    'Adzuna starts with the configured minute, daily, and monthly limits');

  update public.job_provider_controls
    set enabled = true, permission_status = 'verified', requests_per_minute = 2,
      requests_per_day = 2, requests_per_month = 2, cooldown_until = null
    where provider = 'adzuna';
  delete from public.job_provider_request_budget where provider = 'adzuna';

  first_result := public.reserve_job_provider_request(synthetic_user, 'adzuna');
  second_result := public.reserve_job_provider_request(synthetic_user, 'adzuna');
  blocked_result := public.reserve_job_provider_request(synthetic_user, 'adzuna');
  perform pg_temp.check_true((first_result->>'allowed')::boolean, 'first shared budget reservation allowed');
  perform pg_temp.check_true((second_result->>'allowed')::boolean, 'second shared budget reservation allowed');
  perform pg_temp.check_true(not (blocked_result->>'allowed')::boolean and blocked_result->>'reason' = 'budget_exhausted', 'provider request limit enforced');

  -- Raise minute capacity so this assertion proves daily exhaustion specifically.
  update public.job_provider_controls
    set requests_per_minute = 10
    where provider = 'adzuna';
  blocked_result := public.reserve_job_provider_request(synthetic_user, 'adzuna');
  perform pg_temp.check_true(not (blocked_result->>'allowed')::boolean
    and blocked_result->>'reason' = 'budget_exhausted'
    and blocked_result->>'budget_window' = 'day', 'daily request budget enforced');

  -- Raise daily capacity so this assertion proves monthly exhaustion specifically.
  update public.job_provider_controls set requests_per_day = 10 where provider = 'adzuna';
  blocked_result := public.reserve_job_provider_request(synthetic_user, 'adzuna');
  perform pg_temp.check_true(not (blocked_result->>'allowed')::boolean
    and blocked_result->>'reason' = 'budget_exhausted'
    and blocked_result->>'budget_window' = 'month', 'monthly request budget enforced');

  -- A stale month window rolls over while current minute/day reservations remain valid.
  update public.job_provider_request_budget set
    month_window = (date_trunc('month', timezone('UTC', clock_timestamp()))::date - interval '1 month')::date,
    month_count = 2
    where provider = 'adzuna';
  rollover_result := public.reserve_job_provider_request(synthetic_user, 'adzuna');
  perform pg_temp.check_true((rollover_result->>'allowed')::boolean
    and (rollover_result->>'remaining_month')::integer = 1,
    'monthly budget rolls over at the next UTC calendar month');

  update public.job_provider_controls set cooldown_until = clock_timestamp() + interval '90 seconds' where provider = 'adzuna';
  blocked_result := public.reserve_job_provider_request(synthetic_user, 'adzuna');
  perform pg_temp.check_true(blocked_result->>'reason' = 'rate_limited' and (blocked_result->>'retry_after')::integer > 0, 'shared cooldown enforced');

  disabled_result := public.reserve_job_provider_request(synthetic_user, 'greenhouse');
  perform pg_temp.check_true(disabled_result->>'reason' = 'disabled', 'unapproved provider remains disabled');
  update public.job_provider_controls set enabled = true where provider = 'greenhouse';
  permission_result := public.reserve_job_provider_request(synthetic_user, 'greenhouse');
  perform pg_temp.check_true(permission_result->>'reason' = 'permission_required', 'activation cannot bypass unverified permission status');
end;
$$;

select 'ok 1 - provider permissions, minute/day/month budgets, rollover, and shared cooldown' as tap;
rollback;
