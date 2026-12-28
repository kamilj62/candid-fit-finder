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

select pg_temp.check_true(exists (
  select 1 from public.job_provider_controls
  where provider = 'usajobs' and not enabled and permission_status = 'review_required'
    and requests_per_minute = 6 and requests_per_day = 200 and requests_per_month = 3000
), 'USAJOBS starts disabled behind permission review with bounded configurable budgets');
select pg_temp.check_true(not (select enabled from public.job_provider_controls where provider = 'adzuna'),
  'Adzuna remains disabled by migration 012');
select pg_temp.check_true(exists (select 1 from public.job_provider_controls where provider = 'jobicy'),
  'Jobicy provider control remains present; activation is environment-specific');
select pg_temp.check_true((select relrowsecurity from pg_class where oid = 'public.job_provider_query_cache'::regclass)
    and not has_table_privilege('anon', 'public.job_provider_query_cache', 'select')
    and not has_table_privilege('authenticated', 'public.job_provider_query_cache', 'select'),
  'USAJOBS shares the private provider-neutral cache without exposing it to clients');
select pg_temp.check_true(has_function_privilege('service_role', 'public.claim_job_provider_snapshot(uuid,text,text)', 'execute')
    and not has_function_privilege('anon', 'public.claim_job_provider_snapshot(uuid,text,text)', 'execute')
    and not has_function_privilege('authenticated', 'public.claim_job_provider_snapshot(uuid,text,text)', 'execute')
    and has_function_privilege('service_role', 'public.reserve_job_provider_request(uuid,text)', 'execute')
    and not has_function_privilege('authenticated', 'public.reserve_job_provider_request(uuid,text)', 'execute'),
  'snapshot leases and atomic provider reservations remain service-role-only');
select pg_temp.check_true(has_function_privilege('service_role', 'public.record_job_search(uuid,uuid,jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.record_job_search(uuid,uuid,jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.record_job_search(uuid,uuid,jsonb)', 'execute'),
  'job persistence RPC is service-role-only');
select pg_temp.check_true(not has_function_privilege('anon', 'public.protect_closed_usajobs_preparation()', 'execute')
    and not has_function_privilege('authenticated', 'public.protect_closed_usajobs_preparation()', 'execute')
    and exists (select 1 from pg_trigger where tgrelid = 'public.applications'::regclass
      and tgname = 'applications_open_usajobs_only' and not tgisinternal),
  'closed-announcement application guard is installed and not directly executable by app roles');
with protected_functions(oid) as (
  values
    ('public.claim_job_provider_snapshot(uuid,text,text)'::regprocedure::oid),
    ('public.complete_job_provider_snapshot(uuid,text,text,uuid,jsonb,text[])'::regprocedure::oid),
    ('public.release_job_provider_snapshot(uuid,text,text,uuid,text[])'::regprocedure::oid),
    ('public.reserve_job_provider_request(uuid,text)'::regprocedure::oid),
    ('public.set_job_provider_cooldown(uuid,text,integer)'::regprocedure::oid),
    ('public.record_job_search(uuid,uuid,jsonb)'::regprocedure::oid)
)
select pg_temp.check_true(
  (select bool_and(has_function_privilege('service_role', oid, 'execute')) from protected_functions)
  and (select bool_and(
    not has_function_privilege('anon', oid, 'execute')
    and not has_function_privilege('authenticated', oid, 'execute')
    and not has_function_privilege('authenticator', oid, 'execute')
  ) from protected_functions)
  and not exists (
    select 1 from protected_functions f join pg_proc p on p.oid = f.oid
      cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) as acl
    where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
  ),
  'snapshot, budget, cooldown, and persistence RPCs have no PUBLIC grant and are executable only by service_role');
with protected_tables(oid) as (
  values
    ('public.job_provider_query_cache'::regclass::oid),
    ('public.job_provider_controls'::regclass::oid),
    ('public.job_provider_request_budget'::regclass::oid)
)
select pg_temp.check_true(
  (select bool_and(
    not has_table_privilege('anon', oid, 'select') and not has_table_privilege('anon', oid, 'insert')
    and not has_table_privilege('anon', oid, 'update') and not has_table_privilege('anon', oid, 'delete')
    and not has_table_privilege('authenticated', oid, 'select') and not has_table_privilege('authenticated', oid, 'insert')
    and not has_table_privilege('authenticated', oid, 'update') and not has_table_privilege('authenticated', oid, 'delete')
    and not has_table_privilege('authenticator', oid, 'select') and not has_table_privilege('authenticator', oid, 'insert')
    and not has_table_privilege('authenticator', oid, 'update') and not has_table_privilege('authenticator', oid, 'delete')
  ) from protected_tables)
  and not exists (
    select 1 from protected_tables t join pg_class c on c.oid = t.oid
      cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) as acl
    where acl.grantee = 0 and acl.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
  ),
  'shared cache and budget tables expose no PUBLIC, anon, authenticated, or authenticator table privileges');

insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000013', 'usajobs-owner@example.test');
set local role service_role;
select pg_temp.check_true(current_user = 'service_role', 'USAJOBS RPC test session runs as service_role');
select pg_temp.expect_error($q$select public.claim_job_provider_snapshot(null::uuid,'usajobs',repeat('0',64))$q$, '42501');

do $$
declare
  v_owner constant uuid := '00000000-0000-0000-0000-000000000013';
  v_claim jsonb;
  v_lease uuid;
  v_records jsonb;
  v_saved jsonb;
  v_job_id uuid;
  v_resume_id uuid;
  v_application_id uuid;
  v_budget jsonb;
  v_expires timestamptz := clock_timestamp() + interval '7 days';
begin
  v_claim := public.claim_job_provider_snapshot(v_owner, 'usajobs', repeat('1', 64));
  perform pg_temp.check_true(not (v_claim->>'allowed')::boolean and v_claim->>'reason' = 'disabled',
    'database activation gate blocks USAJOBS by default');

  update public.job_provider_controls set enabled = true where provider = 'usajobs';
  v_claim := public.claim_job_provider_snapshot(v_owner, 'usajobs', repeat('1', 64));
  perform pg_temp.check_true(not (v_claim->>'allowed')::boolean and v_claim->>'reason' = 'permission_required',
    'server configuration cannot bypass the permission review gate');

  update public.job_provider_controls set permission_status = 'verified' where provider = 'usajobs';
  v_budget := public.reserve_job_provider_request(v_owner, 'usajobs');
  perform pg_temp.check_true((v_budget->>'allowed')::boolean,
    'service_role can reserve an authorized USAJOBS request');
  v_claim := public.claim_job_provider_snapshot(v_owner, 'usajobs', repeat('1', 64));
  perform pg_temp.check_true((v_claim->>'allowed')::boolean and v_claim->>'action' = 'refresh',
    'first eligible search receives a shared refresh lease');
  v_lease := (v_claim->>'lease_id')::uuid;
  v_claim := public.claim_job_provider_snapshot(v_owner, 'usajobs', repeat('1', 64));
  perform pg_temp.check_true((v_claim->>'allowed')::boolean and v_claim->>'action' = 'refreshing',
    'a concurrent caller cannot issue another provider refresh lease');

  v_records := jsonb_build_array(jsonb_build_object(
    'provider', 'usajobs', 'providerJobId', 'synthetic-announcement-13', 'sourceAttribution', 'USAJOBS',
    'title', 'Synthetic Federal Engineer', 'company', 'Synthetic Agency', 'location', 'Los Angeles, California',
    'description', E'Qualifications:\nSynthetic requirements.\nDuties:\nSynthetic duties.',
    'descriptionCompleteness', 'full',
    'originalUrl', 'https://www.usajobs.gov/job/123456789',
    'applicationUrl', 'https://apply.example.test/federal/123456789?source=USAJOBS',
    'publishedAt', null, 'expiresAt', to_char(v_expires at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'salaryMin', 70000, 'salaryMax', 90000, 'salaryCurrency', 'USD', 'salaryPeriod', 'Per Year',
    'category', 'Information Technology', 'workplace', 'unknown', 'seniority', null,
    'employmentType', 'Full Time, Permanent', 'geographicEligibility', 'United States',
    'locationRestrictions', jsonb_build_array('United States'),
    'providerMetadata', jsonb_build_object('provider', 'usajobs', 'whoMayApply', 'United States Citizens',
      'hiringPaths', jsonb_build_array('The public'), 'securityClearanceRequired', false,
      'payPlan', 'GS', 'lowGrade', '07', 'highGrade', '09', 'teleworkEligible', true,
      'workplaceArrangement', 'telework')
  ), jsonb_build_object(
    'provider', 'usajobs', 'providerJobId', 'synthetic-already-closed', 'sourceAttribution', 'USAJOBS',
    'title', 'Expired Synthetic Federal Engineer', 'company', 'Synthetic Agency', 'location', 'Remote',
    'description', 'Expired listing content', 'descriptionCompleteness', 'full',
    'originalUrl', 'https://www.usajobs.gov/job/123456788',
    'applicationUrl', 'https://apply.example.test/federal/123456788',
    'expiresAt', (clock_timestamp() - interval '1 minute')::text,
    'providerMetadata', jsonb_build_object('provider', 'usajobs')
  ), jsonb_build_object(
    'provider', 'usajobs', 'providerJobId', 'synthetic-malformed-deadline', 'sourceAttribution', 'USAJOBS',
    'title', 'Malformed Deadline Listing', 'company', 'Synthetic Agency', 'location', 'Remote',
    'description', 'Malformed deadline listing content', 'descriptionCompleteness', 'full',
    'originalUrl', 'https://www.usajobs.gov/job/123456787',
    'applicationUrl', 'https://apply.example.test/federal/123456787', 'expiresAt', 'not-a-timestamp',
    'providerMetadata', jsonb_build_object('provider', 'usajobs')
  ));
  v_claim := public.complete_job_provider_snapshot(v_owner, 'usajobs', repeat('1', 64), v_lease, v_records);
  perform pg_temp.check_true(jsonb_array_length(v_claim) = 1
      and v_claim->0->>'applicationUrl' = 'https://apply.example.test/federal/123456789?source=USAJOBS'
      and v_claim->0->'providerMetadata'->>'payPlan' = 'GS',
    'fenced cache completion drops expired entries while preserving open listing attribution and application URL');
  v_claim := public.claim_job_provider_snapshot(v_owner, 'usajobs', repeat('1', 64));
  perform pg_temp.check_true(v_claim->>'action' = 'fresh' and jsonb_array_length(v_claim->'records') = 1,
    'fresh cache reuse contains no expired announcement');

  v_claim := public.claim_job_provider_snapshot(v_owner, 'usajobs', repeat('2', 64));
  perform pg_temp.check_true(v_claim->>'action' = 'refresh',
    'service_role can claim a distinct USAJOBS snapshot for a failed refresh');
  perform public.release_job_provider_snapshot(v_owner, 'usajobs', repeat('2', 64), (v_claim->>'lease_id')::uuid);

  v_saved := public.record_job_search(v_owner, null, jsonb_build_array(jsonb_build_object(
    'source', 'USAJOBS', 'externalId', 'synthetic-announcement-13', 'title', 'Synthetic Federal Engineer',
    'company', 'Synthetic Agency', 'location', 'Los Angeles, California', 'description', 'Synthetic public listing',
    'url', 'https://apply.example.test/federal/123456789?source=USAJOBS',
    'sourceUrl', 'https://www.usajobs.gov/job/123456789', 'applicationUrl', 'https://apply.example.test/federal/123456789?source=USAJOBS',
    'workplace', 'unknown', 'descriptionCompleteness', 'full', 'sourceAttribution', 'USAJOBS',
    'salaryMin', 70000, 'salaryMax', 90000, 'salaryCurrency', 'USD', 'salaryPeriod', 'Per Year',
    'expiresAt', to_char(v_expires at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'providerMetadata', jsonb_build_object('provider', 'usajobs', 'payPlan', 'GS', 'highGrade', '09',
      'whoMayApply', 'United States Citizens', 'hiringPaths', jsonb_build_array('The public')),
    'fitScore', 60, 'recommendation', 'maybe', 'reasons', jsonb_build_array('Synthetic evidence'),
    'gaps', jsonb_build_array('Unknown federal eligibility'), 'requiredSkills', jsonb_build_array('Python'),
    'preferredSkills', jsonb_build_array(), 'uncertainties', jsonb_build_array('Federal declaration not provided')
  )));
  v_job_id := (v_saved->0->>'id')::uuid;
  perform pg_temp.check_true((select provider_metadata->>'payPlan' = 'GS'
      and provider_metadata->>'whoMayApply' = 'United States Citizens'
      and application_url = 'https://apply.example.test/federal/123456789?source=USAJOBS'
      and source_url = 'https://www.usajobs.gov/job/123456789'
    from public.jobs where id = v_job_id),
    'full federal metadata and provider-supplied application link survive job persistence and reload');
  perform public.record_job_search(v_owner, null, jsonb_build_array(jsonb_build_object(
    'source', 'USAJOBS', 'externalId', 'synthetic-announcement-13', 'title', 'Synthetic Federal Engineer',
    'company', 'Synthetic Agency', 'location', 'Los Angeles, California', 'description', 'Synthetic public listing',
    'url', 'https://apply.example.test/federal/123456789?source=USAJOBS',
    'sourceUrl', 'https://www.usajobs.gov/job/123456789', 'applicationUrl', 'https://apply.example.test/federal/123456789?source=USAJOBS',
    'workplace', 'unknown', 'descriptionCompleteness', 'full', 'sourceAttribution', 'USAJOBS',
    'fitScore', 61, 'recommendation', 'maybe', 'reasons', jsonb_build_array('Legacy-compatible update'),
    'gaps', jsonb_build_array(), 'requiredSkills', jsonb_build_array(), 'preferredSkills', jsonb_build_array(),
    'uncertainties', jsonb_build_array()
  )));
  perform pg_temp.check_true((select provider_metadata->>'payPlan' = 'GS' from public.jobs where id = v_job_id),
    'older search-function payloads that omit provider metadata do not erase a stored federal record');

  insert into public.resumes (user_id, version, label, category, resume_text)
  values (v_owner, 1, 'Synthetic original', 'Software Engineer', 'Synthetic resume evidence') returning id into v_resume_id;
  update public.job_matches set resume_id = v_resume_id where user_id = v_owner and job_id = v_job_id;
  insert into public.applications (user_id, job_id, resume_id, status, draft_resume, draft_cover_letter,
      approved_at, approved_resume_id, approved_draft_version)
  values (v_owner, v_job_id, v_resume_id, 'approved', 'User-reviewed résumé draft', 'User-reviewed cover letter',
      clock_timestamp(), v_resume_id, 0) returning id into v_application_id;
  update public.jobs set provider_expires_at = clock_timestamp() - interval '1 second' where id = v_job_id;
  v_saved := public.record_job_search(v_owner, v_resume_id, jsonb_build_array(jsonb_build_object(
    'source', 'USAJOBS', 'externalId', 'synthetic-announcement-13', 'title', 'Late refresh title',
    'company', 'Synthetic Agency', 'location', 'Los Angeles, California', 'description', 'Late refresh content',
    'applicationUrl', 'https://apply.example.test/late', 'sourceUrl', 'https://www.usajobs.gov/job/123456789',
    'expiresAt', (clock_timestamp() - interval '1 second')::text, 'fitScore', 10, 'recommendation', 'skip',
    'reasons', jsonb_build_array(), 'gaps', jsonb_build_array(), 'requiredSkills', jsonb_build_array(),
    'preferredSkills', jsonb_build_array(), 'uncertainties', jsonb_build_array()
  )));
  perform pg_temp.check_true(jsonb_array_length(v_saved) = 0
      and (select description = 'Synthetic public listing' from public.jobs where id = v_job_id),
    'write-time expiration drops a late listing without overwriting persisted job content');
  perform pg_temp.expect_error(format($q$insert into public.applications
    (user_id, job_id, resume_id, status) values (%L, %L, %L, 'discovered')$q$,
    v_owner, v_job_id, v_resume_id), '23514');
  perform pg_temp.expect_error(format($q$update public.applications set draft_resume = 'Changed after close' where id = %L$q$,
    v_application_id), '23514');
  perform pg_temp.check_true(exists (select 1 from public.applications where id = v_application_id
      and status = 'approved' and draft_resume = 'User-reviewed résumé draft'
      and draft_cover_letter = 'User-reviewed cover letter' and approved_resume_id = v_resume_id),
    'closed announcement retains existing approved application and history while rejecting new preparation');
  perform pg_temp.expect_error($q$select public.record_job_search('00000000-0000-0000-0000-000000000013', null,
    jsonb_build_array(jsonb_build_object('source','USAJOBS','externalId','bad','title','Bad','company','Bad',
      'location','Unknown','description','Synthetic','url','https://example.test','providerMetadata',
      jsonb_build_object('oversized',repeat('x',9000)),'fitScore',1,'recommendation','skip',
      'reasons',jsonb_build_array(),'gaps',jsonb_build_array(),'requiredSkills',jsonb_build_array(),
      'preferredSkills',jsonb_build_array(),'uncertainties',jsonb_build_array())))$q$, '22023');
  perform pg_temp.expect_error($q$select public.record_job_search('00000000-0000-0000-0000-000000000013', null,
    jsonb_build_array(jsonb_build_object('source','USAJOBS','externalId','malformed-deadline','expiresAt','not-a-timestamp')))$q$, '22023');
  perform pg_temp.check_true(not has_table_privilege('anon', 'public.jobs', 'update')
      and not has_table_privilege('authenticated', 'public.jobs', 'update'),
    'public clients cannot alter persisted provider metadata directly');
end;
$$;
reset role;

-- This single TAP assertion is emitted only after gates, RLS, atomic lease,
-- persistence, attribution, exact links, and bounds all pass.
select 'ok 1 - USAJOBS permission gates, shared cache lease, budgets, metadata persistence, and attribution' as tap;
rollback;
