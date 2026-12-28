\set ON_ERROR_STOP on
begin;
select '1..1' as tap;

create function pg_temp.check_true(p_result boolean, p_description text) returns void
language plpgsql as $$ begin if p_result is not true then raise exception 'Failed: %', p_description; end if; end; $$;
create function pg_temp.expect_error(p_statement text, p_code text) returns void
language plpgsql as $$ begin begin execute p_statement; exception when others then
  if sqlstate = p_code then return; end if; raise; end; raise exception 'Expected SQLSTATE %: %', p_code, p_statement; end; $$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000061', 'multi-resume-owner@example.test'),
  ('00000000-0000-4000-8000-000000000062', 'multi-resume-other@example.test');
set local role service_role;
insert into public.resumes (id, user_id, series_id, version, label, category, resume_text, is_default) values
  ('10000000-0000-4000-8000-000000000061', '00000000-0000-4000-8000-000000000061', '20000000-0000-4000-8000-000000000061', 1, 'Software', 'Software Engineer', 'Synthetic software résumé with Python and APIs.', true),
  ('10000000-0000-4000-8000-000000000062', '00000000-0000-4000-8000-000000000061', '20000000-0000-4000-8000-000000000062', 1, 'ML', 'AI/ML Engineer', 'Synthetic ML résumé with model evaluation.', false),
  ('10000000-0000-4000-8000-000000000064', '00000000-0000-4000-8000-000000000061', '20000000-0000-4000-8000-000000000064', 1, 'Referenced recommendation', 'Custom', 'Synthetic résumé referenced only by a saved job recommendation.', false),
  ('10000000-0000-4000-8000-000000000065', '00000000-0000-4000-8000-000000000061', '20000000-0000-4000-8000-000000000065', 1, 'Historical comparison only', 'Custom', 'Synthetic résumé referenced only by a historical comparison.', false),
  ('10000000-0000-4000-8000-000000000066', '00000000-0000-4000-8000-000000000061', '20000000-0000-4000-8000-000000000066', 1, 'Saved comparison only', 'Custom', 'Synthetic résumé referenced only by a saved per-résumé score.', false),
  ('10000000-0000-4000-8000-000000000063', '00000000-0000-4000-8000-000000000062', '20000000-0000-4000-8000-000000000063', 1, 'Other', 'Software Engineer', 'Other synthetic résumé.', true);
insert into public.jobs (id, source, external_id, title, company, location, description, url, workplace)
values ('30000000-0000-4000-8000-000000000061', 'Jobicy', 'multi-resume-1', 'Software Engineer', 'Synthetic Co', 'Remote', 'Build and test software.', 'https://example.test/job', 'remote');
insert into public.job_matches (user_id, job_id, resume_id, fit_score, original_fit_score, eligibility_penalty, eligibility_penalties, eligibility_assessment, recommendation, reasons, gaps)
values ('00000000-0000-4000-8000-000000000061', '30000000-0000-4000-8000-000000000061', '10000000-0000-4000-8000-000000000061', 70, 70, 0, '[]', '{}', 'maybe', array['Software evidence'], '{}');
insert into public.applications (user_id, job_id, resume_id, status, draft_resume, draft_cover_letter, draft_version,
  approved_at, approved_resume_id, approved_draft_version)
values ('00000000-0000-4000-8000-000000000061', '30000000-0000-4000-8000-000000000061',
  '10000000-0000-4000-8000-000000000061', 'approved', 'Synthetic approved draft', 'Synthetic approved letter', 1,
  clock_timestamp(), '10000000-0000-4000-8000-000000000061', 1);
select pg_temp.check_true((select resume_selection_mode = 'manual' and recommended_resume_id is null
  from public.job_matches where user_id = '00000000-0000-4000-8000-000000000061'
    and job_id = '30000000-0000-4000-8000-000000000061'), 'legacy match rows retain compatible manual-selection defaults');
select pg_temp.check_true(has_function_privilege('service_role', 'public.record_job_search_with_resume_selection(uuid,uuid,jsonb,text)', 'EXECUTE'), 'service role can persist server-computed comparisons');
select pg_temp.check_true(not has_function_privilege('anon', 'public.record_job_search_with_resume_selection(uuid,uuid,jsonb,text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.record_job_search_with_resume_selection(uuid,uuid,jsonb,text)', 'EXECUTE')
  and not has_function_privilege('authenticator', 'public.record_job_search_with_resume_selection(uuid,uuid,jsonb,text)', 'EXECUTE'), 'clients cannot submit trusted comparison scores');
