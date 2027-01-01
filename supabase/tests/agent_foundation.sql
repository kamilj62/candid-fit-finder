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

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'owner@example.test'),
  ('00000000-0000-4000-8000-000000000002', 'other@example.test'),
  ('00000000-0000-4000-8000-000000000003', 'parser-quota@example.test');

set local role anon;
select pg_temp.expect_error('select * from public.candidate_profiles', '42501');
select pg_temp.expect_error('select * from public.jobs', '42501');
select pg_temp.expect_error($code$select public.create_resume_version('Label', 'Custom', 'Original')$code$, '42501');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
insert into public.candidate_profiles (user_id, full_name, work_authorization)
values (auth.uid(), 'Owner Example', 'Private candidate notes');
select pg_temp.check_true((select certifications = '[]'::jsonb and projects = '[]'::jsonb
  from public.candidate_profiles where user_id = auth.uid()), 'new structured profile sections default to empty arrays');
select pg_temp.expect_error($code$
  insert into public.candidate_profiles (user_id, full_name)
  values ('00000000-0000-4000-8000-000000000002', 'Wrong owner')
$code$, '42501');

select pg_temp.expect_error($code$
  insert into storage.objects (bucket_id, name, owner_id)
  values ('resumes', '00000000-0000-4000-8000-000000000002/not-mine.pdf', auth.uid()::text)
$code$, '42501');
insert into storage.objects (bucket_id, name, owner_id)
values ('resumes', auth.uid()::text || '/owner.pdf', auth.uid()::text);

do $$
declare
  first public.resumes;
  second public.resumes;
  third public.resumes;
begin
  first := public.create_resume_version('Engineering', 'AI/ML Engineer', 'User-confirmed Python',
    null, auth.uid()::text || '/owner.pdf', 'owner.pdf');
  second := public.create_resume_version('Engineering', 'AI/ML Engineer', 'User-confirmed Python and SQL', first.id);
  third := public.create_resume_version('Engineering', 'AI/ML Engineer', 'A separate version', first.id);
  perform pg_temp.check_true(first.series_id = second.series_id and second.version = 2 and third.version = 3, 'versioning from any original');
  perform pg_temp.check_true((select resume_text from public.resumes where id = first.id) = 'User-confirmed Python', 'original text preserved');
  perform set_config('test.resume_first', first.id::text, true);
  perform set_config('test.resume_second', second.id::text, true);
end;
$$;

select pg_temp.expect_error($code$update public.resumes set resume_text = 'overwritten'$code$, '42501');
select pg_temp.expect_error($code$select public.create_resume_version('Empty', 'Custom', E' \t\n')$code$, '23514');
select pg_temp.check_true((select count(*) from storage.objects where bucket_id = 'resumes') = 1, 'owner can read PDF');
select pg_temp.expect_error($code$select public.reserve_agent_run(auth.uid(), 'search-jobs', 999, 999)$code$, '42501');
select pg_temp.expect_error($code$select public.record_job_search(auth.uid(), null, '[]')$code$, '42501');
reset role;

set local role service_role;
do $$
declare
  first jsonb;
  denied jsonb;
  second jsonb;
  parser_run jsonb;
  parser_denied jsonb;
  daily_first jsonb;
  daily_denied jsonb;
  p_user constant uuid := '00000000-0000-4000-8000-000000000001';
  o_user constant uuid := '00000000-0000-4000-8000-000000000002';
  input constant jsonb := '[{
    "externalId":"adzuna-123","title":"Backend Engineer","company":"Example Labs","location":"Remote",
    "description":"Python required","url":"https://example.test/123","workplace":"remote","fitScore":80,
    "source":"Adzuna","sourceAttribution":"Adzuna","descriptionCompleteness":"excerpt",
    "recommendation":"apply","reasons":["Python"],"gaps":[],"requiredSkills":["python"],
    "preferredSkills":[],"uncertainties":[]
  }]';
