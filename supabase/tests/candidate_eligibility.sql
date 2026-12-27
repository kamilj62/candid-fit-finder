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
  ('00000000-0000-4000-8000-000000000041', 'eligibility-owner@example.test'),
  ('00000000-0000-4000-8000-000000000042', 'eligibility-other@example.test');

-- Legacy rows retain their existing arrays and receive an empty, unconfirmed eligibility object.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000041';
insert into public.candidate_profiles (user_id, full_name, education, employment, technical_skills)
values (auth.uid(), 'Synthetic Owner', '[{"institution":"Example University","program":"Bachelor of Science","verified":false}]',
  '[{"organization":"Example Lab","title":"Assistant","experience_type":"employee","verified":false}]', array['Python']);
select pg_temp.check_true((select eligibility = '{}'::jsonb
  and education = '[{"institution":"Example University","program":"Bachelor of Science","verified":false}]'::jsonb
  and employment = '[{"organization":"Example Lab","title":"Assistant","experience_type":"employee","verified":false}]'::jsonb
  and technical_skills = array['Python']
  from public.candidate_profiles where user_id = auth.uid()), 'existing profile sections are preserved and eligibility starts unknown');
reset role;

set local role service_role;
insert into public.candidate_profiles (user_id, full_name, eligibility) values
  ('00000000-0000-4000-8000-000000000042', 'Synthetic Other', '{"current_enrollment":{"status":"confirmed","degree_level":"doctoral"}}');
reset role;

set local role anon;
select pg_temp.expect_error('select eligibility from public.candidate_profiles limit 1', '42501');
select pg_temp.expect_error($q$update public.candidate_profiles set eligibility = '{}'::jsonb$q$, '42501');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000041';
select pg_temp.check_true((select count(*) = 1 from public.candidate_profiles), 'authenticated user sees only their owned candidate profile');
update public.candidate_profiles set eligibility = '{"professional_experience_years":{"status":"confirmed","years":2}}'
  where user_id = auth.uid();
select pg_temp.check_true((select eligibility->'professional_experience_years'->>'status' = 'confirmed'
  from public.candidate_profiles where user_id = auth.uid()), 'owner can update structured eligibility');
do $$
declare v_rows integer;
begin
  update public.candidate_profiles set eligibility = '{}'::jsonb
    where user_id = '00000000-0000-4000-8000-000000000042';
  get diagnostics v_rows = row_count;
  perform pg_temp.check_true(v_rows = 0, 'owner cannot update another candidate profile');
end;
$$;
select pg_temp.expect_error($q$update public.candidate_profiles set eligibility = '[]'::jsonb where user_id = auth.uid()$q$, '23514');
select pg_temp.expect_error($q$update public.candidate_profiles set eligibility = jsonb_build_object('details', repeat('x', 9000)) where user_id = auth.uid()$q$, '23514');
reset role;

-- Emit the single TAP assertion only after every ownership, RLS, preservation,
-- and validation check above has completed successfully.
select 'ok 1 - candidate eligibility ownership, legacy preservation, RLS, and bounded validation' as tap;
rollback;