reset role;

set local role service_role;
select pg_temp.check_true(jsonb_array_length(public.record_job_search_with_resume_selection(
  '00000000-0000-4000-8000-000000000061', '10000000-0000-4000-8000-000000000061',
  jsonb_build_array(jsonb_build_object(
    'source','Jobicy','externalId','multi-resume-1','title','Software Engineer','company','Synthetic Co','location','Remote',
    'description','Build and test software.','url','https://example.test/job','workplace','remote','fitScore',84,
    'originalFitScore',84,'eligibilityPenalty',0,'eligibilityPenalties','[]'::jsonb,'eligibilityAssessment','{}'::jsonb,
    'recommendation','apply','reasons',jsonb_build_array('Software evidence'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb,
    'resumeId','10000000-0000-4000-8000-000000000062','recommendedResumeId','10000000-0000-4000-8000-000000000062',
    'resumeScores',jsonb_build_array(
      jsonb_build_object('resumeId','10000000-0000-4000-8000-000000000061','originalFitScore',70,'fitScore',70,'eligibilityPenalty',0,'recommendation','maybe','reasons',jsonb_build_array('Software evidence'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb,'eligibilityAssessment','{}'::jsonb),
      jsonb_build_object('resumeId','10000000-0000-4000-8000-000000000062','originalFitScore',84,'fitScore',84,'eligibilityPenalty',0,'recommendation','apply','reasons',jsonb_build_array('ML evidence'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb,'eligibilityAssessment','{}'::jsonb)
    )
  )), 'automatic')) = 1, 'bounded automatic comparison persists all per-résumé scores');
select pg_temp.check_true((select resume_id = '10000000-0000-4000-8000-000000000062'
  and recommended_resume_id = resume_id and resume_selection_mode = 'automatic'
  from public.job_matches where user_id = '00000000-0000-4000-8000-000000000061'
    and job_id = '30000000-0000-4000-8000-000000000061'), 'best résumé is bound to the saved match');
select pg_temp.check_true((select count(*) = 2 from public.job_match_resume_scores
  where user_id = '00000000-0000-4000-8000-000000000061' and job_id = '30000000-0000-4000-8000-000000000061'), 'one private score row exists per compared résumé');
insert into public.agent_runs (id, user_id, operation, status)
values ('40000000-0000-4000-8000-000000000061', '00000000-0000-4000-8000-000000000061', 'run-agent', 'running');
select public.persist_agent_result(
  '00000000-0000-4000-8000-000000000061', '40000000-0000-4000-8000-000000000061',
  '10000000-0000-4000-8000-000000000061', 'completed', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb,
  jsonb_build_array(jsonb_build_object(
    'job', jsonb_build_object('id','30000000-0000-4000-8000-000000000061','resumeId','10000000-0000-4000-8000-000000000062',
      'recommendedResumeId','10000000-0000-4000-8000-000000000062','resumeSelectionMode','automatic','fitScore',84,
      'originalFitScore',84,'eligibilityPenalty',0,'eligibilityPenalties','[]'::jsonb,'eligibilityAssessment','{}'::jsonb,
      'recommendation','apply','reasons',jsonb_build_array('ML evidence'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb,
      'resumeScores',jsonb_build_array(jsonb_build_object('resumeId','10000000-0000-4000-8000-000000000061','resumeLabel','Software · v1','fitScore',70),
        jsonb_build_object('resumeId','10000000-0000-4000-8000-000000000062','resumeLabel','ML · v1','fitScore',84))),
    'assessment', jsonb_build_object('assessment','Synthetic review','verdict','proceed')
  ))
);
select pg_temp.check_true((select resume_id = '10000000-0000-4000-8000-000000000062'
  and recommended_resume_id = resume_id and resume_selection_mode = 'automatic' and jsonb_array_length(resume_scores) = 2
  from public.agent_run_jobs where run_id = '40000000-0000-4000-8000-000000000061'), 'agent history retains the per-job résumé and bounded comparison set');
update public.agent_run_jobs set resume_scores = resume_scores || jsonb_build_array(jsonb_build_object(
  'resumeId','10000000-0000-4000-8000-000000000065','resumeLabel','Historical comparison only','fitScore',61))
where run_id = '40000000-0000-4000-8000-000000000061';
insert into public.agent_runs (id, user_id, operation, status)
values ('40000000-0000-4000-8000-000000000062', '00000000-0000-4000-8000-000000000061', 'run-agent', 'running');
select public.persist_agent_result(
  '00000000-0000-4000-8000-000000000061', '40000000-0000-4000-8000-000000000062',
  '10000000-0000-4000-8000-000000000061', 'completed', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb,
  jsonb_build_array(jsonb_build_object('job',jsonb_build_object('id','30000000-0000-4000-8000-000000000061',
    'fitScore',70,'recommendation','maybe','reasons','[]'::jsonb,'gaps','[]'::jsonb,'uncertainties','[]'::jsonb),
    'assessment',jsonb_build_object('assessment','Legacy synthetic review','verdict','review')))
);
select pg_temp.check_true((select resume_id = '10000000-0000-4000-8000-000000000061'
  and recommended_resume_id = resume_id and resume_selection_mode = 'manual' and resume_scores = '[]'::jsonb
  from public.agent_run_jobs where run_id = '40000000-0000-4000-8000-000000000062'), 'legacy agent payloads remain compatible with one bound résumé');
insert into public.jobs (id, source, external_id, title, company, location, description, url, workplace)
values ('30000000-0000-4000-8000-000000000062', 'Himalayas', 'multi-resume-retention', 'Synthetic Engineer', 'Synthetic Co', 'Remote',
  'Synthetic full listing that will be redacted in this transaction.', 'https://himalayas.app/jobs/synthetic', 'remote');
insert into public.job_matches (user_id, job_id, resume_id, fit_score, original_fit_score, eligibility_penalty,
  eligibility_penalties, eligibility_assessment, recommendation, reasons, gaps)
values ('00000000-0000-4000-8000-000000000061', '30000000-0000-4000-8000-000000000062',
  '10000000-0000-4000-8000-000000000061', 82, 90, 8, '[{"requirement":"synthetic unknown","points":8}]',
  '{"status":"unknown"}', 'maybe', array['Synthetic provider evidence'], array['Synthetic gap']);
insert into public.job_match_resume_scores (user_id, job_id, resume_id, original_fit_score, fit_score,
  eligibility_penalty, eligibility_penalties, eligibility_assessment, recommendation, matching_qualifications, gaps)
values ('00000000-0000-4000-8000-000000000061', '30000000-0000-4000-8000-000000000062',
  '10000000-0000-4000-8000-000000000061', 90, 82, 8, '[{"requirement":"synthetic unknown","points":8}]',
  '{"status":"unknown"}', 'maybe', array['Synthetic provider evidence'], array['Synthetic gap']);
insert into public.agent_runs (id, user_id, operation, status)
values ('40000000-0000-4000-8000-000000000063', '00000000-0000-4000-8000-000000000061', 'run-agent', 'running');
select public.persist_agent_result(
  '00000000-0000-4000-8000-000000000061', '40000000-0000-4000-8000-000000000063',
  '10000000-0000-4000-8000-000000000061', 'awaiting_approval', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb,
  jsonb_build_array(jsonb_build_object(
    'job', jsonb_build_object('id','30000000-0000-4000-8000-000000000062','resumeId','10000000-0000-4000-8000-000000000061',
      'recommendedResumeId','10000000-0000-4000-8000-000000000061','resumeSelectionMode','automatic','fitScore',82,
      'originalFitScore',90,'eligibilityPenalty',8,'eligibilityPenalties',jsonb_build_array(jsonb_build_object('requirement','synthetic unknown','points',8)),
      'eligibilityAssessment',jsonb_build_object('status','unknown'),'recommendation','apply','reasons',jsonb_build_array('Synthetic provider evidence'),
      'gaps',jsonb_build_array('Synthetic gap'),'uncertainties','[]'::jsonb,
      'resumeScores',jsonb_build_array(jsonb_build_object('resumeId','10000000-0000-4000-8000-000000000061','resumeLabel','Software · v1','fitScore',82))),
    'assessment', jsonb_build_object('assessment','Synthetic assessment','verdict','proceed'),
    'draft', jsonb_build_object('resume','Synthetic user draft','cover_letter','Synthetic user letter')
  ))
);
select public.redact_himalayas_listing_content(array['multi-resume-retention']);
select pg_temp.check_true((select fit_score = 0 and original_fit_score = 0 and eligibility_penalty = 0
  and eligibility_penalties = '[]'::jsonb and eligibility_assessment = '{}'::jsonb
  and recommendation = 'maybe' and cardinality(matching_qualifications) = 0
  from public.job_match_resume_scores where job_id = '30000000-0000-4000-8000-000000000062'), 'Himalayas redaction clears per-résumé provider scores and evidence');
select pg_temp.check_true((select jsonb_array_length(resume_scores) = 0 and draft_resume = 'Synthetic user draft'
  and draft_cover_letter = 'Synthetic user letter' and recommendation = 'maybe' and verdict = 'review'
  from public.agent_run_jobs where run_id = '40000000-0000-4000-8000-000000000063'), 'Himalayas redaction clears agent comparisons but retains user drafts for review');
insert into public.job_match_resume_scores (user_id, job_id, resume_id, original_fit_score, fit_score, recommendation, matching_qualifications)
values ('00000000-0000-4000-8000-000000000061', '30000000-0000-4000-8000-000000000062',
  '10000000-0000-4000-8000-000000000062', 99, 99, 'apply', array['Late provider evidence']);
select pg_temp.check_true((select original_fit_score = 0 and fit_score = 0 and recommendation = 'maybe'
  and cardinality(matching_qualifications) = 0 from public.job_match_resume_scores
  where job_id = '30000000-0000-4000-8000-000000000062' and resume_id = '10000000-0000-4000-8000-000000000062'), 'a late résumé comparison cannot restore redacted provider evidence');
insert into public.agent_runs (id, user_id, operation, status)
values ('40000000-0000-4000-8000-000000000064', '00000000-0000-4000-8000-000000000061', 'run-agent', 'running');
select public.persist_agent_result(
  '00000000-0000-4000-8000-000000000061', '40000000-0000-4000-8000-000000000064',
  '10000000-0000-4000-8000-000000000061', 'awaiting_approval', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb,
  jsonb_build_array(jsonb_build_object(
    'job', jsonb_build_object('id','30000000-0000-4000-8000-000000000062','resumeId','10000000-0000-4000-8000-000000000061',
      'recommendedResumeId','10000000-0000-4000-8000-000000000061','resumeSelectionMode','automatic','fitScore',95,
      'originalFitScore',95,'eligibilityPenalty',0,'eligibilityPenalties','[]'::jsonb,'eligibilityAssessment','{}'::jsonb,
      'recommendation','apply','reasons',jsonb_build_array('Late provider evidence'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb,
      'resumeScores',jsonb_build_array(jsonb_build_object('resumeId','10000000-0000-4000-8000-000000000061','resumeLabel','Software · v1','fitScore',95))),
    'assessment', jsonb_build_object('assessment','Late provider assessment','verdict','proceed'),
    'draft', jsonb_build_object('resume','Retained late user draft','cover_letter','Retained late user letter')
  ))
);
select pg_temp.check_true((select fit_score = 0 and original_fit_score = 0 and jsonb_array_length(resume_scores) = 0
  and recommendation = 'maybe' and verdict = 'review' and draft_resume = 'Retained late user draft'
  and draft_cover_letter = 'Retained late user letter' from public.agent_run_jobs
  where run_id = '40000000-0000-4000-8000-000000000064'), 'late agent persistence cannot recreate actionable redacted content and keeps user drafts');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000061';
select pg_temp.check_true((select count(*) = 4 from public.job_match_resume_scores), 'owner can read both Jobicy comparisons and both redacted Himalayas comparison rows');
select pg_temp.expect_error($q$insert into public.job_match_resume_scores (user_id,job_id,resume_id,original_fit_score,fit_score,recommendation) values (auth.uid(),'30000000-0000-4000-8000-000000000061','10000000-0000-4000-8000-000000000061',1,1,'maybe')$q$, '42501');
select pg_temp.expect_error($q$select public.set_job_match_resume_selection('30000000-0000-4000-8000-000000000061','10000000-0000-4000-8000-000000000063')$q$, '42501');
select public.set_job_match_resume_selection('30000000-0000-4000-8000-000000000061','10000000-0000-4000-8000-000000000061');
select pg_temp.check_true((select resume_override_id = '10000000-0000-4000-8000-000000000061'
  from public.job_matches where job_id = '30000000-0000-4000-8000-000000000061'), 'owner override is recorded without changing application history');
select pg_temp.check_true((select resume_id = approved_resume_id and draft_resume = 'Synthetic approved draft' and status = 'approved'
  from public.applications where job_id = '30000000-0000-4000-8000-000000000061'), 'résumé choice leaves existing approved application materials unchanged');
reset role;

set local role service_role;
select public.record_job_search_with_resume_selection(
  '00000000-0000-4000-8000-000000000061', '10000000-0000-4000-8000-000000000061',
  jsonb_build_array(jsonb_build_object(
    'source','Jobicy','externalId','multi-resume-1','title','Software Engineer','company','Synthetic Co','location','Remote',
    'description','Build and test software.','url','https://example.test/job','workplace','remote',
    'fitScore',84,'originalFitScore',84,'eligibilityPenalty',0,'eligibilityPenalties','[]'::jsonb,
    'eligibilityAssessment','{}'::jsonb,'recommendation','apply','reasons',jsonb_build_array('Synthetic comparison'),
    'gaps','[]'::jsonb,'uncertainties','[]'::jsonb,
    'resumeId','10000000-0000-4000-8000-000000000062',
    'recommendedResumeId','10000000-0000-4000-8000-000000000062',
    'resumeScores',jsonb_build_array(jsonb_build_object(
      'resumeId','10000000-0000-4000-8000-000000000062','originalFitScore',84,'fitScore',84,
      'eligibilityPenalty',0,'recommendation','apply','eligibilityAssessment','{}'::jsonb,
      'reasons',jsonb_build_array('Synthetic comparison'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb))
  )), 'automatic');
select pg_temp.check_true((select resume_id = '10000000-0000-4000-8000-000000000061'
  and recommended_resume_id = '10000000-0000-4000-8000-000000000062'
  and resume_override_id = '10000000-0000-4000-8000-000000000061'
  from public.job_matches where user_id = '00000000-0000-4000-8000-000000000061'
    and job_id = '30000000-0000-4000-8000-000000000061'), 'repeated search preserves the explicit active résumé override while refreshing the recommendation');
select pg_temp.check_true((select count(*) = 1 from public.job_match_resume_scores
  where user_id = '00000000-0000-4000-8000-000000000061' and job_id = '30000000-0000-4000-8000-000000000061'
    and resume_id = '10000000-0000-4000-8000-000000000062'), 'repeated search replaces stale scores outside the current comparison set');
reset role;

set local role service_role;
insert into public.job_match_resume_scores (user_id, job_id, resume_id, original_fit_score, fit_score, recommendation, matching_qualifications)
values ('00000000-0000-4000-8000-000000000061', '30000000-0000-4000-8000-000000000061',
  '10000000-0000-4000-8000-000000000066', 65, 65, 'maybe', array['Synthetic saved comparison']);
update public.job_matches set resume_selection_mode = 'automatic',
  recommended_resume_id = '10000000-0000-4000-8000-000000000064',
  resume_override_id = '10000000-0000-4000-8000-000000000061',
  resume_id = '10000000-0000-4000-8000-000000000061'
where user_id = '00000000-0000-4000-8000-000000000061'
  and job_id = '30000000-0000-4000-8000-000000000061';
reset role;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000061';
select pg_temp.check_true(public.begin_resume_family_delete('10000000-0000-4000-8000-000000000066')->>'action' = 'archived',
  'a résumé referenced only by a saved per-résumé score is archived instead of cascade-deleted');
select pg_temp.check_true(public.begin_resume_family_delete('10000000-0000-4000-8000-000000000065')->>'action' = 'archived',
  'a résumé referenced only inside historical agent comparison JSON is archived rather than deleted');
select pg_temp.check_true((select archived_at is not null from public.resumes where id = '10000000-0000-4000-8000-000000000065'),
  'résumé versions in historical comparison summaries remain available');
select pg_temp.check_true(public.begin_resume_family_delete('10000000-0000-4000-8000-000000000064')->>'action' = 'archived',
  'a résumé referenced only as a saved match recommendation is archived rather than deleted');
select pg_temp.check_true((select archived_at is not null from public.resumes where id = '10000000-0000-4000-8000-000000000064'),
  'recommended résumé history remains available after deletion request');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000062';
select pg_temp.check_true((select count(*) = 0 from public.job_match_resume_scores), 'another authenticated user cannot read the first owner résumé comparisons');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000061';
select pg_temp.check_true(public.begin_resume_family_delete('10000000-0000-4000-8000-000000000062')->>'action' = 'archived', 'agent history keeps a résumé version archived instead of deleting it');
select pg_temp.expect_error($q$select public.set_job_match_resume_selection('30000000-0000-4000-8000-000000000061','10000000-0000-4000-8000-000000000062')$q$, '42501');
select pg_temp.expect_error($q$select public.set_job_match_resume_selection('30000000-0000-4000-8000-000000000061',null)$q$, '42501');
reset role;

select 'ok 1 - per-résumé scoring, ownership, active-version restrictions, overrides, and application approval preservation' as tap;
rollback;
