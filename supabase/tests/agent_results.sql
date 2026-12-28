\set ON_ERROR_STOP on
begin;

select '1..1' as tap;

create function pg_temp.check_true(p_result boolean, p_description text)
returns void language plpgsql as $$
begin
  if p_result is not true then raise exception 'Failed: %', p_description; end if;
end;
$$;

create function pg_temp.expect_error(p_statement text, p_code text)
returns void language plpgsql as $$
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

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000021', 'results-owner@example.test'),
  ('00000000-0000-4000-8000-000000000022', 'results-other@example.test');

do $$
declare
  v_owner_id constant uuid := '00000000-0000-4000-8000-000000000021';
  v_other_id constant uuid := '00000000-0000-4000-8000-000000000022';
  v_resume_id uuid;
  v_job_id uuid;
  v_eligible_job_id uuid;
  v_run_id uuid;
  v_second_run_id uuid;
  v_result jsonb;
  v_job_payload jsonb;
begin
  perform pg_temp.check_true(
    has_function_privilege('service_role',
      'public.persist_agent_result(uuid,uuid,uuid,text,jsonb,jsonb,jsonb,jsonb)', 'EXECUTE'),
    'service role can persist agent results'
  );
  perform pg_temp.check_true(
    not has_function_privilege('authenticated',
      'public.persist_agent_result(uuid,uuid,uuid,text,jsonb,jsonb,jsonb,jsonb)', 'EXECUTE')
      and not has_function_privilege('anon',
      'public.persist_agent_result(uuid,uuid,uuid,text,jsonb,jsonb,jsonb,jsonb)', 'EXECUTE'),
    'client roles cannot execute the persistence RPC'
  );

  insert into public.resumes (user_id, label, category, resume_text, version)
  values (v_owner_id, 'Original', 'Software Engineer', 'Confirmed Python experience', 1)
  returning id into v_resume_id;
  v_result := public.record_job_search(v_owner_id, v_resume_id, '[{
    "externalId":"results-fixture-1","title":"Engineer","company":"Example",
    "location":"Remote","description":"Python required","url":"https://example.test/job",
    "workplace":"remote","fitScore":69,"originalFitScore":94,"eligibilityPenalty":25,
    "eligibilityPenalties":[{"requirement":"3 years production experience","points":25}],
    "eligibilityAssessment":{"status":"unknown","checks":[],"conflicts":[],"unresolved":["3 years production experience"]},"recommendation":"maybe",
    "reasons":["Python matches"],"gaps":[],"requiredSkills":["Python"],
    "preferredSkills":[],"uncertainties":[]
  }]');
  v_job_id := (v_result->0->>'id')::uuid;
  v_result := public.record_job_search(v_owner_id, v_resume_id, '[{
    "externalId":"results-fixture-eligible","title":"Engineer","company":"Example",
    "location":"Remote","description":"Python required","url":"https://example.test/eligible",
    "workplace":"remote","fitScore":82,"recommendation":"apply",
    "reasons":["Python matches"],"gaps":[],"requiredSkills":["Python"],
    "preferredSkills":[],"uncertainties":[]
  }]');
  v_eligible_job_id := (v_result->0->>'id')::uuid;
  v_job_payload := jsonb_build_array(jsonb_build_object(
    'job', jsonb_build_object(
      'id', v_job_id, 'fitScore', 69, 'originalFitScore', 94, 'eligibilityPenalty', 25,
      'eligibilityPenalties', jsonb_build_array(jsonb_build_object('requirement', '3 years production experience', 'points', 25)),
      'eligibilityAssessment', jsonb_build_object('status', 'unknown', 'checks', '[]'::jsonb, 'conflicts', '[]'::jsonb, 'unresolved', jsonb_build_array('3 years production experience')),
      'recommendation', 'maybe',
      'reasons', jsonb_build_array('Python matches'),
      'gaps', '[]'::jsonb, 'uncertainties', '[]'::jsonb
    ),
    'assessment', jsonb_build_object('assessment', 'Eligibility is unresolved.', 'verdict', 'review')
  ), jsonb_build_object(
    'job', jsonb_build_object(
      'id', v_eligible_job_id, 'fitScore', 82, 'originalFitScore', 82, 'eligibilityPenalty', 0,
      'eligibilityPenalties', '[]'::jsonb,
      'eligibilityAssessment', jsonb_build_object('status', 'not_required', 'checks', '[]'::jsonb, 'conflicts', '[]'::jsonb, 'unresolved', '[]'::jsonb),
      'recommendation', 'apply', 'reasons', jsonb_build_array('Python matches'),
      'gaps', '[]'::jsonb, 'uncertainties', '[]'::jsonb
    ),
    'assessment', jsonb_build_object('assessment', 'Evidence maps to the stored résumé.', 'verdict', 'proceed'),
    'draft', jsonb_build_object('resume', 'Confirmed Python experience', 'cover_letter', 'Dear Hiring Team')
  ));

  v_result := public.reserve_agent_run(v_owner_id, 'run-agent', 10, 10);
  v_run_id := (v_result->>'run_id')::uuid;
  v_result := public.persist_agent_result(
    v_owner_id, v_run_id, v_resume_id, 'awaiting_approval',
    '{"targetTitles":["Engineer"]}',
    '{"searches":1,"jobs":1,"assessments":1,"drafts":1,"toolCalls":3}',
    '[]', v_job_payload
  );
  perform pg_temp.check_true(
    v_result->>'saved' = 'true' and v_result->>'run_id' = v_run_id::text
      and v_result->>'job_count' = '2',
    'result acknowledgment matches the persisted rows'
  );
  perform pg_temp.check_true(
    (select ar.status = 'completed' and ar.completed_at is not null
       from public.agent_runs as ar where ar.id = v_run_id),
    'result and execution completion are committed together'
  );
  perform pg_temp.check_true(
    exists (select 1 from public.job_matches as jm where jm.user_id = v_owner_id and jm.job_id = v_job_id
      and jm.fit_score = 69 and jm.original_fit_score = 94 and jm.eligibility_penalty = 25
      and jm.eligibility_assessment->>'status' = 'unknown' and jsonb_array_length(jm.eligibility_penalties) = 1),
    'saved match preserves adjusted score, original score, and eligibility explanation'
  );
  perform pg_temp.check_true(
    exists (select 1 from public.agent_run_jobs as arj
      where arj.run_id = v_run_id and arj.user_id = v_owner_id and arj.job_id = v_eligible_job_id
        and arj.draft_resume = 'Confirmed Python experience'
        and arj.fit_score = 82 and arj.original_fit_score = 82
        and arj.eligibility_penalty = 0 and arj.eligibility_assessment->>'status' = 'not_required'),
    'eligible draft is stored for the owner without an eligibility penalty'
  );
  perform pg_temp.check_true(
    exists (select 1 from public.agent_run_jobs as arj where arj.run_id = v_run_id and arj.job_id = v_job_id
      and arj.fit_score = 69 and arj.original_fit_score = 94 and arj.eligibility_penalty = 25
      and arj.eligibility_assessment->>'status' = 'unknown' and jsonb_array_length(arj.eligibility_penalties) = 1),
    'unresolved eligibility score and explanation are preserved in agent history'
  );
  perform pg_temp.expect_error(
    format('update public.job_matches set fit_score = 94 where user_id = %L and job_id = %L', v_owner_id, v_job_id),
    '23514'
  );
  begin
    perform public.persist_agent_result(
      v_other_id, v_run_id, v_resume_id, 'completed', '{}', '{}', '[]', '[]'
    );
    raise exception 'Expected cross-user persistence to fail';
  exception when insufficient_privilege then null;
  end;

  v_result := public.reserve_agent_run(v_owner_id, 'run-agent', 10, 10);
  v_second_run_id := (v_result->>'run_id')::uuid;
  begin
    perform public.persist_agent_result(
      v_owner_id, v_second_run_id, v_resume_id, 'completed', '{}', '{}', '[]',
      jsonb_build_array(jsonb_build_object(
        'job', jsonb_build_object(
          'id', v_job_id, 'fitScore', 70, 'recommendation', 'maybe',
          'reasons', '[]'::jsonb, 'gaps', '[]'::jsonb, 'uncertainties', '[]'::jsonb
        ),
        'draft', jsonb_build_object('resume', 'Draft', 'cover_letter', 'Letter')
      ))
    );
    raise exception 'Expected invalid draft payload to fail';
  exception when check_violation then null;
  end;
  perform pg_temp.check_true(
    not exists (select 1 from public.agent_run_results as arr where arr.run_id = v_second_run_id)
      and (select ar.status = 'running' and ar.completed_at is null
        from public.agent_runs as ar where ar.id = v_second_run_id),
    'invalid child row rolls back result and execution finalization'
  );

  begin
    perform public.persist_agent_result(
      v_owner_id, v_run_id, v_resume_id, 'completed', '{}', '{}', '[]', '[]'
    );
    raise exception 'Expected duplicate persistence to fail';
  exception when check_violation then null;
  end;

  update public.agent_runs as ar
    set created_at = clock_timestamp() - interval '6 minutes'
    where ar.id = v_second_run_id;
  begin
    perform public.persist_agent_result(
      v_owner_id, v_second_run_id, v_resume_id, 'completed', '{}', '{}', '[]', '[]'
    );
    raise exception 'Expected stale execution to fail';
  exception when check_violation then null;
  end;

  perform set_config('test.owner_id', v_owner_id::text, true);
  perform set_config('test.resume_id', v_resume_id::text, true);
  perform set_config('test.job_id', v_job_id::text, true);
