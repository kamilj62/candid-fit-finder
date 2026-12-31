\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000a01', 'restore-owner@example.test'),
  ('00000000-0000-4000-8000-000000000a02', 'restore-other@example.test');

insert into public.candidate_profiles (user_id, full_name) values
  ('00000000-0000-4000-8000-000000000a01', 'Synthetic restoration owner'),
  ('00000000-0000-4000-8000-000000000a02', 'Synthetic restoration other');

insert into public.resumes (id, user_id, version, label, category, resume_text) values
  ('00000000-0000-4000-8000-000000000a03', '00000000-0000-4000-8000-000000000a01', 1,
   'Synthetic restore résumé', 'Custom', 'Synthetic content only');

insert into public.jobs
  (id, source, external_id, title, company, location, description, url, workplace, source_attribution)
values
  ('00000000-0000-4000-8000-000000000a04', 'Synthetic CI', 'restore-job', 'Synthetic role',
   'Synthetic employer', 'Remote', 'Synthetic description', 'https://example.test/restore-job',
   'remote', 'Synthetic CI'),
  ('00000000-0000-4000-8000-000000000a05', 'Himalayas', 'restore-himalayas', 'Synthetic listing',
   'Synthetic employer', 'Remote', 'Synthetic provider content for retention test',
   'https://example.test/himalayas', 'remote', 'Himalayas');

insert into public.jobs
  (id, source, external_id, title, company, location, description, url, workplace,
   source_attribution, provider_metadata, provider_expires_at)
values
  ('00000000-0000-4000-8000-000000000a06', 'USAJOBS', 'restore-usajobs', 'Synthetic federal role',
   'Synthetic agency', 'Remote', 'Synthetic listing', 'https://example.test/usajobs', 'remote',
   'USAJOBS', '{"applicationCloseDate":"2099-01-01T00:00:00.000Z"}'::jsonb,
   '2099-01-01T00:00:00.000Z'::timestamptz);

update public.jobs
set provider_metadata = '{"syntheticFixture":"must be cleared by migration 018"}'::jsonb
where id = '00000000-0000-4000-8000-000000000a05';

insert into public.job_matches
  (user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps)
values
  ('00000000-0000-4000-8000-000000000a01', '00000000-0000-4000-8000-000000000a04',
   '00000000-0000-4000-8000-000000000a03', 88, 'apply', array['Synthetic verified evidence'], array[]::text[]);

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000a01';
select public.create_application(
  '00000000-0000-4000-8000-000000000a04',
  '00000000-0000-4000-8000-000000000a03'
);
insert into storage.objects (bucket_id, name, owner_id)
values ('resumes', '00000000-0000-4000-8000-000000000a01/synthetic-restore.pdf',
        '00000000-0000-4000-8000-000000000a01');
reset role;

commit;
