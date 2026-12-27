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
  begin execute p_statement;
  exception when others then if sqlstate = p_code then return; end if; raise;
  end;
  raise exception 'Expected SQLSTATE %', p_code;
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000081', 'resume-owner@example.test'),
  ('00000000-0000-4000-8000-000000000082', 'resume-other@example.test');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000081';
insert into storage.objects (bucket_id, name, owner_id) values
  ('resumes', auth.uid()::text || '/protected.pdf', auth.uid()::text),
  ('resumes', auth.uid()::text || '/unreferenced.pdf', auth.uid()::text);
do $$
declare
  v_first public.resumes;
  v_second public.resumes;
  v_other public.resumes;
  v_unused public.resumes;
  v_result jsonb;
begin
  v_first := public.create_resume_version('Software résumé', 'Software Engineer', 'Synthetic original v1');
  v_second := public.create_resume_version('Software résumé', 'Software Engineer', 'Synthetic original v2', v_first.id);
  v_other := public.create_resume_version('AI résumé', 'AI/ML Engineer', 'Synthetic AI original', null,
    auth.uid()::text || '/protected.pdf', 'protected.pdf');
  perform pg_temp.expect_error(format('select public.create_resume_version(%L, %L, %L, null, %L, %L)',
    'Duplicate path', 'Custom', 'Synthetic duplicate path', auth.uid()::text || '/protected.pdf', 'protected.pdf'), '23505');
  perform pg_temp.check_true((select count(*) = 1 from public.resumes where object_path = (auth.uid()::text || '/protected.pdf')),
    'a private original cannot be linked to more than one retained résumé version');
  v_unused := public.create_resume_version('Unused résumé', 'Custom', 'Synthetic unreferenced original', null,
    auth.uid()::text || '/unreferenced.pdf', 'unreferenced.pdf');
  perform pg_temp.check_true(v_first.is_default and v_second.is_default and
    (select count(*) = 1 from public.resumes where user_id = auth.uid() and is_default),
    'new version inherits the family default without changing its immutable predecessor');
  perform pg_temp.check_true((select id = v_second.id from public.resumes where user_id = auth.uid() and is_default),
    'the latest version of the default family becomes the active default');
  perform pg_temp.check_true(v_first.resume_text = 'Synthetic original v1' and v_second.version = 2,
    'historical version content and order are preserved');

  perform public.update_resume_family_metadata(v_first.id, 'Software résumé - reviewed', 'Software Engineering');
  perform pg_temp.check_true((select count(*) = 2 from public.resumes where series_id = v_first.series_id
    and label = 'Software résumé - reviewed' and category = 'Software Engineering'), 'family metadata is updated across versions');
  perform public.set_default_resume(v_other.id);
  perform pg_temp.check_true((select count(*) = 1 from public.resumes where user_id = auth.uid() and is_default),
    'only one résumé version is default for the owner');
  perform set_config('test.resume_referenced', v_other.id::text, true);
  perform set_config('test.resume_unreferenced', v_unused.id::text, true);
  perform set_config('test.resume_family', v_first.id::text, true);
  perform set_config('test.resume_protected_file', auth.uid()::text || '/protected.pdf', true);
end;
$$;
select pg_temp.expect_error($sql$update public.resumes set resume_text = 'replacement'$sql$, '42501');
reset role;

set local role service_role;
insert into public.jobs (id, source, external_id, title, company, location, description, url, workplace)
values ('00000000-0000-4000-8000-000000000083', 'test', 'resume-management-job', 'Engineer', 'Example', 'Remote', 'Synthetic listing', 'https://example.test/job', 'remote');
insert into public.job_matches (user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps)
values ('00000000-0000-4000-8000-000000000081', '00000000-0000-4000-8000-000000000083', current_setting('test.resume_referenced')::uuid, 50, 'maybe', '{}', '{}');
insert into public.applications (user_id, job_id, resume_id)
values ('00000000-0000-4000-8000-000000000081', '00000000-0000-4000-8000-000000000083', current_setting('test.resume_referenced')::uuid);
insert into public.jobs (id, source, external_id, title, company, location, description, url, workplace)
values ('00000000-0000-4000-8000-000000000084', 'test', 'resume-management-job-2', 'Engineer', 'Example', 'Remote', 'Synthetic listing', 'https://example.test/job-2', 'remote');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000081';
do $$
declare v_result jsonb; v_resume uuid := current_setting('test.resume_referenced')::uuid;
begin
  v_result := public.begin_resume_family_delete(v_resume);
  perform pg_temp.check_true(v_result->>'action' = 'archived' and (v_result->>'reference_count')::bigint > 0,
    'referenced history is archived instead of permanently deleted');
  perform pg_temp.check_true((select count(*) = 1 from public.applications where resume_id = v_resume),
    'application history remains linked to its original version');
  perform pg_temp.check_true(not exists (select 1 from public.resumes where id = v_resume and is_default),
    'archived version is no longer the active default');
  perform pg_temp.check_true(exists (select 1 from storage.objects where name = current_setting('test.resume_protected_file')),
    'archiving referenced history retains its private original');

  v_result := public.begin_resume_family_delete(current_setting('test.resume_unreferenced')::uuid);
  perform pg_temp.check_true(v_result->>'action' = 'delete' and jsonb_typeof(v_result->'files') = 'array',
    'unreferenced family enters the explicit private-file deletion phase');
  perform pg_temp.expect_error(format('select public.archive_resume_family(%L)', current_setting('test.resume_unreferenced')::uuid), '40001');
  perform pg_temp.expect_error(format('select public.finalize_resume_family_delete(%L)', current_setting('test.resume_unreferenced')::uuid), '23514');
  delete from storage.objects where bucket_id = 'resumes' and name = (auth.uid()::text || '/unreferenced.pdf');
  perform pg_temp.check_true(public.finalize_resume_family_delete(current_setting('test.resume_unreferenced')::uuid),
    'unreferenced family finalizes after the owner removes its private file');
  perform pg_temp.check_true(not exists (select 1 from public.resumes where id = current_setting('test.resume_unreferenced')::uuid),
    'permanent deletion removes only the unreferenced résumé family');
  perform pg_temp.check_true((select resume_text = 'Synthetic original v1' and label = 'Software résumé - reviewed'
    from public.resumes where id = current_setting('test.resume_family')::uuid),
    'legacy content remains intact after metadata changes and another family deletion');
end;
$$;
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000082';
delete from storage.objects where bucket_id = 'resumes' and name = current_setting('test.resume_protected_file');
reset role;
set local role service_role;
select pg_temp.check_true((select count(*) = 1 from storage.objects where bucket_id = 'resumes'
  and name = current_setting('test.resume_protected_file')), 'another user cannot delete an owned private original');
reset role;

set local role service_role;
do $$
begin
  begin
    insert into public.job_matches (user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps)
      values ('00000000-0000-4000-8000-000000000081', '00000000-0000-4000-8000-000000000084',
        current_setting('test.resume_referenced')::uuid, 50, 'maybe', '{}', '{}');
  exception when sqlstate '42501' then return; end;
  raise exception 'Failed: archived résumés cannot be linked to new matches';
end;
$$;
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000082';
select pg_temp.check_true((select count(*) = 0 from public.resumes where user_id = '00000000-0000-4000-8000-000000000081'),
  'resume ownership RLS hides another user’s library');
select pg_temp.expect_error(format('select public.archive_resume_family(%L)', current_setting('test.resume_family')::uuid), '42501');
reset role;

select 'ok 1 - résumé families preserve history, enforce ownership, and delete only unreferenced versions' as tap;
rollback;
