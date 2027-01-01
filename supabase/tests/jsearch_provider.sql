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
  raise exception 'Expected SQLSTATE %', p_code;
end;
$$;

do $$
declare
  v_control public.job_provider_controls;
  v_result jsonb;
  v_job_id uuid;
  v_owner uuid := gen_random_uuid();
  v_stranger uuid := gen_random_uuid();
  v_lease uuid;
  v_resume_id uuid := gen_random_uuid();
  v_expiry timestamptz;
begin
  select * into v_control from public.job_provider_controls where provider = 'jsearch';
  perform pg_temp.check_true(found and not v_control.enabled and v_control.permission_status = 'review_required'
    and v_control.subscription_expires_at is null and v_control.requests_per_minute = 5
    and v_control.requests_per_day = 50 and v_control.requests_per_month = 1500
    and not exists (select 1 from public.jsearch_quota_windows),
    'JSearch starts disabled, lacks an invented subscription expiry, and reserves 500 monthly requests');
  perform pg_temp.check_true(not (select enabled from public.job_provider_controls where provider = 'usajobs')
    and not (select enabled from public.job_provider_controls where provider = 'adzuna'),
    'USAJOBS and Adzuna remain disabled');
  perform pg_temp.check_true((select relrowsecurity from pg_class where oid = 'public.job_provider_source_controls'::regclass)
    and not has_table_privilege('anon', 'public.job_provider_source_controls', 'select')
    and not has_table_privilege('authenticated', 'public.job_provider_source_controls', 'select')
    and has_function_privilege('service_role', 'public.authorize_job_provider_sources(uuid,text,text[])', 'execute')
    and not has_function_privilege('authenticated', 'public.authorize_job_provider_sources(uuid,text,text[])', 'execute')
    and not has_table_privilege('service_role', 'public.jsearch_quota_windows', 'update')
    and not has_table_privilege('authenticated', 'public.jsearch_quota_windows', 'select'),
    'Publisher authorization controls and lookup remain private and service-role-only');

  v_result := public.reserve_job_provider_request(gen_random_uuid(), 'jsearch');
  perform pg_temp.check_true(v_result->>'reason' = 'disabled', 'Disabled provider cannot reserve a request');
  v_result := public.authorize_job_provider_sources(gen_random_uuid(), 'jsearch', array['synthetic publisher']);
  perform pg_temp.check_true(v_result = '[]'::jsonb, 'Unreviewed publisher has no authorization');

  update public.job_provider_controls set enabled = true, permission_status = 'verified',
    subscription_expires_at = clock_timestamp() + interval '20 days', requests_per_minute = 5,
    requests_per_day = 50, requests_per_month = 1500 where provider = 'jsearch';
  insert into public.job_provider_source_controls(provider, source_key, display_name, permission_status,
    permission_basis, permission_expires_at, max_cache_retention_seconds, reviewed_at)
  values ('jsearch', 'synthetic publisher', 'Synthetic Publisher', 'verified', 'synthetic authorization fixture',
    clock_timestamp() + interval '10 days', 3600, clock_timestamp());

  v_result := public.authorize_job_provider_sources(gen_random_uuid(), 'jsearch', array['synthetic publisher', 'unlisted publisher']);
  perform pg_temp.check_true(jsonb_array_length(v_result) = 1 and v_result->0->>'source_key' = 'synthetic publisher',
    'Only the exact currently authorized publisher is returned');
  perform pg_temp.check_true(public.reserve_job_provider_request(v_owner, 'jsearch')->>'reason' = 'permission_required',
    'A provider reset date alone cannot activate upstream requests');
  insert into public.jsearch_quota_windows(quota_window, request_limit)
    values (tstzrange(clock_timestamp() - interval '1 day', clock_timestamp() + interval '1 day', '[)'), 1);
  perform pg_temp.expect_error($sql$insert into public.jsearch_quota_windows(quota_window, request_limit)
    values (tstzrange(clock_timestamp(), clock_timestamp() + interval '2 days', '[)'), 1)$sql$, '23P01');
  v_result := public.reserve_job_provider_request(v_owner, 'jsearch');
  perform pg_temp.check_true((v_result->>'allowed')::boolean and (v_result->>'request_before_ms')::bigint >
    extract(epoch from clock_timestamp()) * 1000, 'Verified account cycle allows one reservation with a short dispatch deadline');
  update public.job_provider_request_budget set minute_window = minute_window - interval '1 minute',
    day_window = day_window - 1, month_window = (month_window - interval '1 month')::date where provider = 'jsearch';
  v_result := public.reserve_job_provider_request(v_owner, 'jsearch');
  perform pg_temp.check_true(v_result->>'budget_window' = 'provider_cycle'
    and (select reserved_count = 1 from public.jsearch_quota_windows),
    'UTC month rollover cannot spend the same provider cycle twice');
  update public.jsearch_quota_windows
    set quota_window = tstzrange(lower(quota_window), clock_timestamp() + interval '20 seconds', '[)');
  perform pg_temp.check_true(public.reserve_job_provider_request(v_owner, 'jsearch')->>'reason' = 'permission_required',
    'Requests stop before the verified provider reset boundary');

  insert into public.jobs(source, external_id, title, company, location, description, url, workplace, provider_metadata)
  values ('JSearch', 'synthetic-job-authorized', 'Synthetic Analyst', 'Synthetic Employer', 'Portland, OR',
    'Synthetic authorized description.', 'https://example.test/apply', 'unknown',
    '{"jsearchPublisherKey":"synthetic publisher"}'::jsonb)
  returning id into v_job_id;
  perform pg_temp.check_true((select provider_permission_expires_at > clock_timestamp() from public.jobs where id = v_job_id),
    'Persisted listing is stamped with the earliest current provider/source permission expiry');
  insert into auth.users(id) values (v_owner), (v_stranger);
  insert into public.job_matches(job_id, user_id, fit_score, recommendation, reasons, gaps)
    values (v_job_id, v_owner, 70, 'maybe', '{}', '{}');
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  set local role authenticated;
  perform pg_temp.check_true(exists (select 1 from public.jobs where id = v_job_id),
    'Reviewed source is visible to the matched owner');
  perform set_config('request.jwt.claim.sub', v_stranger::text, true);
  perform pg_temp.check_true(not exists (select 1 from public.jobs where id = v_job_id),
    'JSearch source retains ownership isolation');
  reset role;

  insert into public.resumes(id, user_id, version, label, category, resume_text)
    values (v_resume_id, v_owner, 1, 'Synthetic résumé', 'Analyst', 'Synthetic résumé text');
  insert into public.applications(user_id, job_id, resume_id, draft_resume)
    values (v_owner, v_job_id, v_resume_id, 'Synthetic saved draft');
  set constraints applications_jsearch_permission_at_commit immediate;

  v_result := public.claim_job_provider_snapshot(v_owner, 'jsearch', repeat('b', 64));
  v_lease := (v_result->>'lease_id')::uuid;
  perform pg_temp.check_true(v_result->>'action' = 'refresh' and
    public.claim_job_provider_snapshot(v_owner, 'jsearch', repeat('b', 64))->>'action' = 'refreshing',
    'An in-flight lease is exclusive');
  perform public.complete_job_provider_snapshot(v_owner, 'jsearch', repeat('b', 64), v_lease, '[]'::jsonb);
  perform pg_temp.check_true(public.claim_job_provider_snapshot(v_owner, 'jsearch', repeat('b', 64))->>'action' = 'fresh',
    'Empty snapshots honor the refresh interval');
  insert into public.job_provider_query_cache(provider, cache_key, records, refreshed_at)
  values ('jsearch', repeat('a', 64), jsonb_build_array(
    jsonb_build_object('provider', 'jsearch', 'providerJobId', 'synthetic-authorized',
      'providerMetadata', jsonb_build_object('jsearchPublisherKey', 'synthetic publisher')),
    jsonb_build_object('provider', 'jsearch', 'providerJobId', 'synthetic-unlisted',
      'providerMetadata', jsonb_build_object('jsearchPublisherKey', 'unlisted publisher'))), clock_timestamp());
  perform pg_temp.check_true((select jsonb_array_length(records) = 1 and cache_expires_at <=
      (select permission_expires_at from public.job_provider_source_controls where provider = 'jsearch' and source_key = 'synthetic publisher')
    from public.job_provider_query_cache where provider = 'jsearch' and cache_key = repeat('a', 64)),
    'Database cache stores only the reviewed publisher and bounds retention by its authorization expiry');

  select cache_expires_at into v_expiry from public.job_provider_query_cache
    where provider = 'jsearch' and cache_key = repeat('a', 64);
  update public.job_provider_query_cache set cache_expires_at = clock_timestamp() - interval '1 second'
    where provider = 'jsearch' and cache_key = repeat('a', 64);
  v_result := public.claim_job_provider_snapshot(v_owner, 'jsearch', repeat('a', 64));
  perform pg_temp.check_true(v_expiry <= clock_timestamp() + interval '1 hour'
    and v_result->>'action' = 'fresh' and v_result->'records' = '[]'::jsonb,
    'Short content TTL suppresses expired rows while the six-hour query refresh fence stays in place');
  perform public.redact_jsearch_expired_content(clock_timestamp());
  perform pg_temp.check_true(public.claim_job_provider_snapshot(v_owner, 'jsearch', repeat('a', 64))->>'action' = 'fresh',
    'Retention cleanup preserves the query refresh fence');

  perform pg_temp.expect_error($sql$insert into public.jobs(source, external_id, title, company, location, description, url, workplace,
    provider_metadata) values ('JSearch', 'synthetic-unknown-publisher', 'Synthetic', 'Synthetic', 'Unknown', '',
    'https://example.test/apply', 'unknown', '{"jsearchPublisherKey":"unlisted publisher"}'::jsonb)$sql$, '23514');
  update public.job_provider_source_controls set permission_expires_at = clock_timestamp() - interval '1 second'
    where provider = 'jsearch' and source_key = 'synthetic publisher';
  perform pg_temp.check_true(public.authorize_job_provider_sources(gen_random_uuid(), 'jsearch', array['synthetic publisher']) = '[]'::jsonb,
    'Expired publisher authorization is rejected before matching or cache use');
  perform pg_temp.check_true(public.reserve_job_provider_request(gen_random_uuid(), 'jsearch')->>'reason' = 'permission_required',
    'No upstream reservation is allowed without at least one live publisher authorization');
  perform pg_temp.expect_error(format('update public.applications set draft_resume = %L where job_id = %L',
    'Unauthorized update', v_job_id), '23514');
  perform pg_temp.check_true((select draft_resume = 'Synthetic saved draft' from public.applications where job_id = v_job_id),
    'Publisher revocation blocks new draft writes and preserves the existing private draft');
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  set local role authenticated;
  perform pg_temp.check_true(not exists (select 1 from public.jobs where id = v_job_id),
    'Owner RLS hides revoked listing content before cleanup');
  reset role;
  perform public.redact_jsearch_expired_content(clock_timestamp());
  perform pg_temp.check_true((select provider_redacted_at is not null and description = '' and provider_metadata = '{}'::jsonb
      and external_id = 'redacted-' || id::text from public.jobs where id = v_job_id)
    and (select records = '[]'::jsonb from public.job_provider_query_cache where provider = 'jsearch' and cache_key = repeat('a', 64)),
    'Expired publisher authorization clears shared cache/listing content while preserving its job foreign-key anchor');

  update public.job_provider_controls set subscription_expires_at = clock_timestamp() - interval '1 second' where provider = 'jsearch';
  perform pg_temp.check_true(public.authorize_job_provider_sources(gen_random_uuid(), 'jsearch', array['synthetic publisher']) = '[]'::jsonb
    and public.reserve_job_provider_request(gen_random_uuid(), 'jsearch')->>'reason' = 'permission_required',
    'Expired subscription fails closed even if the database provider flag remains enabled');

  insert into public.jobs(source, external_id, title, company, location, description, url, workplace)
  values ('Jobicy', 'synthetic-unaffected', 'Synthetic Remote Role', 'Synthetic Employer', 'Remote · USA',
    'Synthetic Jobicy listing.', 'https://example.test/jobicy', 'remote');
  perform pg_temp.check_true(exists (select 1 from public.jobs where source = 'Jobicy' and external_id = 'synthetic-unaffected'),
    'Non-JSearch provider persistence remains unaffected');
end;
$$;

select 'ok 1 - JSearch authorization, budget, retention, and provider isolation' as tap;
rollback;
