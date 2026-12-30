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

create function pg_temp.expect_agent_draft_rejected(
  p_user_id uuid, p_run_id uuid, p_resume_id uuid, p_job_id uuid, p_recommendation text
) returns void language plpgsql as $$
declare
  v_constraint text;
begin
  begin
    perform public.persist_agent_result(
      p_user_id, p_run_id, p_resume_id, 'completed', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb,
      jsonb_build_array(jsonb_build_object(
        'job', jsonb_build_object(
          'id', p_job_id, 'fitScore', 60, 'recommendation', p_recommendation,
          'reasons', '[]'::jsonb, 'gaps', '[]'::jsonb, 'uncertainties', '[]'::jsonb
        ),
        'assessment', jsonb_build_object('assessment', 'Synthetic test assessment', 'verdict', 'review'),
        'draft', jsonb_build_object('resume', 'Synthetic new draft', 'cover_letter', 'Synthetic new letter')
      ))
    );
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'agent_run_jobs_draft_consistency_check' then return; end if;
    raise;
  end;
  raise exception 'Expected % draft persistence to be rejected by draft consistency constraint', p_recommendation;
end;
$$;

create function pg_temp.expect_constraint_error(p_statement text, p_expected_constraint text) returns void
language plpgsql as $$
declare
  v_constraint text;
begin
  begin
    execute p_statement;
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = p_expected_constraint then return; end if;
    raise exception 'Expected constraint %, received %', p_expected_constraint, v_constraint;
  end;
  raise exception 'Expected constraint %: %', p_expected_constraint, p_statement;
end;
$$;

create function pg_temp.normalized_himalayas_record(
  p_id text, p_title text, p_description text, p_expires_at timestamptz
) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'provider', 'himalayas', 'providerJobId', p_id, 'sourceAttribution', 'Himalayas',
    'title', p_title, 'company', 'Synthetic Employer', 'location', 'Remote · worldwide eligibility',
    'description', p_description, 'descriptionCompleteness', 'full',
    'originalUrl', 'https://himalayas.app/companies/example/jobs/' || p_id,
    'applicationUrl', 'https://jobs.example.test/' || p_id, 'publishedAt', null,
    'expiresAt', to_char(p_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'salaryMin', null, 'salaryMax', null,
    'salaryCurrency', null, 'salaryPeriod', null, 'category', 'Engineering', 'workplace', 'remote',
    'seniority', 'Entry level', 'employmentType', 'Full-time', 'geographicEligibility', 'Worldwide',
    'locationRestrictions', '[]'::jsonb, 'geographicEligibilityStatus', 'eligible',
    'availabilityCheckedAt', null
  );
$$;

select pg_temp.check_true((select relrowsecurity from pg_class where oid = 'public.job_provider_query_cache'::regclass),
  'shared provider query cache has RLS enabled');
select pg_temp.check_true(not has_table_privilege('authenticated', 'public.job_provider_query_cache', 'select')
    and not has_table_privilege('anon', 'public.job_provider_query_cache', 'select'),
  'provider snapshot cache cannot be read directly by public clients');
select pg_temp.check_true((select relrowsecurity from pg_class where oid = 'public.himalayas_listing_tombstones'::regclass)
    and not has_table_privilege('authenticated', 'public.himalayas_listing_tombstones', 'select')
    and not has_table_privilege('anon', 'public.himalayas_listing_tombstones', 'select'),
  'hashed closure tombstones are private and protected by RLS');
select pg_temp.check_true(exists (select 1 from cron.job
    where jobname = 'candid-fit-finder-himalayas-retention' and schedule = '*/5 * * * *'
      and command like '%redact_himalayas_listing_content%'),
  'expired-listing redaction is scheduled every five minutes');
select pg_temp.check_true(has_schema_privilege('postgres', 'cron', 'usage')
    and has_table_privilege('postgres', 'cron.job', 'select')
    and has_function_privilege('postgres', 'cron.schedule(text,text)', 'execute')
    and has_function_privilege('postgres', 'cron.unschedule(bigint)', 'execute'),
  'postgres can inspect and manage its schedule through pg_cron functions');
select pg_temp.check_true(not has_table_privilege('postgres', 'cron.job', 'insert')
    and not has_table_privilege('postgres', 'cron.job', 'update')
    and not has_table_privilege('postgres', 'cron.job', 'delete'),
  'postgres is not granted direct writes to pg_cron job metadata');
select pg_temp.check_true(not has_schema_privilege('anon', 'cron', 'usage')
    and not has_schema_privilege('authenticated', 'cron', 'usage')
    and not has_schema_privilege('service_role', 'cron', 'usage')
    and not has_schema_privilege('authenticator', 'cron', 'usage'),
  'application and API connection roles cannot reach the cron schema through direct or inherited grants');
select pg_temp.check_true(has_function_privilege('service_role', 'public.claim_job_provider_snapshot(uuid,text,text)', 'execute')
    and not has_function_privilege('authenticated', 'public.claim_job_provider_snapshot(uuid,text,text)', 'execute')
    and not has_function_privilege('anon', 'public.claim_job_provider_snapshot(uuid,text,text)', 'execute')
    and not has_function_privilege('authenticator', 'public.claim_job_provider_snapshot(uuid,text,text)', 'execute'),
  'snapshot RPC is service-role-only');
select pg_temp.check_true(not has_function_privilege('anon', 'public.guard_himalayas_job_match_content()', 'execute')
    and not has_function_privilege('authenticated', 'public.guard_himalayas_job_match_content()', 'execute')
    and not has_function_privilege('authenticator', 'public.guard_himalayas_job_match_content()', 'execute')
    and not has_function_privilege('service_role', 'public.guard_himalayas_job_match_content()', 'execute'),
  'job-match retention trigger has no effective EXECUTE grants to API or backend roles');