end;
$$;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000021';
do $$
declare v_app public.applications;
begin
  v_app := public.create_application(current_setting('test.job_id')::uuid,
    current_setting('test.resume_id')::uuid);
  v_app := public.transition_application(v_app.id, v_app.revision, 'preparing');
  v_app := public.save_application_draft(v_app.id, v_app.revision, v_app.resume_id,
    'Existing approved résumé', 'Existing approved letter');
  v_app := public.transition_application(v_app.id, v_app.revision, 'ready_for_review');
  v_app := public.transition_application(v_app.id, v_app.revision, 'approved');
  perform set_config('test.approved_application', v_app.id::text, true);
end;
$$;
reset role;

set local role service_role;
do $$
declare
  v_app_id uuid := current_setting('test.approved_application')::uuid;
  v_before_row public.applications;
  v_after_row public.applications;
  v_owner_id uuid := current_setting('test.owner_id')::uuid;
  v_resume_id uuid := current_setting('test.resume_id')::uuid;
  v_run_id uuid;
  v_reservation jsonb;
begin
  select a.* into v_before_row from public.applications as a where a.id = v_app_id;
  v_reservation := public.reserve_agent_run(v_owner_id, 'run-agent', 10, 10);
  v_run_id := (v_reservation->>'run_id')::uuid;
  perform public.persist_agent_result(
    v_owner_id, v_run_id, v_resume_id, 'completed', '{}',
    '{"searches":1,"jobs":0,"assessments":0,"drafts":0,"toolCalls":1}',
    '[]', '[]'
  );
  select a.* into v_after_row from public.applications as a where a.id = v_app_id;
  perform pg_temp.check_true(
    v_after_row.status = v_before_row.status and v_after_row.revision = v_before_row.revision
      and v_after_row.approved_at = v_before_row.approved_at
      and v_after_row.approved_resume_id = v_before_row.approved_resume_id
      and v_after_row.approved_draft_version = v_before_row.approved_draft_version,
    'agent result persistence leaves existing applications and approvals unchanged'
  );
end;
$$;
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000021';
select pg_temp.check_true((select count(*) = 2 from public.agent_run_results),
  'owner sees the persisted run result');
select pg_temp.check_true((select count(*) = 2 from public.agent_run_jobs),
  'owner sees persisted run jobs');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000022';
select pg_temp.check_true((select count(*) = 0 from public.agent_run_results),
  'other user cannot read run results');
select pg_temp.check_true((select count(*) = 0 from public.agent_run_jobs),
  'other user cannot read run jobs');
reset role;

select 'ok 1 - persistent agent result ownership, atomicity, eligibility and approval isolation' as tap;
rollback;
