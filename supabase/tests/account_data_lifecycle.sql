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
  ('00000000-0000-4000-8000-000000000091', 'lifecycle-owner@example.test'),
  ('00000000-0000-4000-8000-000000000092', 'lifecycle-other@example.test');
insert into public.candidate_profiles (user_id, full_name) values
  ('00000000-0000-4000-8000-000000000091', 'Synthetic lifecycle owner'),
  ('00000000-0000-4000-8000-000000000092', 'Synthetic unaffected user');
insert into public.resumes (id, user_id, version, label, category, resume_text) values
  ('00000000-0000-4000-8000-000000000093', '00000000-0000-4000-8000-000000000091', 1, 'Synthetic résumé', 'Custom', 'Synthetic résumé body'),
  ('00000000-0000-4000-8000-000000000094', '00000000-0000-4000-8000-000000000092', 1, 'Other résumé', 'Custom', 'Other synthetic résumé body');
insert into public.jobs (id, source, external_id, title, company, location, description, url, workplace)
values ('00000000-0000-4000-8000-000000000096', 'CI', 'account-lifecycle-synthetic', 'Synthetic role',
  'Synthetic employer', 'Remote', 'Synthetic test job', 'https://example.test/lifecycle', 'remote');
insert into public.job_matches (user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps)
values ('00000000-0000-4000-8000-000000000091', '00000000-0000-4000-8000-000000000096',
  '00000000-0000-4000-8000-000000000093', 70, 'maybe', array['synthetic'], array[]::text[]);
insert into public.agent_runs (id, user_id, operation, status) values
  ('00000000-0000-4000-8000-000000000095', '00000000-0000-4000-8000-000000000091', 'search-jobs', 'running');

select pg_temp.check_true(has_table_privilege('anon', 'public.account_deletion_locks', 'select') is false
    and has_table_privilege('authenticated', 'public.account_deletion_locks', 'select') is false
    and has_table_privilege('service_role', 'public.account_deletion_locks', 'select') is false
    and (select relrowsecurity from pg_class where oid = 'public.account_deletion_locks'::regclass),
  'deletion barrier table is inaccessible to API and service roles');
select pg_temp.check_true(has_function_privilege('service_role', 'public.begin_account_deletion(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.begin_account_deletion(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.begin_account_deletion(uuid)', 'execute'),
  'only trusted server administration can begin deletion');
select pg_temp.check_true(has_function_privilege('service_role', 'public.account_deletion_verified(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.account_deletion_verified(uuid)', 'execute'),
  'deletion verification is server-only');
select pg_temp.check_true(not has_table_privilege('authenticated', 'public.resumes', 'insert')
    and has_function_privilege('authenticated', 'public.create_resume_version(text,text,text,uuid,text,text)', 'execute')
    and has_function_privilege('authenticated', 'public.create_application(uuid,uuid)', 'execute')
    and has_table_privilege('authenticated', 'public.candidate_profiles', 'insert')
    and has_table_privilege('authenticated', 'public.candidate_profiles', 'update'),
  'lifecycle checks use authorized write RPCs and table grants while direct résumé inserts remain unavailable');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000091';
select pg_temp.expect_error($q$insert into public.resumes (user_id, version, label, category, resume_text)
  values ('00000000-0000-4000-8000-000000000091', 1, 'Direct insert attempt', 'Custom', 'Unauthorized write')$q$, '42501');
reset role;

-- Exercise owner RLS before the target account has a deletion lock. The
-- BEFORE write trigger must therefore allow this account-state check through
-- so the policy WITH CHECK is the mechanism that rejects the forged owner.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000092';
select pg_temp.check_true(public.account_writes_allowed(), 'other account is writable before the owner deletion starts');
select pg_temp.expect_error($q$insert into public.candidate_profiles (user_id, full_name)
  values ('00000000-0000-4000-8000-000000000091', 'Forged owner')$q$, '42501');
update public.candidate_profiles set full_name = 'Cross-user edit attempt'
where user_id = '00000000-0000-4000-8000-000000000091';
reset role;