select pg_temp.check_true(not has_function_privilege('anon', 'public.guard_himalayas_agent_result_content()', 'execute')
    and not has_function_privilege('authenticated', 'public.guard_himalayas_agent_result_content()', 'execute')
    and not has_function_privilege('authenticator', 'public.guard_himalayas_agent_result_content()', 'execute')
    and not has_function_privilege('service_role', 'public.guard_himalayas_agent_result_content()', 'execute'),
  'agent-result retention trigger has no effective EXECUTE grants to API or backend roles');
select pg_temp.check_true(exists (
    select 1 from pg_catalog.pg_trigger as t
    where t.tgrelid = 'public.jobs'::regclass and t.tgname = 'jobs_clear_himalayas_provider_metadata'
      and not t.tgisinternal
  ) and not has_function_privilege('anon', 'public.clear_himalayas_provider_metadata()', 'execute')
    and not has_function_privilege('authenticated', 'public.clear_himalayas_provider_metadata()', 'execute')
    and not has_function_privilege('authenticator', 'public.clear_himalayas_provider_metadata()', 'execute')
    and not has_function_privilege('service_role', 'public.clear_himalayas_provider_metadata()', 'execute'),
  'Himalayas metadata is constrained by a non-callable database trigger');
select pg_temp.check_true(not has_function_privilege('anon', 'public.snapshot_himalayas_application_history()', 'execute')
    and not has_function_privilege('authenticated', 'public.snapshot_himalayas_application_history()', 'execute')
    and not has_function_privilege('authenticator', 'public.snapshot_himalayas_application_history()', 'execute')
    and not has_function_privilege('service_role', 'public.snapshot_himalayas_application_history()', 'execute'),
  'application history snapshot trigger is not directly executable by API or backend roles');
select pg_temp.check_true(not has_function_privilege('anon', 'public.initialize_original_fit_score()', 'execute')
    and not has_function_privilege('authenticated', 'public.initialize_original_fit_score()', 'execute')
    and not has_function_privilege('authenticator', 'public.initialize_original_fit_score()', 'execute')
    and not has_function_privilege('service_role', 'public.initialize_original_fit_score()', 'execute'),
  'score initialization trigger has no effective EXECUTE grants to API or backend roles');
select pg_temp.check_true((
    select not p.prosecdef
      and pg_catalog.pg_get_userbyid(p.proowner) not in ('anon', 'authenticated', 'authenticator', 'service_role')
      and exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
        where setting like 'search_path=%')
    from pg_catalog.pg_proc as p
    where p.oid = 'public.initialize_original_fit_score()'::regprocedure
  ), 'score initialization trigger has a protected owner and fixed search path');
select pg_temp.check_true((
    select bool_and(p.prosecdef
      and pg_catalog.pg_get_userbyid(p.proowner) not in ('anon', 'authenticated', 'authenticator', 'service_role')
      and exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) as cfg(setting)
        where setting like 'search_path=%'))
    from pg_catalog.pg_proc as p
    where p.oid in (
      'public.redact_himalayas_listing_content(text[],timestamptz)'::regprocedure,
      'public.guard_himalayas_job_match_content()'::regprocedure,
      'public.guard_himalayas_agent_result_content()'::regprocedure,
      'public.snapshot_himalayas_application_history()'::regprocedure,
      'public.claim_job_provider_snapshot(uuid,text,text)'::regprocedure,
      'public.complete_job_provider_snapshot(uuid,text,text,uuid,jsonb,text[])'::regprocedure,
      'public.release_job_provider_snapshot(uuid,text,text,uuid,text[])'::regprocedure,
      'public.record_job_search(uuid,uuid,jsonb)'::regprocedure,
      'public.persist_agent_result(uuid,uuid,uuid,text,jsonb,jsonb,jsonb,jsonb)'::regprocedure
    )
  ), 'retention and persistence SECURITY DEFINER functions have protected owners and fixed search paths');
select pg_temp.check_true(has_function_privilege('service_role', 'public.redact_himalayas_listing_content(text[],timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.redact_himalayas_listing_content(text[],timestamptz)', 'execute')
    and not has_function_privilege('anon', 'public.redact_himalayas_listing_content(text[],timestamptz)', 'execute')
    and not has_function_privilege('authenticator', 'public.redact_himalayas_listing_content(text[],timestamptz)', 'execute')
    and has_function_privilege('service_role', 'public.complete_job_provider_snapshot(uuid,text,text,uuid,jsonb,text[])', 'execute')
    and not has_function_privilege('authenticated', 'public.complete_job_provider_snapshot(uuid,text,text,uuid,jsonb,text[])', 'execute')
    and not has_function_privilege('anon', 'public.complete_job_provider_snapshot(uuid,text,text,uuid,jsonb,text[])', 'execute')
    and not has_function_privilege('authenticator', 'public.complete_job_provider_snapshot(uuid,text,text,uuid,jsonb,text[])', 'execute')
    and has_function_privilege('service_role', 'public.release_job_provider_snapshot(uuid,text,text,uuid,text[])', 'execute')
    and not has_function_privilege('authenticated', 'public.release_job_provider_snapshot(uuid,text,text,uuid,text[])', 'execute')
    and not has_function_privilege('anon', 'public.release_job_provider_snapshot(uuid,text,text,uuid,text[])', 'execute')
    and not has_function_privilege('authenticator', 'public.release_job_provider_snapshot(uuid,text,text,uuid,text[])', 'execute')
    and has_function_privilege('service_role', 'public.record_job_search(uuid,uuid,jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.record_job_search(uuid,uuid,jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.record_job_search(uuid,uuid,jsonb)', 'execute')
    and not has_function_privilege('authenticator', 'public.record_job_search(uuid,uuid,jsonb)', 'execute')
    and has_function_privilege('service_role', 'public.persist_agent_result(uuid,uuid,uuid,text,jsonb,jsonb,jsonb,jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.persist_agent_result(uuid,uuid,uuid,text,jsonb,jsonb,jsonb,jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.persist_agent_result(uuid,uuid,uuid,text,jsonb,jsonb,jsonb,jsonb)', 'execute')
    and not has_function_privilege('authenticator', 'public.persist_agent_result(uuid,uuid,uuid,text,jsonb,jsonb,jsonb,jsonb)', 'execute'),
  'retention and fenced completion RPCs are service-role-only');