begin
  first := public.reserve_agent_run(p_user, 'search-jobs', 1, 5);
  denied := public.reserve_agent_run(p_user, 'search-jobs', 1, 5);
  second := public.reserve_agent_run(o_user, 'search-jobs', 1, 5);
  daily_first := public.reserve_agent_run(p_user, 'tailor-application', 10, 1);
  daily_denied := public.reserve_agent_run(p_user, 'tailor-application', 10, 1);
  parser_run := public.reserve_agent_run('00000000-0000-4000-8000-000000000003', 'parse-resume', 1, 5);
  parser_denied := public.reserve_agent_run('00000000-0000-4000-8000-000000000003', 'parse-resume', 1, 5);
  perform pg_temp.check_true(first ? 'run_id' and (denied->>'retry_after')::integer > 0 and second ? 'run_id', 'per-user minute quota');
  perform pg_temp.check_true(daily_first ? 'run_id' and (daily_denied->>'retry_after')::integer > 0, 'per-user daily quota');
  perform pg_temp.check_true(parser_run ? 'run_id' and (parser_denied->>'retry_after')::integer > 0,
    'résumé parsing enforces its own per-user minute quota');
  perform public.finish_agent_run('00000000-0000-4000-8000-000000000003', (parser_run->>'run_id')::uuid, 'completed');
  perform public.finish_agent_run(p_user, (first->>'run_id')::uuid, 'partial');

  first := public.record_job_search(p_user, current_setting('test.resume_first')::uuid, input);
  second := public.record_job_search(p_user, current_setting('test.resume_second')::uuid, input);
  perform pg_temp.check_true(first->0->>'id' = second->0->>'id', 'stable persistent Adzuna ID');
  perform set_config('test.job', first->0->>'id', true);
  perform set_config('test.job_fixture', input::text, true);
end;
$$;
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
select pg_temp.check_true((select count(*) from public.jobs) = 1, 'provider jobs deduplicated');
select pg_temp.check_true((select source_attribution = 'Adzuna' and description_completeness = 'excerpt'
  from public.jobs where id = current_setting('test.job')::uuid), 'provider attribution and completeness persist');
select pg_temp.check_true((select count(*) from public.job_matches) = 1, 'match upsert deduplicated');
select pg_temp.check_true((select count(*) from public.agent_runs) = 2, 'only own agent runs are visible');
select pg_temp.check_true(exists(select 1 from public.agent_runs where status = 'partial'), 'finish records the outcome');
update public.job_matches set status = 'saved' where job_id = current_setting('test.job')::uuid;
select pg_temp.expect_error('update public.job_matches set fit_score = 100', '42501');
select pg_temp.expect_error($code$update public.jobs set company = 'forged'$code$, '42501');
reset role;

set local role service_role;
select pg_temp.check_true((public.record_job_search('00000000-0000-4000-8000-000000000001', null,
  current_setting('test.job_fixture')::jsonb)->0->>'status') = 'saved', 'research preserves the saved state');
select public.record_job_search('00000000-0000-4000-8000-000000000001', null, '[{
  "externalId":"manual-synthetic-1","source":"User provided","sourceAttribution":"User-provided job description",
  "title":"Synthetic Engineer","company":"Synthetic Co","location":"Remote","description":"Synthetic description",
  "url":null,"workplace":"unknown","descriptionCompleteness":"unknown","fitScore":60,
  "recommendation":"maybe","reasons":[],"gaps":[],"requiredSkills":[],"preferredSkills":[],"uncertainties":[]
}]'::jsonb);
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
select pg_temp.check_true(exists(select 1 from public.jobs where source = 'User provided'
  and source_attribution = 'User-provided job description' and description_completeness = 'unknown' and url is null),
  'manual pasted descriptions persist without an invented listing URL');
do $$
declare
  job uuid := current_setting('test.job')::uuid;
  original uuid := current_setting('test.resume_first')::uuid;
  replacement uuid := current_setting('test.resume_second')::uuid;
  app public.applications;