select public.begin_account_deletion('00000000-0000-4000-8000-000000000091');
select pg_temp.check_true(public.account_deletion_pending('00000000-0000-4000-8000-000000000091'),
  'server barrier is durable and visible to its private status check');
select pg_temp.check_true(not has_function_privilege('authenticated', 'public.account_deletion_pending(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.account_deletion_pending(uuid)', 'execute'),
  'deletion status RPC is not exposed to clients');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000091';
select pg_temp.check_true(not public.account_writes_allowed(), 'pending deletion disables new résumé storage uploads');
select pg_temp.expect_error($q$select public.create_resume_version('Late résumé', 'Custom', 'Late write')$q$, '55000');
select pg_temp.expect_error($q$update public.candidate_profiles set full_name = 'Late edit'
  where user_id = '00000000-0000-4000-8000-000000000091'$q$, '55000');
reset role;

-- An already running run can close its status, but cannot add result content.
update public.agent_runs set status = 'completed', completed_at = clock_timestamp()
where id = '00000000-0000-4000-8000-000000000095';
select pg_temp.expect_error($q$insert into public.agent_runs (user_id, operation)
  values ('00000000-0000-4000-8000-000000000091', 'search-jobs')$q$, '55000');
select pg_temp.expect_error($q$insert into public.agent_run_results
  (run_id, user_id, resume_id, status, request, usage, events)
  values ('00000000-0000-4000-8000-000000000095', '00000000-0000-4000-8000-000000000091',
    '00000000-0000-4000-8000-000000000093', 'completed', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb)$q$, '55000');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000091';
select pg_temp.expect_error($q$select public.create_application(
  '00000000-0000-4000-8000-000000000096', '00000000-0000-4000-8000-000000000093')$q$, '55000');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000092';
select pg_temp.check_true(public.account_writes_allowed(), 'another account remains writable during deletion');
select public.create_resume_version('Unaffected résumé', 'Custom', 'Unaffected synthetic body');
select pg_temp.check_true(exists (select 1 from public.resumes
  where user_id = '00000000-0000-4000-8000-000000000092' and label = 'Unaffected résumé' and version = 1),
  'another account data is not touched by the owner barrier');
reset role;
select pg_temp.check_true((select full_name = 'Synthetic lifecycle owner' from public.candidate_profiles
  where user_id = '00000000-0000-4000-8000-000000000091'),
  'RLS prevents another account from changing the deleting owner profile');

select pg_temp.check_true(not has_function_privilege('anon', 'public.guard_account_data_write()', 'execute')
    and not has_function_privilege('authenticated', 'public.guard_account_data_write()', 'execute')
    and not has_function_privilege('service_role', 'public.guard_account_data_write()', 'execute')
    and (select count(*) = 9 and bool_and((t.tgtype & 3) = 3 and (t.tgtype & 20) = 20 and not t.tgisinternal)
      from pg_trigger t where t.tgname = 'account_data_write_guard'
        and t.tgrelid in ('public.candidate_profiles'::regclass, 'public.resumes'::regclass,
          'public.job_matches'::regclass, 'public.applications'::regclass,
          'public.application_events'::regclass, 'public.agent_runs'::regclass,
          'public.agent_run_results'::regclass, 'public.agent_run_jobs'::regclass,
          'public.job_match_resume_scores'::regclass)),
  'private user tables use non-callable insert/update lifecycle guards');
select pg_temp.check_true(exists (
    select 1 from pg_policy as policy
    where policy.polrelid = 'storage.objects'::regclass
      and policy.polname = 'resume_file_insert'
      and policy.polcmd = 'a'
      and position('account_writes_allowed()' in pg_get_expr(policy.polwithcheck, policy.polrelid)) > 0
  ),
  'private résumé upload policy checks the account deletion barrier');

select 'ok 1 - account export/deletion ownership barriers, agent drain, Storage guard, and unaffected accounts' as tap;
rollback;
