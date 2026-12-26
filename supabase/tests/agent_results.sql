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
  owner_id constant uuid := '00000000-0000-4000-8000-000000000021';
  other_id constant uuid := '00000000-0000-4000-8000-000000000022';
  resume_id uuid;
  job_id uuid;
  run_id uuid;
  second_run_id uuid;
  result jsonb;
  job_payload jsonb;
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
  values (owner_id, 'Original', 'Software Engineer', 'Confirmed Python experience', 1)
  returning id into resume_id;
  result := public.record_job_search(owner_id, resume_id, '[{
    "externalId":"results-fixture-1","title":"Engineer","company":"Example",
    "location":"Remote","description":"Python required","url":"https://example.test/job",
    "workplace":"remote","fitScore":82,"recommendation":"apply",
    "reasons":["Python matches"],"gaps":[],"requiredSkills":["Python"],
    "preferredSkills":[],"uncertainties":[]
  }]');
  job_id := (result->0->>'id')::uuid;
  job_payload := jsonb_build_array(jsonb_build_object(
    'job', jsonb_build_object(
      'id', job_id, 'fitScore', 82, 'recommendation', 'apply',
      'reasons', jsonb_build_array('Python matches'),
      'gaps', '[]'::jsonb, 'uncertainties', '[]'::jsonb
    ),
    'assessment', jsonb_build_object(
      'assessment', 'Evidence maps to the stored résumé.', 'verdict', 'proceed'
    ),
    'draft', jsonb_build_object(
      'resume', 'Confirmed Python experience', 'cover_letter', 'Dear Hiring Team'
    )
  ));

  result := public.reserve_agent_run(owner_id, 'run-agent', 10, 10);
  run_id := (result->>'run_id')::uuid;
  result := public.persist_agent_result(
    owner_id, run_id, resume_id, 'awaiting_approval',
    '{"targetTitles":["Engineer"]}',
    '{"searches":1,"jobs":1,"assessments":1,"drafts":1,"toolCalls":3}',
    '[]', job_payload
  );
  perform pg_temp.check_true(
    result->>'saved' = 'true' and result->>'run_id' = run_id::text
      and result->>'job_count' = '1',
    'result acknowledgment matches the persisted rows'
  );
  perform pg_temp.check_true(
    (select status = 'completed' and completed_at is not null
       from public.agent_runs where id = run_id),
    'result and execution completion are committed together'
  );
  perform pg_temp.check_true(
    exists (select 1 from public.agent_run_jobs
      where agent_run_jobs.run_id = run_id and user_id = owner_id
        and draft_resume = 'Confirmed Python experience'),
    'eligible draft is stored for the owner'
  );
  begin
    perform public.persist_agent_result(
      other_id, run_id, resume_id, 'completed', '{}', '{}', '[]', '[]'
    );
    raise exception 'Expected cross-user persistence to fail';
  exception when insufficient_privilege then null;
  end;

  result := public.reserve_agent_run(owner_id, 'run-agent', 10, 10);
  second_run_id := (result->>'run_id')::uuid;
  begin
    perform public.persist_agent_result(
      owner_id, second_run_id, resume_id, 'completed', '{}', '{}', '[]',
      jsonb_build_array(jsonb_build_object(
        'job', jsonb_build_object(
          'id', job_id, 'fitScore', 70, 'recommendation', 'maybe',
          'reasons', '[]'::jsonb, 'gaps', '[]'::jsonb, 'uncertainties', '[]'::jsonb
        ),
        'draft', jsonb_build_object('resume', 'Draft', 'cover_letter', 'Letter')
      ))
    );
    raise exception 'Expected invalid draft payload to fail';
  exception when check_violation then null;
  end;
  perform pg_temp.check_true(
    not exists (select 1 from public.agent_run_results where agent_run_results.run_id = second_run_id)
      and (select status = 'running' and completed_at is null
        from public.agent_runs where id = second_run_id),
    'invalid child row rolls back result and execution finalization'
  );

  begin
    perform public.persist_agent_result(
      owner_id, run_id, resume_id, 'completed', '{}', '{}', '[]', '[]'
    );
    raise exception 'Expected duplicate persistence to fail';
  exception when check_violation then null;
  end;

  update public.agent_runs set created_at = clock_timestamp() - interval '6 minutes'
    where id = second_run_id;
  begin
    perform public.persist_agent_result(
      owner_id, second_run_id, resume_id, 'completed', '{}', '{}', '[]', '[]'
    );
    raise exception 'Expected stale execution to fail';
  exception when check_violation then null;
  end;

  perform set_config('test.owner_id', owner_id::text, true);
  perform set_config('test.resume_id', resume_id::text, true);
  perform set_config('test.job_id', job_id::text, true);
end;
$$;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000021';
do $$
declare app public.applications;
begin
  app := public.create_application(current_setting('test.job_id')::uuid,
    current_setting('test.resume_id')::uuid);
  app := public.transition_application(app.id, app.revision, 'preparing');
  app := public.save_application_draft(app.id, app.revision, app.resume_id,
    'Existing approved résumé', 'Existing approved letter');
  app := public.transition_application(app.id, app.revision, 'ready_for_review');
  app := public.transition_application(app.id, app.revision, 'approved');
  perform set_config('test.approved_application', app.id::text, true);
end;
$$;
reset role;

set local role service_role;
do $$
declare
  app_id uuid := current_setting('test.approved_application')::uuid;
  before_row public.applications;
  after_row public.applications;
  owner_id uuid := current_setting('test.owner_id')::uuid;
  resume_id uuid := current_setting('test.resume_id')::uuid;
  run_id uuid;
  reservation jsonb;
begin
  select * into before_row from public.applications where id = app_id;
  reservation := public.reserve_agent_run(owner_id, 'run-agent', 10, 10);
  run_id := (reservation->>'run_id')::uuid;
  perform public.persist_agent_result(
    owner_id, run_id, resume_id, 'completed', '{}',
    '{"searches":1,"jobs":0,"assessments":0,"drafts":0,"toolCalls":1}',
    '[]', '[]'
  );
  select * into after_row from public.applications where id = app_id;
  perform pg_temp.check_true(
    after_row.status = before_row.status and after_row.revision = before_row.revision
      and after_row.approved_at = before_row.approved_at
      and after_row.approved_resume_id = before_row.approved_resume_id
      and after_row.approved_draft_version = before_row.approved_draft_version,
    'agent result persistence leaves existing applications and approvals unchanged'
  );
end;
$$;
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000021';
select pg_temp.check_true((select count(*) = 2 from public.agent_run_results),
  'owner sees the persisted run result');
select pg_temp.check_true((select count(*) = 1 from public.agent_run_jobs),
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
