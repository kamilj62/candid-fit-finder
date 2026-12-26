create function public.create_resume_version(
  p_label text, p_category text, p_resume_text text,
  p_previous_id uuid default null, p_object_path text default null, p_original_filename text default null
)
returns public.resumes
language plpgsql security definer set search_path = ''
as $$
declare
  account_id uuid := auth.uid();
  series uuid := gen_random_uuid();
  next_version integer := 1;
  result public.resumes;
begin
  if account_id is null then raise exception 'Sign in required' using errcode = '42501'; end if;

  if p_object_path is not null and not exists (
    select 1 from storage.objects o where o.bucket_id = 'resumes'
      and o.name = p_object_path and o.owner_id = account_id::text
      and (storage.foldername(o.name))[1] = account_id::text
  ) then
    raise exception 'Original file is unavailable' using errcode = '42501';
  end if;

  if p_previous_id is not null then
    select r.series_id into series from public.resumes r where r.user_id = account_id and r.id = p_previous_id;
    if not found then raise exception 'Résumé version is unavailable' using errcode = '42501'; end if;
    perform 1 from public.resumes r
      where r.user_id = account_id and r.series_id = series and r.version = 1 for update;
    select max(r.version) + 1 into next_version from public.resumes r
      where r.user_id = account_id and r.series_id = series;
  end if;

  insert into public.resumes (user_id, series_id, version, label, category, resume_text, object_path, original_filename)
    values (account_id, series, next_version, btrim(p_label), btrim(p_category),
      coalesce(p_resume_text, ''), p_object_path, p_original_filename)
    returning * into result;
  return result;
end;
$$;

create function public.reserve_agent_run(p_user_id uuid, p_operation text, p_per_minute integer, p_per_day integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  checked_at timestamptz;
  minute_count bigint;
  day_count bigint;
  minute_wait integer;
  day_wait integer;
  run_id uuid;
begin
  if p_per_minute is null or p_per_day is null
    or p_per_minute not between 1 and 1000 or p_per_day not between 1 and 100000 then
    raise exception 'Invalid agent limits';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_operation, 0));
  checked_at := clock_timestamp();
  select
    count(*) filter (where r.created_at > checked_at - interval '1 minute'),
    count(*),
    ceil(extract(epoch from (min(r.created_at) filter (where r.created_at > checked_at - interval '1 minute')
      + interval '1 minute' - checked_at))),
    ceil(extract(epoch from (min(r.created_at) + interval '24 hours' - checked_at)))
  into minute_count, day_count, minute_wait, day_wait
  from public.agent_runs r
  where r.user_id = p_user_id and r.operation = p_operation
    and r.created_at > checked_at - interval '24 hours';

  if minute_count >= p_per_minute or day_count >= p_per_day then
    return jsonb_build_object('retry_after', greatest(1,
      case when minute_count >= p_per_minute then minute_wait else 0 end,
      case when day_count >= p_per_day then day_wait else 0 end
    ));
  end if;

  insert into public.agent_runs (user_id, operation, created_at)
    values (p_user_id, p_operation, checked_at) returning id into run_id;
  return jsonb_build_object('run_id', run_id);
end;
$$;

create function public.finish_agent_run(p_user_id uuid, p_run_id uuid, p_status text)
returns void
language sql security definer set search_path = ''
as $$
  update public.agent_runs set status = p_status, completed_at = clock_timestamp()
  where user_id = p_user_id and id = p_run_id and status = 'running'
    and p_status in ('completed', 'partial', 'failed');
$$;