select pg_temp.check_true(position('pg_advisory_xact_lock(4417094, 12)' in
      pg_get_functiondef('public.redact_himalayas_listing_content(text[],timestamptz)'::regprocedure)) > 0
    and position('pg_advisory_xact_lock(4417094, 12)' in
      pg_get_functiondef('public.record_job_search(uuid,uuid,jsonb)'::regprocedure)) > 0,
  'redaction and search persistence serialize tombstones against delayed upserts');

set local role anon;
select pg_temp.expect_error('select * from public.job_provider_query_cache', '42501');
select pg_temp.expect_error($q$select public.claim_job_provider_snapshot('00000000-0000-4000-8000-000000000001','himalayas',repeat('0',64))$q$, '42501');
select pg_temp.expect_error('select * from cron.job', '42501');
select pg_temp.expect_error('select * from cron.job_run_details', '42501');
select pg_temp.expect_error($q$select cron.schedule('* * * * *', 'select 1')$q$, '42501');
select pg_temp.expect_error('select cron.unschedule(1)', '42501');
select pg_temp.expect_error($q$insert into cron.job (schedule, command) values ('* * * * *', 'select 1')$q$, '42501');
select pg_temp.expect_error('update cron.job set active = false', '42501');
select pg_temp.expect_error('delete from cron.job', '42501');
select pg_temp.expect_error('delete from cron.job_run_details', '42501');
reset role;

set local role authenticated;
select pg_temp.expect_error('select * from cron.job', '42501');
select pg_temp.expect_error('select * from cron.job_run_details', '42501');
select pg_temp.expect_error($q$select cron.schedule('* * * * *', 'select 1')$q$, '42501');
select pg_temp.expect_error('select cron.unschedule(1)', '42501');
select pg_temp.expect_error($q$insert into cron.job (schedule, command) values ('* * * * *', 'select 1')$q$, '42501');
select pg_temp.expect_error('update cron.job set active = false', '42501');
select pg_temp.expect_error('delete from cron.job', '42501');
select pg_temp.expect_error('delete from cron.job_run_details', '42501');
reset role;

set local role service_role;
select pg_temp.expect_error('select * from cron.job', '42501');
select pg_temp.expect_error('select * from cron.job_run_details', '42501');
select pg_temp.expect_error($q$select cron.schedule('* * * * *', 'select 1')$q$, '42501');
select pg_temp.expect_error('select cron.unschedule(1)', '42501');
select pg_temp.expect_error($q$insert into cron.job (schedule, command) values ('* * * * *', 'select 1')$q$, '42501');
select pg_temp.expect_error('update cron.job set active = false', '42501');
select pg_temp.expect_error('delete from cron.job', '42501');
select pg_temp.expect_error('delete from cron.job_run_details', '42501');
reset role;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000012', 'himalayas-owner@example.test'),
  ('00000000-0000-4000-8000-000000000018', 'himalayas-other@example.test');
set local role service_role;
select pg_temp.expect_error($q$select public.claim_job_provider_snapshot(null::uuid,'himalayas',repeat('0',64))$q$, '42501');

do $$
declare
  v_user constant uuid := '00000000-0000-4000-8000-000000000012';
  v_claim jsonb;
  v_lease uuid;
  v_stale uuid;
  v_new_lease uuid;
  v_resume uuid;
  v_job uuid;
  v_application uuid;
  v_application_count integer;
  v_run uuid := '00000000-0000-4000-8000-000000000013';
  v_late_run uuid := '00000000-0000-4000-8000-000000000014';
  v_legacy_late_run uuid := '00000000-0000-4000-8000-000000000015';
  v_review_draft_run uuid := '00000000-0000-4000-8000-000000000016';
  v_skip_draft_run uuid := '00000000-0000-4000-8000-000000000017';
  v_update_draft_run uuid := '00000000-0000-4000-8000-000000000019';
  v_open_job uuid;
  v_expired_job uuid;
  v_checked timestamptz := clock_timestamp();
