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
  synthetic_user constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  update public.job_provider_controls
    set enabled = true, permission_status = 'verified', requests_per_minute = 2, requests_per_day = 3, cooldown_until = null
    where provider = 'adzuna';
  delete from public.job_provider_request_budget where provider = 'adzuna';

  first_result := public.reserve_job_provider_request(synthetic_user, 'adzuna');
  second_result := public.reserve_job_provider_request(synthetic_user, 'adzuna');
  blocked_result := public.reserve_job_provider_request(synthetic_user, 'adzuna');
  perform pg_temp.check_true((first_result->>'allowed')::boolean, 'first shared budget reservation allowed');
  perform pg_temp.check_true((second_result->>'allowed')::boolean, 'second shared budget reservation allowed');
  perform pg_temp.check_true(not (blocked_result->>'allowed')::boolean and blocked_result->>'reason' = 'budget_exhausted', 'provider request limit enforced');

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

select 'ok 1 - provider permissions, activation, atomic shared budget, and cooldown' as tap;
rollback;