create function public.record_job_search(p_user_id uuid, p_resume_id uuid, p_matches jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  listing jsonb;
  persistent_id uuid;
  saved_status public.job_match_status;
  stored jsonb := '[]';
begin
  if p_resume_id is not null and not exists (
    select 1 from public.resumes where user_id = p_user_id and id = p_resume_id
  ) then raise exception 'Résumé version is unavailable' using errcode = '42501'; end if;

  if jsonb_typeof(p_matches) is distinct from 'array' or jsonb_array_length(p_matches) > 20 then
    raise exception 'Invalid search result batch';
  end if;

  -- Lock shared jobs in the same order for concurrent searches with overlapping results.
  for listing in select value from jsonb_array_elements(p_matches) order by value->>'externalId' loop
    insert into public.jobs (
      source, external_id, title, company, location, description, url, workplace,
      posted_at, salary_min, salary_max, category
    ) values (
      'Adzuna', listing->>'externalId', listing->>'title', listing->>'company', listing->>'location',
      listing->>'description', listing->>'url', listing->>'workplace', (listing->>'postedDate')::timestamptz,
      (listing->>'salaryMin')::numeric, (listing->>'salaryMax')::numeric, listing->>'category'
    ) on conflict (source, external_id) do update set
      title = excluded.title, company = excluded.company, location = excluded.location,
      description = excluded.description, url = excluded.url, workplace = excluded.workplace,
      posted_at = excluded.posted_at, salary_min = excluded.salary_min,
      salary_max = excluded.salary_max, category = excluded.category
    returning id into persistent_id;

    insert into public.job_matches (
      user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps,
      required_skills, preferred_skills, uncertainties
    ) values (
      p_user_id, persistent_id, p_resume_id, (listing->>'fitScore')::integer, listing->>'recommendation',
      array(select jsonb_array_elements_text(listing->'reasons')),
      array(select jsonb_array_elements_text(listing->'gaps')),
      array(select jsonb_array_elements_text(listing->'requiredSkills')),
      array(select jsonb_array_elements_text(listing->'preferredSkills')),
      array(select jsonb_array_elements_text(listing->'uncertainties'))
    ) on conflict (user_id, job_id) do update set
      resume_id = excluded.resume_id, fit_score = excluded.fit_score, recommendation = excluded.recommendation,
      reasons = excluded.reasons, gaps = excluded.gaps, required_skills = excluded.required_skills,
      preferred_skills = excluded.preferred_skills, uncertainties = excluded.uncertainties
    returning status into saved_status;

    stored := stored || jsonb_build_array(jsonb_build_object(
      'externalId', listing->>'externalId', 'id', persistent_id, 'status', saved_status
    ));
  end loop;
  return stored;
end;
$$;

create function public.create_application(p_job_id uuid, p_resume_id uuid)
returns public.applications
language plpgsql security definer set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  result public.applications;
begin
  if owner_id is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if not exists (select 1 from public.job_matches where user_id = owner_id and job_id = p_job_id)
    or not exists (select 1 from public.resumes where user_id = owner_id and id = p_resume_id) then
    raise exception 'Job or résumé version is unavailable' using errcode = '42501';
  end if;

  insert into public.applications (user_id, job_id, resume_id)
    values (owner_id, p_job_id, p_resume_id) returning * into result;
  insert into public.application_events (user_id, application_id, kind, to_status, revision, details)
    values (owner_id, result.id, 'created', result.status, result.revision,
      jsonb_build_object('job_id', p_job_id, 'resume_id', p_resume_id));
  return result;
end;
$$;

create function public.save_application_draft(
  p_id uuid, p_revision integer, p_resume_id uuid, p_draft_resume text, p_draft_cover_letter text
)
returns public.applications
language plpgsql security definer set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  previous public.applications;
  result public.applications;
begin
  select * into previous from public.applications where user_id = owner_id and id = p_id for update;
  if not found then raise exception 'Application is unavailable' using errcode = '42501'; end if;
  if previous.revision is distinct from p_revision then
    raise exception 'Application changed. Reload before editing.' using errcode = '40001';
  end if;
  if previous.status not in ('discovered', 'shortlisted', 'preparing', 'ready_for_review', 'approved') then
    raise exception 'Materials can only be edited before submission' using errcode = '23514';
  end if;
  if not exists (select 1 from public.resumes where user_id = owner_id and id = p_resume_id) then
    raise exception 'Résumé version is unavailable' using errcode = '42501';
  end if;
  if previous.resume_id = p_resume_id and previous.draft_resume = p_draft_resume
    and previous.draft_cover_letter = p_draft_cover_letter then
    return previous;
  end if;
  if previous.resume_id <> p_resume_id and
    ((p_draft_resume <> '' and p_draft_resume = previous.draft_resume)
      or (p_draft_cover_letter <> '' and p_draft_cover_letter = previous.draft_cover_letter)) then
    raise exception 'Clear or revise the drafts when changing the original résumé' using errcode = '23514';
  end if;

  update public.applications set
    resume_id = p_resume_id, draft_resume = p_draft_resume, draft_cover_letter = p_draft_cover_letter,
    draft_version = draft_version + 1, revision = revision + 1, status = 'preparing',
    approved_at = null, approved_resume_id = null, approved_draft_version = null
  where id = p_id and user_id = owner_id returning * into result;

  insert into public.application_events (user_id, application_id, kind, from_status, to_status, revision, details)
    values (owner_id, p_id, 'draft_saved', previous.status, result.status, result.revision,
      jsonb_build_object('resume_id', result.resume_id, 'draft_version', result.draft_version,
        'resume', result.draft_resume, 'cover_letter', result.draft_cover_letter));

  if previous.approved_at is not null then
    insert into public.application_events (user_id, application_id, kind, from_status, to_status, revision, details)
      values (owner_id, p_id, 'approval_invalidated', previous.status, result.status, result.revision,
        jsonb_build_object('resume_id', previous.approved_resume_id, 'draft_version', previous.approved_draft_version));
  end if;
  return result;
end;
$$;

create function public.transition_application(
  p_id uuid, p_revision integer, p_status public.application_status, p_confirm_submission boolean default false
)
returns public.applications
language plpgsql security definer set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  previous public.applications;
  result public.applications;
  allowed boolean;
begin
  select * into previous from public.applications where user_id = owner_id and id = p_id for update;
  if not found then raise exception 'Application is unavailable' using errcode = '42501'; end if;
  if previous.revision is distinct from p_revision then
    raise exception 'Application changed. Reload before editing.' using errcode = '40001';
  end if;

  allowed := case previous.status
    when 'discovered' then p_status in ('shortlisted', 'preparing', 'withdrawn')
    when 'shortlisted' then p_status in ('preparing', 'withdrawn')
    when 'preparing' then p_status in ('ready_for_review', 'withdrawn')
    when 'ready_for_review' then p_status in ('preparing', 'approved', 'withdrawn')
    when 'approved' then p_status in ('preparing', 'submitted', 'withdrawn')
    when 'submitted' then p_status in ('interview', 'rejected', 'offer', 'withdrawn')
    when 'interview' then p_status in ('rejected', 'offer', 'withdrawn')
    when 'offer' then p_status = 'withdrawn'
    else false
  end;
  if allowed is not true then raise exception 'Invalid application transition' using errcode = '23514'; end if;

  if p_status in ('ready_for_review', 'approved') and
    (previous.draft_resume !~ '[^[:space:]]' or previous.draft_cover_letter !~ '[^[:space:]]') then
    raise exception 'Both draft documents are required' using errcode = '23514';
  end if;
  if p_status = 'submitted' and (p_confirm_submission is not true or previous.approved_at is null) then
    raise exception 'Confirm that you already submitted the approved application' using errcode = '23514';
  end if;

  update public.applications set
    status = p_status, revision = revision + 1,
    approved_at = case when p_status = 'approved' then clock_timestamp()
      when p_status = 'preparing' then null else approved_at end,
    approved_resume_id = case when p_status = 'approved' then resume_id
      when p_status = 'preparing' then null else approved_resume_id end,
    approved_draft_version = case when p_status = 'approved' then draft_version
      when p_status = 'preparing' then null else approved_draft_version end,
    submitted_at = case when p_status = 'submitted' then clock_timestamp() else submitted_at end
  where id = p_id and user_id = owner_id returning * into result;

  insert into public.application_events (user_id, application_id, kind, from_status, to_status, revision, details)
    values (owner_id, p_id, 'status_changed', previous.status, result.status, result.revision,
      jsonb_build_object('job_id', result.job_id, 'resume_id', result.resume_id, 'draft_version', result.draft_version,
        'submission_confirmation', case when p_status = 'submitted' then 'user_confirmed' end));

  if previous.approved_at is not null and result.approved_at is null then
    insert into public.application_events (user_id, application_id, kind, from_status, to_status, revision, details)
      values (owner_id, p_id, 'approval_invalidated', previous.status, result.status, result.revision,
        jsonb_build_object('resume_id', previous.approved_resume_id, 'draft_version', previous.approved_draft_version));
  end if;
  return result;
end;
$$;

revoke all on function
  public.create_resume_version(text, text, text, uuid, text, text),
  public.reserve_agent_run(uuid, text, integer, integer),
  public.finish_agent_run(uuid, uuid, text),
  public.record_job_search(uuid, uuid, jsonb),
  public.create_application(uuid, uuid),
  public.save_application_draft(uuid, integer, uuid, text, text),
  public.transition_application(uuid, integer, public.application_status, boolean)
from public, anon, authenticated, service_role;

grant execute on function
  public.reserve_agent_run(uuid, text, integer, integer),
  public.finish_agent_run(uuid, uuid, text),
  public.record_job_search(uuid, uuid, jsonb)
to service_role;

grant execute on function
  public.create_resume_version(text, text, text, uuid, text, text),
  public.create_application(uuid, uuid),
  public.save_application_draft(uuid, integer, uuid, text, text),
  public.transition_application(uuid, integer, public.application_status, boolean)
to authenticated;