begin
  perform pg_temp.check_true(exists (
    select 1 from public.job_provider_controls where provider = 'himalayas' and not enabled
      and permission_status = 'review_required' and requests_per_minute = 6
      and requests_per_day = 200 and requests_per_month = 3000
      and minimum_refresh_interval_seconds = 14400
  ), 'Himalayas starts disabled behind permission review with the configured shared limits');
  perform pg_temp.check_true(not (select enabled from public.job_provider_controls where provider = 'adzuna'),
    'Adzuna remains disabled by database provider control');
  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('a', 64));
  perform pg_temp.check_true(not (v_claim->>'allowed')::boolean and v_claim->>'reason' = 'disabled',
    'disabled database gate blocks a refresh');
  update public.job_provider_controls set enabled = true, permission_status = 'review_required' where provider = 'himalayas';
  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('a', 64));
  perform pg_temp.check_true(not (v_claim->>'allowed')::boolean and v_claim->>'reason' = 'permission_required',
    'enabled provider still cannot bypass the permission gate');

  update public.job_provider_controls set permission_status = 'verified' where provider = 'himalayas';
  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('a', 64));
  perform pg_temp.check_true((v_claim->>'allowed')::boolean and v_claim->>'action' = 'refresh',
    'verified first caller receives a refresh lease');
  v_lease := (v_claim->>'lease_id')::uuid;
  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('a', 64));
  perform pg_temp.check_true((v_claim->>'allowed')::boolean and v_claim->>'action' = 'refreshing',
    'a second caller cannot start a concurrent refresh');

  v_claim := public.complete_job_provider_snapshot(v_user, 'himalayas', repeat('a', 64), v_lease,
    jsonb_build_array(pg_temp.normalized_himalayas_record(
      'synthetic-1', 'Synthetic Software Engineer', 'Synthetic normalized provider description',
      v_checked + interval '1 day')));
  perform pg_temp.check_true(jsonb_array_length(v_claim) = 1
      and v_claim->0->>'providerJobId' = 'synthetic-1'
      and (v_claim->0->>'expiresAt')::timestamptz > clock_timestamp(),
    'completion retains a normalized record with a valid future expiry');
  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('a', 64));
  perform pg_temp.check_true(v_claim->>'action' = 'fresh' and jsonb_array_length(v_claim->'records') = 1,
    'successful snapshots are reused within the provider refresh interval (action=' ||
      coalesce(v_claim->>'action', 'missing') || ', records=' ||
      coalesce(jsonb_array_length(v_claim->'records')::text, 'missing') || ')');

  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('b', 64));
  perform public.complete_job_provider_snapshot(v_user, 'himalayas', repeat('b', 64),
    (v_claim->>'lease_id')::uuid,
    jsonb_build_array(
      pg_temp.normalized_himalayas_record('expired', 'Expired synthetic role', 'expired synthetic description',
        v_checked - interval '1 day'),
      pg_temp.normalized_himalayas_record('current', 'Current synthetic role', 'current synthetic description',
        v_checked + interval '1 day')
    ));
  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('b', 64));
  perform pg_temp.check_true(v_claim->>'action' = 'fresh' and jsonb_array_length(v_claim->'records') = 1
      and v_claim->'records'->0->>'providerJobId' = 'current',
    'expired listing content is removed from a reused shared snapshot');

  update public.job_provider_query_cache set refreshed_at = clock_timestamp() - interval '4 hours',
    refresh_lease_until = null, refresh_lease_id = null, retry_after_at = null
    where provider = 'himalayas' and cache_key = repeat('a', 64);
  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('a', 64));
  v_stale := (v_claim->>'lease_id')::uuid;
  update public.job_provider_query_cache set refresh_lease_until = clock_timestamp() - interval '1 second'
    where provider = 'himalayas' and cache_key = repeat('a', 64);
  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('a', 64));
  v_new_lease := (v_claim->>'lease_id')::uuid;
  perform pg_temp.check_true(v_claim->>'action' = 'refresh' and v_new_lease <> v_stale,
    'expired lease is replaced by a new fencing token');
  begin
    perform public.complete_job_provider_snapshot(v_user, 'himalayas', repeat('a', 64), v_stale, '[]');
    raise exception 'Expected stale lease rejection';
  exception when sqlstate '55000' then null;
  end;

  insert into public.resumes (user_id, version, label, category, resume_text)
  values (v_user, 1, 'Synthetic original', 'Software Engineer', 'Synthetic candidate evidence') returning id into v_resume;
  insert into public.jobs (source, external_id, title, company, location, description, url, workplace,
      source_attribution, application_url, source_url, provider_expires_at, provider_metadata)
  values ('Himalayas', 'synthetic-closed', 'Software Engineer', 'Example', 'Remote', 'Synthetic listing',
      'https://apply.example.test/role', 'remote', 'Himalayas', 'https://apply.example.test/role',
      'https://himalayas.app/companies/example/jobs/synthetic-closed', v_checked + interval '1 day',
      jsonb_build_object('descriptionCopy', 'synthetic restricted content')) returning id into v_job;
  perform pg_temp.check_true((select provider_metadata = '{}'::jsonb from public.jobs where id = v_job),
    'new Himalayas listing metadata is discarded even when an alternate writer supplies it');
  update public.jobs set provider_metadata = jsonb_build_object('lateCopy', 'delayed synthetic content') where id = v_job;
  perform pg_temp.check_true((select provider_metadata = '{}'::jsonb from public.jobs where id = v_job),
    'an active Himalayas listing cannot acquire generic metadata through a later update');
  update public.jobs set updated_at = v_checked - interval '1 second' where id = v_job;
  insert into public.job_matches (user_id, job_id, resume_id, status, fit_score, recommendation, reasons, gaps)
  values (v_user, v_job, v_resume, 'saved', 70, 'maybe', '{}', '{}');
  insert into public.applications (user_id, job_id, resume_id, status, draft_resume, draft_cover_letter,
      approved_at, approved_resume_id, approved_draft_version)
  values (v_user, v_job, v_resume, 'approved', 'User-reviewed résumé draft', 'User-reviewed cover letter',
      v_checked, v_resume, 0) returning id into v_application;
  perform pg_temp.check_true(exists (select 1 from public.applications where id = v_application
      and job_title_snapshot = 'Software Engineer' and company_snapshot = 'Example'
      and source_attribution_snapshot = 'Himalayas'
      and application_url_snapshot = 'https://apply.example.test/role'),
    'application creation snapshots trusted title, company, provider attribution and exact application URL');
  update public.applications set job_title_snapshot = 'Forged title', company_snapshot = 'Forged company',
    source_attribution_snapshot = 'Forged provider', application_url_snapshot = 'https://attacker.example/'
    where id = v_application;
  perform pg_temp.check_true(exists (select 1 from public.applications where id = v_application
      and job_title_snapshot = 'Software Engineer' and company_snapshot = 'Example'
      and source_attribution_snapshot = 'Himalayas'
      and application_url_snapshot = 'https://apply.example.test/role'),
    'application snapshot fields remain immutable during later updates');
  insert into public.agent_runs (id, user_id, operation, status, completed_at)
  values (v_run, v_user, 'run-agent', 'completed', v_checked);
  insert into public.agent_run_results (run_id, user_id, resume_id, status, request, usage, events)
  values (v_run, v_user, v_resume, 'completed', '{}', '{}', '[]');
  insert into public.agent_run_jobs (user_id, run_id, job_id, rank, fit_score, recommendation,
      reasons, gaps, uncertainties, assessment, verdict, draft_resume, draft_cover_letter)
  values (v_user, v_run, v_job, 1, 72, 'apply', array['Synthetic listing requirement'], '{}', '{}',
      'Synthetic listing-derived assessment', 'proceed', 'Agent-reviewed draft', 'Agent-reviewed letter');
  perform pg_temp.check_true(exists (select 1 from public.agent_run_jobs where run_id = v_run and job_id = v_job
      and job_title_snapshot = 'Software Engineer' and company_snapshot = 'Example'
      and source_attribution_snapshot = 'Himalayas'
      and application_url_snapshot = 'https://apply.example.test/role'),
    'new agent drafts receive the same trusted private history snapshot');
  update public.agent_run_jobs set job_title_snapshot = 'Forged title', company_snapshot = 'Forged company',
    source_attribution_snapshot = 'Forged provider', application_url_snapshot = 'https://attacker.example/'
    where run_id = v_run and job_id = v_job;
  perform pg_temp.check_true(exists (select 1 from public.agent_run_jobs where run_id = v_run and job_id = v_job
      and job_title_snapshot = 'Software Engineer' and company_snapshot = 'Example'
      and source_attribution_snapshot = 'Himalayas'
      and application_url_snapshot = 'https://apply.example.test/role'),
    'agent snapshot fields remain immutable during later updates');

  -- The row marker is not proof of redaction. A service payload that proposes
  -- Review or Skip with a new draft for an active listing must fail, even if
  -- the direct table write also forges provider_listing_redacted_at.
  insert into public.jobs (source, external_id, title, company, location, description, url, workplace,
      source_attribution, application_url, source_url, provider_expires_at)
  values ('Himalayas', 'synthetic-open-draft', 'Synthetic Open Role', 'Example', 'Remote', 'Active synthetic listing',
      'https://apply.example.test/open', 'remote', 'Himalayas', 'https://apply.example.test/open',
      'https://himalayas.app/companies/example/jobs/synthetic-open-draft', v_checked + interval '1 day')
    returning id into v_open_job;
  insert into public.job_matches (user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps)
  values (v_user, v_open_job, v_resume, 60, 'maybe', '{}', '{}');
  insert into public.agent_runs (id, user_id, operation, status)
  values (v_review_draft_run, v_user, 'run-agent', 'running'),
    (v_skip_draft_run, v_user, 'run-agent', 'running');
  perform pg_temp.expect_agent_draft_rejected(v_user, v_review_draft_run, v_resume, v_open_job, 'maybe');
  perform pg_temp.expect_agent_draft_rejected(v_user, v_skip_draft_run, v_resume, v_open_job, 'skip');
  perform pg_temp.check_true(not exists (select 1 from public.agent_run_jobs
      where run_id in (v_review_draft_run, v_skip_draft_run)),
    'ordinary Review and Skip runs cannot persist drafts for active listings');
  insert into public.agent_runs (id, user_id, operation, status)
  values (v_update_draft_run, v_user, 'run-agent', 'running');
  insert into public.agent_run_results (run_id, user_id, resume_id, status, request, usage, events)
  values (v_update_draft_run, v_user, v_resume, 'completed', '{}', '{}', '[]');
  insert into public.agent_run_jobs (user_id, run_id, job_id, rank, fit_score, recommendation,
      reasons, gaps, uncertainties)
  values (v_user, v_update_draft_run, v_open_job, 1, 60, 'maybe', '{}', '{}', '{}');
  update public.agent_run_jobs set recommendation = 'apply',
      assessment = 'Synthetic assessment', verdict = 'proceed',
      draft_resume = 'Synthetic draft added on update', draft_cover_letter = 'Synthetic letter added on update'
    where run_id = v_update_draft_run and job_id = v_open_job;
  perform pg_temp.check_true(exists (select 1 from public.agent_run_jobs where run_id = v_update_draft_run
      and job_id = v_open_job and draft_resume = 'Synthetic draft added on update'
      and job_title_snapshot = 'Synthetic Open Role' and company_snapshot = 'Example'
      and source_attribution_snapshot = 'Himalayas' and application_url_snapshot = 'https://apply.example.test/open'),
    'an agent draft added by an update receives a snapshot exactly once from the active listing');
  perform pg_temp.expect_constraint_error(format(
    'insert into public.agent_run_jobs (user_id,run_id,job_id,rank,fit_score,original_fit_score,recommendation,assessment,verdict,draft_resume,draft_cover_letter,provider_listing_redacted_at) values (%L::uuid,%L::uuid,%L::uuid,1,60,60,''maybe'',''Synthetic assessment'',''review'',''Synthetic forged draft'',''Synthetic forged letter'',%L::timestamptz)',
    v_user, v_review_draft_run, v_open_job, v_checked), 'agent_run_jobs_draft_consistency_check');
  insert into public.agent_run_results (run_id, user_id, resume_id, status, request, usage, events)
  values (v_skip_draft_run, v_user, v_resume, 'completed', '{}', '{}', '[]');
  perform pg_temp.expect_constraint_error(format(
    'insert into public.agent_run_jobs (user_id,run_id,job_id,rank,fit_score,original_fit_score,recommendation,assessment,verdict,draft_resume,draft_cover_letter,provider_listing_redacted_at) values (%L::uuid,%L::uuid,%L::uuid,1,60,60,''skip'',''Synthetic assessment'',''review'',''Synthetic forged draft'',''Synthetic forged letter'',%L::timestamptz)',
    v_user, v_skip_draft_run, v_open_job, v_checked), 'agent_run_jobs_draft_consistency_check');
  perform pg_temp.check_true(not exists (select 1 from public.agent_run_jobs where run_id = v_review_draft_run),
    'a client-controlled redaction timestamp cannot grant the Review retained-draft exception');
  perform pg_temp.check_true(not exists (select 1 from public.agent_run_jobs where run_id = v_skip_draft_run),
    'a client-controlled redaction timestamp cannot grant the Skip retained-draft exception');

  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('d', 64));
  v_new_lease := (v_claim->>'lease_id')::uuid;
  v_stale := (v_claim->>'lease_id')::uuid;
  update public.job_provider_query_cache set refresh_lease_until = clock_timestamp() - interval '1 second'
    where provider = 'himalayas' and cache_key = repeat('d', 64);
  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('d', 64));
  v_new_lease := (v_claim->>'lease_id')::uuid;
  perform pg_temp.check_true(v_claim->>'action' = 'refresh' and v_new_lease <> v_stale,
    'a stale-closure scenario receives a distinct replacement lease');
  begin
    perform public.complete_job_provider_snapshot(v_user, 'himalayas', repeat('d', 64), v_stale,
      '[]'::jsonb, array['synthetic-closed']);
    raise exception 'Expected stale closure lease rejection';
  exception when sqlstate '55000' then null;
  end;
  perform pg_temp.check_true((select provider_redacted_at is null and description = 'Synthetic listing'
      from public.jobs where id = v_job),
    'a stale lease cannot partially redact a listing before fenced completion fails');
  perform public.release_job_provider_snapshot(v_user, 'himalayas', repeat('d', 64), v_stale,
    array['synthetic-closed']);
  perform pg_temp.check_true((select provider_redacted_at is not null and description = '' from public.jobs where id = v_job)
      and (select refresh_lease_id = v_new_lease from public.job_provider_query_cache
        where provider = 'himalayas' and cache_key = repeat('d', 64)),
    'release after a failed completion still commits authoritative closure redaction without releasing a newer lease');

  -- Put closed content in more than one query snapshot to verify shared-cache
  -- removal is global, not limited to the query currently being refreshed.
  update public.job_provider_query_cache set records = jsonb_build_array(
    pg_temp.normalized_himalayas_record('synthetic-closed', 'private listing title', 'private listing body',
      v_checked + interval '1 day'),
    pg_temp.normalized_himalayas_record('synthetic-open', 'open title', 'open body', v_checked + interval '1 day'))
  where provider = 'himalayas' and cache_key = repeat('b', 64);
  v_claim := public.claim_job_provider_snapshot(v_user, 'himalayas', repeat('c', 64));
  perform public.complete_job_provider_snapshot(v_user, 'himalayas', repeat('c', 64),
    (v_claim->>'lease_id')::uuid, '[]'::jsonb, array['synthetic-closed']);
  perform pg_temp.check_true((select provider_redacted_at is not null from public.jobs where id = v_job)
      and (select description = '' and url = '' and application_url is null and source_url is null
        and title = 'Listing details removed' and external_id like 'redacted-%'
        from public.jobs where id = v_job),
    'confirmed closure redacts provider listing content and URLs but keeps the job row');
  update public.jobs set provider_metadata = jsonb_build_object('lateCopy', 'post-redaction synthetic content') where id = v_job;
  perform pg_temp.check_true((select provider_metadata = '{}'::jsonb from public.jobs where id = v_job),
    'a delayed write cannot restore Himalayas metadata after closure redaction');
  perform pg_temp.check_true(exists (select 1 from public.himalayas_listing_tombstones
      where external_id_hash = encode(pg_catalog.sha256(convert_to('synthetic-closed', 'UTF8')), 'hex'))
      and not exists (select 1 from public.himalayas_listing_tombstones where external_id_hash = 'synthetic-closed'),
    'concurrency tombstones retain only a one-way provider-ID digest');
  perform pg_temp.check_true(not exists (select 1 from public.job_provider_query_cache as c,
      lateral jsonb_array_elements(c.records) as item(value)
      where c.provider = 'himalayas' and item.value->>'providerJobId' = 'synthetic-closed')
      and exists (select 1 from public.job_provider_query_cache as c, lateral jsonb_array_elements(c.records) as item(value)
      where c.provider = 'himalayas' and item.value->>'providerJobId' = 'synthetic-open'),
    'confirmed closed listing is removed from every shared snapshot while unrelated entries remain');
  v_claim := public.complete_job_provider_snapshot(v_user, 'himalayas', repeat('d', 64), v_new_lease,
    jsonb_build_array(pg_temp.normalized_himalayas_record('synthetic-closed', 'Late synthetic role',
      'late synthetic body', v_checked + interval '1 day')));
  perform pg_temp.check_true(jsonb_array_length(v_claim) = 0,
    'a concurrent title query cannot reinsert a tombstoned closed provider ID');
  perform pg_temp.check_true(jsonb_array_length(public.record_job_search(v_user, v_resume,
      jsonb_build_array(jsonb_build_object('source', 'Himalayas', 'externalId', 'synthetic-closed')))) = 0,
    'a stale search persistence request cannot recreate tombstoned provider content');
  perform pg_temp.check_true(jsonb_array_length(public.record_job_search(v_user, v_resume,
      jsonb_build_array(jsonb_build_object('source', 'Himalayas', 'externalId', 'synthetic-closed',
        'fitScore', 63, 'originalFitScore', 88, 'eligibilityPenalty', 25,
        'eligibilityPenalties', jsonb_build_array(jsonb_build_object('requirement', 'Synthetic', 'points', 25)),
        'eligibilityAssessment', jsonb_build_object('status', 'unknown'))))) = 0,
    'eligibility-aware late search persistence cannot recreate tombstoned provider content');
  perform pg_temp.check_true(exists (select 1 from public.applications where id = v_application and status = 'approved'
      and draft_resume = 'User-reviewed résumé draft' and draft_cover_letter = 'User-reviewed cover letter'
      and approved_resume_id = v_resume and approved_draft_version = 0)
      and exists (select 1 from public.job_matches where user_id = v_user and job_id = v_job and status = 'saved'
        and fit_score = 0 and original_fit_score = 0 and eligibility_penalty = 0
        and eligibility_penalties = '[]'::jsonb and eligibility_assessment = '{}'::jsonb
        and reasons = '{}' and gaps = '{}'),
    'redaction preserves application drafts, approval references and saved-job status while clearing derived assessment');
  perform pg_temp.check_true(exists (select 1 from public.agent_run_jobs where run_id = v_run and job_id = v_job
      and provider_listing_redacted_at is not null and fit_score = 0 and original_fit_score = 0
      and eligibility_penalty = 0 and eligibility_penalties = '[]'::jsonb
      and eligibility_assessment = '{}'::jsonb and recommendation = 'maybe'
      and reasons = '{}' and assessment = 'Listing details removed after provider retention review.'
      and verdict = 'review' and draft_resume = 'Agent-reviewed draft' and draft_cover_letter = 'Agent-reviewed letter'),
    'redaction clears stored listing assessment details but preserves agent-generated drafts and run references');
  perform public.redact_himalayas_listing_content(array['synthetic-closed'], v_checked + interval '1 second');
  perform pg_temp.check_true(exists (select 1 from public.job_matches where user_id = v_user and job_id = v_job
      and fit_score = 0 and original_fit_score = 0 and eligibility_penalty = 0
      and eligibility_penalties = '[]'::jsonb and eligibility_assessment = '{}'::jsonb
      and recommendation = 'maybe' and status = 'saved')
      and exists (select 1 from public.applications where id = v_application and status = 'approved'
        and draft_resume = 'User-reviewed résumé draft' and draft_cover_letter = 'User-reviewed cover letter'
        and job_title_snapshot = 'Software Engineer' and company_snapshot = 'Example'
        and source_attribution_snapshot = 'Himalayas'
        and application_url_snapshot = 'https://apply.example.test/role'),
    'repeated redaction is idempotent and retains the saved state and user-approved materials');
  update public.job_matches set fit_score = 70, original_fit_score = 70, eligibility_penalty = 0,
    eligibility_penalties = '[]'::jsonb,
    eligibility_assessment = jsonb_build_object('status', 'eligible'), recommendation = 'apply',
    reasons = array['Late listing evidence'], gaps = '{}', required_skills = array['Python'],
    preferred_skills = '{}', uncertainties = '{}'
  where user_id = v_user and job_id = v_job;
  perform pg_temp.check_true(exists (select 1 from public.job_matches where user_id = v_user and job_id = v_job
      and fit_score = 0 and original_fit_score = 0 and eligibility_penalty = 0
      and eligibility_penalties = '[]'::jsonb and eligibility_assessment = '{}'::jsonb
      and recommendation = 'maybe' and status = 'saved' and reasons = '{}' and gaps = '{}'
      and required_skills = '{}' and preferred_skills = '{}' and uncertainties = '{}'),
    'direct updates cannot restore score evidence or Apply recommendation after redaction');
  -- Keep the known fixture UUID for the authenticated RPC check below. The
  -- redacted job itself is intentionally hidden by active-job RLS, so a
  -- caller-side SELECT would pass NULL and only exercise the RPC's existence
  -- guard instead of its lifecycle trigger.
  perform pg_catalog.set_config('test.himalayas_closed_job_id', v_job::text, true);

  insert into public.agent_runs (id, user_id, operation, status)
  values (v_late_run, v_user, 'run-agent', 'running');
  perform public.persist_agent_result(v_user, v_late_run, v_resume, 'completed', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb,
    jsonb_build_array(jsonb_build_object(
      'job', jsonb_build_object('id', v_job, 'fitScore', 63, 'originalFitScore', 88,
        'eligibilityPenalty', 25, 'eligibilityPenalties', jsonb_build_array(jsonb_build_object(
          'requirement', 'Synthetic eligibility requirement', 'points', 25)),
        'eligibilityAssessment', jsonb_build_object('status', 'unknown', 'checks', '[]'::jsonb,
          'conflicts', '[]'::jsonb, 'unresolved', jsonb_build_array('Synthetic eligibility requirement')),
        'recommendation', 'apply', 'reasons', jsonb_build_array('Late provider-derived reason'), 'gaps', '[]'::jsonb, 'uncertainties', '[]'::jsonb),
      'assessment', jsonb_build_object('assessment', 'Late provider-derived assessment', 'verdict', 'proceed'),
      'draft', jsonb_build_object('resume', 'Late user draft', 'cover_letter', 'Late user letter')
    )));
  perform pg_temp.check_true(exists (select 1 from public.agent_run_jobs where run_id = v_late_run and job_id = v_job
      and provider_listing_redacted_at is not null and fit_score = 0 and original_fit_score = 0
      and eligibility_penalty = 0 and eligibility_penalties = '[]'::jsonb
      and eligibility_assessment = '{}'::jsonb and recommendation = 'maybe' and reasons = '{}'
      and assessment = 'Listing details removed after provider retention review.' and verdict = 'review'
      and draft_resume = 'Late user draft' and draft_cover_letter = 'Late user letter'),
    'a delayed agent persistence cannot restore listing-derived assessment details after redaction');
  update public.agent_run_jobs set fit_score = 88, original_fit_score = 88, eligibility_penalty = 0,
    eligibility_penalties = '[]'::jsonb, eligibility_assessment = jsonb_build_object('status', 'eligible'),
    recommendation = 'apply', reasons = array['Late agent reason'], gaps = array['Late agent gap'],
    uncertainties = array['Late agent uncertainty'], assessment = 'Late update assessment', verdict = 'proceed'
  where run_id = v_late_run and job_id = v_job;
  perform pg_temp.check_true(exists (select 1 from public.agent_run_jobs where run_id = v_late_run and job_id = v_job
      and fit_score = 0 and original_fit_score = 0 and eligibility_penalty = 0
      and eligibility_penalties = '[]'::jsonb and eligibility_assessment = '{}'::jsonb
      and recommendation = 'maybe' and reasons = '{}' and gaps = '{}' and uncertainties = '{}'
      and assessment = 'Listing details removed after provider retention review.'
      and verdict = 'review' and draft_resume = 'Late user draft' and draft_cover_letter = 'Late user letter'),
    'updates to an already-redacted agent result remain non-actionable and preserve user drafts');

  insert into public.agent_runs (id, user_id, operation, status)
  values (v_legacy_late_run, v_user, 'run-agent', 'running');
  perform public.persist_agent_result(v_user, v_legacy_late_run, v_resume, 'completed', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb,
    jsonb_build_array(jsonb_build_object(
      'job', jsonb_build_object('id', v_job, 'fitScore', 88, 'recommendation', 'apply',
        'reasons', jsonb_build_array('Late legacy provider-derived reason'), 'gaps', '[]'::jsonb, 'uncertainties', '[]'::jsonb),
      'assessment', jsonb_build_object('assessment', 'Late legacy listing assessment', 'verdict', 'proceed'),
      'draft', jsonb_build_object('resume', 'Late legacy user draft', 'cover_letter', 'Late legacy user letter')
    )));
  perform pg_temp.check_true(exists (select 1 from public.agent_run_jobs where run_id = v_legacy_late_run and job_id = v_job
      and provider_listing_redacted_at is not null and fit_score = 0 and original_fit_score = 0
      and eligibility_penalty = 0 and eligibility_penalties = '[]'::jsonb
      and eligibility_assessment = '{}'::jsonb and recommendation = 'maybe' and reasons = '{}'
      and assessment = 'Listing details removed after provider retention review.' and verdict = 'review'
      and draft_resume = 'Late legacy user draft' and draft_cover_letter = 'Late legacy user letter'),
    'late legacy agent payloads are sanitized while user drafts remain intact');
  select count(*) into v_application_count from public.applications
    where user_id = v_user and job_id = v_job;
  perform pg_temp.check_true(v_application_count = 1 and exists (
      select 1 from public.applications where id = v_application and status = 'approved'
        and approved_at is not null and approved_resume_id = v_resume and approved_draft_version = 0
        and draft_resume = 'User-reviewed résumé draft' and draft_cover_letter = 'User-reviewed cover letter'
    ), 'late agent writes cannot create or alter application drafts or approvals');

  insert into public.jobs (source, external_id, title, company, location, description, url, workplace,
      source_attribution, application_url, source_url, provider_expires_at, provider_metadata)
  values ('Himalayas', 'synthetic-expired', 'Expired Engineer', 'Example', 'Remote', 'expired provider content',
      'https://apply.example.test/expired', 'remote', 'Himalayas', 'https://apply.example.test/expired',
      'https://himalayas.app/companies/example/jobs/synthetic-expired', v_checked - interval '1 second',
      jsonb_build_object('descriptionCopy', 'expired synthetic content'))
    returning id into v_expired_job;
  update public.job_provider_query_cache set records = jsonb_build_array(
    pg_temp.normalized_himalayas_record('synthetic-expired', 'Expired Engineer', 'expired synthetic provider content',
      v_checked - interval '1 second'))
  where provider = 'himalayas' and cache_key = repeat('b', 64);
  perform public.redact_himalayas_listing_content('{}'::text[], v_checked);
  perform pg_temp.check_true((select provider_redacted_at is not null and description = '' and title = 'Listing details removed'
        and provider_metadata = '{}'::jsonb from public.jobs where id = v_expired_job)
      and not exists (select 1 from public.job_provider_query_cache as c, lateral jsonb_array_elements(c.records) as item(value)
        where c.provider = 'himalayas' and item.value->>'providerJobId' = 'synthetic-expired'),
    'expiry sweep redacts persisted job content and prunes expired entries from all shared snapshots');
  update public.jobs set provider_metadata = jsonb_build_object('lateCopy', 'post-expiry synthetic content')
    where id = v_expired_job;
  perform pg_temp.check_true((select provider_metadata = '{}'::jsonb from public.jobs where id = v_expired_job),
    'a delayed write cannot restore Himalayas metadata after expiry redaction');
  insert into public.jobs (source, external_id, title, company, location, description, url, workplace,
      provider_metadata)
    values ('Jobicy', 'synthetic-unaffected-provider', 'Synthetic role', 'Example', 'Remote', 'Synthetic description',
      'https://jobs.example.test/jobicy', 'remote', jsonb_build_object('providerSpecific', 'preserve-me'));
  perform pg_temp.check_true((select provider_metadata = jsonb_build_object('providerSpecific', 'preserve-me')
      from public.jobs where source = 'Jobicy' and external_id = 'synthetic-unaffected-provider'),
    'the Himalayas metadata retention rule leaves other providers metadata intact');
  perform pg_temp.check_true(not exists (select 1 from public.jobs
      where lower(btrim(source)) = 'himalayas' and provider_metadata is distinct from '{}'::jsonb),
    'every Himalayas row has empty generic metadata after migration cleanup and lifecycle writes');