begin
  app := public.create_application(job, original);
  perform set_config('test.application', app.id::text, true);
  perform pg_temp.expect_error(format('select public.create_application(%L, %L)', job, original), '23505');
  perform pg_temp.expect_error('update public.applications set status = ''submitted''', '42501');
  perform pg_temp.expect_error('update public.applications set draft_cover_letter = ''bypassed approval''', '42501');
  perform pg_temp.expect_error(format('select public.transition_application(%L, %s, %L, true)', app.id, app.revision, 'submitted'), '23514');
  app := public.transition_application(app.id, app.revision, 'preparing');
  perform pg_temp.expect_error(format('select public.transition_application(%L, %s, %L)', app.id, app.revision, 'ready_for_review'), '23514');
  app := public.save_application_draft(app.id, app.revision, original, E' \t\n', 'Cover letter');
  perform pg_temp.expect_error(format('select public.transition_application(%L, %s, %L)', app.id, app.revision, 'ready_for_review'), '23514');
  app := public.save_application_draft(app.id, app.revision, original, 'Draft for review', 'Cover letter');
  app := public.transition_application(app.id, app.revision, 'ready_for_review');
  app := public.transition_application(app.id, app.revision, 'approved');
  perform pg_temp.check_true(app.approved_resume_id = original and app.approved_draft_version = 2, 'approval binds the original and draft revision');

  perform pg_temp.expect_error(format('select public.transition_application(%L, %s, %L)', app.id, app.revision, 'submitted'), '23514');
  perform pg_temp.expect_error(format('select public.save_application_draft(%L, %s, %L, %L, %L)',
    app.id, app.revision, replacement, 'Draft for review', 'Cover letter'), '23514');
  app := public.save_application_draft(app.id, app.revision, replacement, 'Changed résumé', 'Changed cover');
  perform pg_temp.check_true(app.status = 'preparing' and app.approved_at is null and app.approved_resume_id is null
    and app.approved_draft_version is null and app.draft_version = 3, 'editing approved materials revokes approval');
  perform pg_temp.expect_error(format('select public.transition_application(%L, %s, %L, true)',
    app.id, app.revision, 'submitted'), '23514');
  perform pg_temp.check_true((select status = 'preparing' and draft_version = 3 and approved_at is null
      and approved_draft_version is null from public.applications where id = app.id),
    'fresh authenticated read after edit observes approval invalidation and the new draft version');
  perform pg_temp.expect_error(format('select public.transition_application(%L, %s, %L, true)', app.id, app.revision - 1, 'submitted'), '40001');
  perform pg_temp.check_true(exists (select 1 from public.application_events where application_id = app.id
    and kind = 'draft_saved' and details->>'resume' = 'Draft for review'), 'approved draft stays in history');
  perform pg_temp.check_true(exists (select 1 from public.application_events where application_id = app.id
    and kind = 'approval_invalidated'), 'invalidation event recorded');

  app := public.transition_application(app.id, app.revision, 'ready_for_review');
  app := public.transition_application(app.id, app.revision, 'approved');
  perform pg_temp.check_true(app.approved_draft_version = app.draft_version and app.approved_resume_id = replacement,
    'fresh approval binds the exact edited draft version and selected original résumé');
  perform pg_temp.expect_error(format('select public.transition_application(%L, %s, %L)',
    app.id, app.revision, 'submitted'), '23514');
  app := public.transition_application(app.id, app.revision, 'submitted', true);
  perform pg_temp.check_true(app.submitted_at is not null, 'explicit user confirmation records submission');
  perform pg_temp.expect_error(format('select public.transition_application(%L, %s, %L, true)',
    app.id, app.revision - 1, 'submitted'), '40001');
  perform pg_temp.check_true(exists (select 1 from public.application_events where application_id = app.id
    and details->>'submission_confirmation' = 'user_confirmed'), 'submission confirmation in history');
  perform pg_temp.expect_error(format('select public.save_application_draft(%L, %s, %L, %L, %L)',
    app.id, app.revision, replacement, 'Too late', 'Too late'), '23514');
  app := public.transition_application(app.id, app.revision, 'interview');
  app := public.transition_application(app.id, app.revision, 'offer');
  perform pg_temp.check_true(app.status = 'offer', 'post-submission statuses are validated');
end;
$$;
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
select pg_temp.check_true((select count(*) from public.candidate_profiles) = 0, 'other user cannot see private profile');
select pg_temp.check_true((select count(*) from public.resumes) = 0, 'other user cannot see originals');
select pg_temp.check_true((select count(*) from public.jobs) = 0, 'other user cannot see unrelated job');
select pg_temp.check_true((select count(*) from public.job_matches) = 0, 'other user cannot see matches');
select pg_temp.check_true((select count(*) from public.applications) = 0, 'other user cannot see applications');
select pg_temp.check_true((select count(*) from public.application_events) = 0, 'other user cannot see approval history');
select pg_temp.check_true((select count(*) from public.agent_runs) = 1, 'other user sees only own operation');
select pg_temp.check_true((select count(*) from storage.objects where bucket_id = 'resumes') = 0, 'other user cannot read private PDF');
select pg_temp.expect_error(format('select public.create_resume_version(%L, %L, %L, %L)',
  'New', 'Custom', 'Text', current_setting('test.resume_first')), '42501');
select pg_temp.expect_error($code$select public.create_resume_version('New', 'Custom', 'Text', null,
  '00000000-0000-4000-8000-000000000001/owner.pdf', 'owner.pdf')$code$, '42501');
select pg_temp.expect_error(format('select public.create_application(%L, %L)',
  current_setting('test.job'), current_setting('test.resume_first')), '42501');
select pg_temp.expect_error(format('select public.transition_application(%L, 1, %L)',
  current_setting('test.application'), 'approved'), '42501');
reset role;

select 'ok 1 - ownership, original versions, quotas, persistent deduplication and application state' as tap;
rollback;
