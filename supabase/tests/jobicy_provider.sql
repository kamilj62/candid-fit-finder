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
select pg_temp.expect_error('select * from public.job_provider_feed_cache', '42501');
select pg_temp.expect_error($q$select public.claim_jobicy_snapshot('00000000-0000-4000-8000-000000000001')$q$, '42501');
reset role;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'jobicy-owner@example.test');

set local role service_role;
select pg_temp.expect_error('select public.claim_jobicy_snapshot(null::uuid)', '42501');

do $$
declare
  v_user_id constant uuid := '00000000-0000-4000-8000-000000000001';
  v_claim jsonb;
  v_saved jsonb;
  v_lease_id uuid;
  v_control public.job_provider_controls;
begin
  select * into v_control from public.job_provider_controls where provider = 'jobicy';
  perform pg_temp.check_true(not v_control.enabled and v_control.permission_status = 'review_required',
    'Jobicy is disabled and requires explicit permission review by default');
  perform pg_temp.check_true(v_control.minimum_refresh_interval_seconds = 3600 and
      v_control.requests_per_minute = 1 and v_control.requests_per_day = 24 and v_control.requests_per_month = 744,
    'Jobicy has a one-hour refresh interval and conservative shared request budgets');
  v_claim := public.claim_jobicy_snapshot(v_user_id);
  perform pg_temp.check_true(not (v_claim->>'allowed')::boolean and v_claim->>'reason' = 'disabled',
    'disabled provider cannot claim a snapshot refresh');

  update public.job_provider_controls set enabled = true, permission_status = 'verified', cooldown_until = null
    where provider = 'jobicy';
  v_claim := public.claim_jobicy_snapshot(v_user_id);
  perform pg_temp.check_true((v_claim->>'allowed')::boolean and v_claim->>'action' = 'refresh',
    'first verified claim obtains the shared refresh lease');
  v_lease_id := (v_claim->>'lease_id')::uuid;
  v_claim := public.claim_jobicy_snapshot(v_user_id);
  perform pg_temp.check_true((v_claim->>'allowed')::boolean and v_claim->>'action' = 'refreshing',
    'second claim cannot start a concurrent refresh');

  perform public.complete_jobicy_snapshot(v_user_id, v_lease_id, '[{"provider":"jobicy","providerJobId":"synthetic-1"}]');
  v_claim := public.claim_jobicy_snapshot(v_user_id);
  perform pg_temp.check_true((v_claim->>'allowed')::boolean and v_claim->>'action' = 'fresh'
      and jsonb_array_length(v_claim->'records') = 1,
    'completed shared snapshot is reused within the refresh interval');

  update public.job_provider_feed_cache set refreshed_at = clock_timestamp() - interval '1 hour',
    refresh_lease_until = null, next_refresh_at = null
    where provider = 'jobicy';
  v_claim := public.claim_jobicy_snapshot(v_user_id);
  perform pg_temp.check_true(v_claim->>'action' = 'refresh' and jsonb_array_length(v_claim->'records') = 1,
    'expired snapshot can be refreshed while preserving the last good data');
  v_lease_id := (v_claim->>'lease_id')::uuid;
  perform public.release_jobicy_snapshot(v_user_id, v_lease_id);
  v_claim := public.claim_jobicy_snapshot(v_user_id);
  perform pg_temp.check_true(v_claim->>'action' = 'stale' and jsonb_array_length(v_claim->'records') = 1,
    'failed refresh releases its lease but does not break the one-hour interval');
  update public.job_provider_feed_cache set next_refresh_at = clock_timestamp() - interval '1 second', refresh_lease_until = null
    where provider = 'jobicy';
  v_claim := public.claim_jobicy_snapshot(v_user_id);
  perform pg_temp.check_true(v_claim->>'action' = 'refresh', 'a new refresh can be claimed after the configured interval');
  v_lease_id := (v_claim->>'lease_id')::uuid;
  update public.job_provider_feed_cache set refresh_lease_until = clock_timestamp() - interval '1 second' where provider = 'jobicy';
  update public.job_provider_feed_cache set next_refresh_at = clock_timestamp() - interval '1 second' where provider = 'jobicy';
  v_claim := public.claim_jobicy_snapshot(v_user_id);
  perform pg_temp.check_true(v_claim->>'action' = 'refresh' and (v_claim->>'lease_id')::uuid <> v_lease_id,
    'expired refresh gets a new fencing token');
  begin
    perform public.complete_jobicy_snapshot(v_user_id, v_lease_id, '[]');
    raise exception 'Expected an expired fencing token to be rejected';
  exception when sqlstate '55000' then null;
  end;
  perform public.complete_jobicy_snapshot(v_user_id, (v_claim->>'lease_id')::uuid, '[]');

  update public.job_provider_controls set enabled = true, permission_status = 'review_required' where provider = 'jobicy';
  v_claim := public.claim_jobicy_snapshot(v_user_id);
  perform pg_temp.check_true(not (v_claim->>'allowed')::boolean and v_claim->>'reason' = 'permission_required',
    'enabling Jobicy cannot bypass permission review');

  v_saved := public.record_job_search(v_user_id, null, '[
    {"externalId":"same-provider-id","source":"Adzuna","sourceAttribution":"Adzuna","title":"Engineer","company":"A","location":"Remote","description":"Synthetic listing A","url":"https://example.test/a","workplace":"remote","fitScore":60,"recommendation":"maybe","reasons":[],"gaps":[],"requiredSkills":[],"preferredSkills":[],"uncertainties":[]},
    {"externalId":"same-provider-id","source":"Jobicy","sourceAttribution":"Jobicy","title":"Engineer","company":"B","location":"Remote · USA","description":"Synthetic listing B","url":"https://jobicy.com/jobs/synthetic","workplace":"remote","fitScore":61,"recommendation":"maybe","reasons":[],"gaps":[],"requiredSkills":[],"preferredSkills":[],"uncertainties":[],"geographicEligibility":"USA"}
  ]');
  perform pg_temp.check_true(jsonb_array_length(v_saved) = 2
      and (select count(*) = 2 from public.jobs where external_id = 'same-provider-id')
      and (select count(*) = 1 from public.jobs where external_id = 'same-provider-id' and source_attribution = 'Jobicy'),
    'source-qualified persistence preserves same-ID listings and source attribution');
end;
$$;

select 'ok 1 - Jobicy permission gate, cache refresh interval, shared lease, and retry behavior' as tap;
rollback;
