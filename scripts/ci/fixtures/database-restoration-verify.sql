\set ON_ERROR_STOP on
begin;
do $$
declare
  v_count integer;
  v_rejected boolean := false;
begin
  select count(*) into v_count from supabase_migrations.schema_migrations where version in (
    '20261225000100','20261225000200','20261226000100','20261226000200','20261226000300',
    '20261226000400','20261226000500','20261226000600','20261226000900','20261226001000',
    '20261226001100','20261226001200','20261226001300','20261227000100','20261227000200',
    '20261227000300','20261227000400','20261229000100','20261229000200','20261230000100');
  if v_count <> 20 then raise exception 'Migration history count mismatch'; end if;
  if not exists (select 1 from public.job_provider_controls where provider = 'jsearch'
    and not enabled and permission_status = 'review_required' and subscription_expires_at is null)
    or exists (select 1 from public.jsearch_quota_windows)
    or exists (select 1 from public.job_provider_source_controls where provider = 'jsearch') then
    raise exception 'JSearch must restore without activation, a quota window, or publisher permissions';
  end if;
  if (select count(*) from auth.users where id in
      ('00000000-0000-4000-8000-000000000a01','00000000-0000-4000-8000-000000000a02')) <> 2 then
    raise exception 'Synthetic Auth records did not restore';
  end if;
  if (select count(*) from public.candidate_profiles where user_id in
      ('00000000-0000-4000-8000-000000000a01','00000000-0000-4000-8000-000000000a02')) <> 2
     or (select count(*) from public.resumes where id = '00000000-0000-4000-8000-000000000a03'
       and user_id = '00000000-0000-4000-8000-000000000a01') <> 1
     or (select count(*) from public.job_matches where user_id = '00000000-0000-4000-8000-000000000a01'
       and job_id = '00000000-0000-4000-8000-000000000a04' and resume_id = '00000000-0000-4000-8000-000000000a03') <> 1
     or (select count(*) from public.applications where user_id = '00000000-0000-4000-8000-000000000a01'
       and job_id = '00000000-0000-4000-8000-000000000a04' and resume_id = '00000000-0000-4000-8000-000000000a03') <> 1
     or (select count(*) from public.application_events where kind = 'created') <> 1
     or (select count(*) from storage.objects where bucket_id = 'resumes'
       and name = '00000000-0000-4000-8000-000000000a01/synthetic-restore.pdf'
       and owner_id = '00000000-0000-4000-8000-000000000a01') <> 1 then
    raise exception 'Synthetic counts or ownership relationships did not restore';
  end if;
  if not public.is_verifiable_usajobs_deadline(
      '{"applicationCloseDate":"2099-01-01T00:00:00.000Z"}'::jsonb,
      '2099-01-01T00:00:00.000Z'::timestamptz, clock_timestamp()) then
    raise exception 'Valid synthetic USAJOBS deadline invariant failed';
  end if;
  if not exists (select 1 from public.jobs where id = '00000000-0000-4000-8000-000000000a05'
      and provider_metadata = '{}'::jsonb) then
    raise exception 'Himalayas provider metadata was not cleared';
  end if;
  select count(*) into v_count from pg_trigger as t where t.tgname = 'account_data_write_guard'
    and t.tgrelid in ('public.candidate_profiles'::regclass,'public.resumes'::regclass,
      'public.job_matches'::regclass,'public.applications'::regclass,'public.application_events'::regclass,
      'public.agent_runs'::regclass,'public.agent_run_results'::regclass,'public.agent_run_jobs'::regclass,
      'public.job_match_resume_scores'::regclass)
    and (t.tgtype & 3) = 3 and (t.tgtype & 20) = 20 and not t.tgisinternal;
  if v_count <> 9 then raise exception 'Account write guards missing'; end if;
  if not exists (select 1 from pg_policy as p where p.polrelid = 'storage.objects'::regclass
      and p.polname = 'resume_file_insert' and p.polcmd = 'a'
      and position('account_writes_allowed()' in pg_get_expr(p.polwithcheck,p.polrelid)) > 0) then
    raise exception 'Storage upload deletion barrier is missing';
  end if;
  if (select relrowsecurity from pg_class where oid='public.candidate_profiles'::regclass) is distinct from true
     or (select relrowsecurity from pg_class where oid='public.resumes'::regclass) is distinct from true
     or (select relrowsecurity from pg_class where oid='public.applications'::regclass) is distinct from true then
    raise exception 'Expected RLS is not enabled';
  end if;
  begin
    insert into public.jobs (source,external_id,title,company,location,description,url,workplace,
      provider_expires_at,provider_metadata)
    values ('USAJOBS','restore-invalid','Synthetic invalid','Synthetic','Remote','Synthetic',
      'https://example.test/invalid','remote',clock_timestamp()+interval '2 days','{}'::jsonb);
  exception when others then
    if sqlstate <> '23514' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'Unverifiable USAJOBS record was accepted'; end if;
end;
$$;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000a01';
do $$ begin
  if (select count(*) from public.candidate_profiles) <> 1
     or (select count(*) from public.resumes) <> 1
     or (select count(*) from public.applications) <> 1 then
    raise exception 'Owner RLS visibility failed';
  end if;
end;
$$;
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000a02';
do $$ begin
  if (select count(*) from public.candidate_profiles) <> 1
     or (select count(*) from public.resumes) <> 0
     or (select count(*) from public.applications) <> 0 then
    raise exception 'Cross-user RLS isolation failed';
  end if;
end;
$$;
reset role;

set local role service_role;
select public.begin_account_deletion('00000000-0000-4000-8000-000000000a01');
reset role;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000a01';
do $$
declare
  v_rejected boolean := false;
begin
  begin
    perform public.create_resume_version('Late synthetic write','Custom','Synthetic only');
  exception when others then
    if sqlstate <> '55000' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then
    raise exception 'Deletion barrier did not block a new résumé';
  end if;
end;
$$;
reset role;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000a02';
select public.create_resume_version('Unaffected synthetic résumé','Custom','Synthetic only');
reset role;
select 'restoration assertions passed' as status;
rollback;