end;
$$;

-- Verify normal authenticated application creation, owner-only snapshot reads,
-- and that clients cannot forge or edit private snapshot fields.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000012';
select (public.create_application(
  (select id from public.jobs where source = 'Himalayas' and external_id = 'synthetic-open-draft'),
  (select id from public.resumes where user_id = '00000000-0000-4000-8000-000000000012' limit 1)
)).id;
select pg_temp.check_true(exists (select 1 from public.applications as a join public.jobs as j on j.id = a.job_id
    where a.user_id = '00000000-0000-4000-8000-000000000012' and j.external_id = 'synthetic-open-draft'
      and a.job_title_snapshot = 'Synthetic Open Role' and a.company_snapshot = 'Example'
      and a.source_attribution_snapshot = 'Himalayas' and a.application_url_snapshot = 'https://apply.example.test/open'),
  'authenticated create_application receives a trusted snapshot for an active listing');
select pg_temp.expect_error($q$select public.create_application(
  current_setting('test.himalayas_closed_job_id')::uuid,
  (select id from public.resumes where user_id = '00000000-0000-4000-8000-000000000012' limit 1))$q$, '23514');
select pg_temp.expect_error($q$update public.applications set job_title_snapshot = 'Forged title' where user_id = '00000000-0000-4000-8000-000000000012'$q$, '42501');
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000018';
select pg_temp.check_true(not exists (select 1 from public.applications where user_id = '00000000-0000-4000-8000-000000000012')
    and not exists (select 1 from public.agent_run_jobs as arj join public.agent_runs as ar on ar.id = arj.run_id
      where ar.user_id = '00000000-0000-4000-8000-000000000012'),
  'another authenticated user cannot read private application or agent-history snapshots');
reset role;

select 'ok 1 - Himalayas activation, RLS, fenced cache, fair reconciliation, redaction, and application history' as tap;
rollback;
