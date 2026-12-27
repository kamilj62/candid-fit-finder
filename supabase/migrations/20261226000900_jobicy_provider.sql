-- Jobicy's public feed may be stored and redistributed with attribution.
-- Keep it disabled and review-gated until an operator explicitly enables it.
-- A service-only shared snapshot enforces one global refresh per hour.
alter table public.job_provider_controls
  drop constraint job_provider_controls_provider_check;

alter table public.job_provider_controls
  add constraint job_provider_controls_provider_check
    check (provider in ('adzuna', 'jobicy', 'greenhouse', 'lever', 'ashby'));

alter table public.job_provider_controls
  add column minimum_refresh_interval_seconds integer not null default 0
    check (minimum_refresh_interval_seconds between 0 and 86400);

alter table public.jobs
  add column seniority text,
  add column employment_type text,
  add column geographic_eligibility text;

insert into public.job_provider_controls (
  provider, enabled, permission_status, requests_per_minute, requests_per_day,
  requests_per_month, minimum_refresh_interval_seconds
)
values ('jobicy', false, 'review_required', 1, 24, 744, 3600);

create table public.job_provider_feed_cache (
  provider text primary key references public.job_provider_controls(provider) on delete cascade,
  records jsonb not null default '[]'::jsonb check (jsonb_typeof(records) = 'array'),
  refreshed_at timestamptz,
  refresh_lease_until timestamptz,
  refresh_lease_id uuid,
  next_refresh_at timestamptz,
  updated_at timestamptz not null default clock_timestamp()
);

insert into public.job_provider_feed_cache(provider) values ('jobicy');
alter table public.job_provider_feed_cache enable row level security;
revoke all on public.job_provider_feed_cache from public, anon, authenticated;
grant select, insert, update on public.job_provider_feed_cache to service_role;

create function public.claim_jobicy_snapshot(p_user_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_control public.job_provider_controls;
  v_cache public.job_provider_feed_cache;
  v_lease_id uuid := gen_random_uuid();
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;

  select * into v_control
  from public.job_provider_controls
  where provider = 'jobicy';
  if not found or not v_control.enabled then
    return jsonb_build_object('allowed', false, 'reason', 'disabled', 'retry_after', 0);
  end if;
  if v_control.permission_status <> 'verified' then
    return jsonb_build_object('allowed', false, 'reason', 'permission_required', 'retry_after', 0);
  end if;

  insert into public.job_provider_feed_cache(provider) values ('jobicy') on conflict (provider) do nothing;
  select * into v_cache from public.job_provider_feed_cache where provider = 'jobicy' for update;

  if v_cache.refreshed_at is not null and
     v_cache.refreshed_at > v_now - make_interval(secs => v_control.minimum_refresh_interval_seconds) then
    return jsonb_build_object('allowed', true, 'action', 'fresh', 'records', v_cache.records,
      'refreshed_at', v_cache.refreshed_at);
  end if;
  -- An active lease must take precedence over next_refresh_at. The latter is
  -- set when a lease is claimed and intentionally survives failures; while the
  -- lease is live, concurrent callers should reuse/wait on that refresh rather
  -- than be mistaken for a later hourly request.
  if v_cache.refresh_lease_until is not null and v_cache.refresh_lease_until > v_now then
    return jsonb_build_object('allowed', true, 'action', 'refreshing', 'records', v_cache.records,
      'refreshed_at', v_cache.refreshed_at);
  end if;
  if v_cache.next_refresh_at is not null and v_cache.next_refresh_at > v_now then
    if jsonb_array_length(v_cache.records) > 0 then
      return jsonb_build_object('allowed', true, 'action', 'stale', 'records', v_cache.records,
        'refreshed_at', v_cache.refreshed_at,
        'retry_after', ceil(extract(epoch from v_cache.next_refresh_at - v_now))::integer);
    end if;
    return jsonb_build_object('allowed', false, 'reason', 'rate_limited',
      'retry_after', ceil(extract(epoch from v_cache.next_refresh_at - v_now))::integer);
  end if;
  if v_control.cooldown_until is not null and v_control.cooldown_until > v_now then
    if jsonb_array_length(v_cache.records) > 0 then
      return jsonb_build_object('allowed', true, 'action', 'fresh', 'records', v_cache.records,
        'refreshed_at', v_cache.refreshed_at);
    end if;
    return jsonb_build_object('allowed', false, 'reason', 'rate_limited',
      'retry_after', ceil(extract(epoch from v_control.cooldown_until - v_now))::integer);
  end if;
  update public.job_provider_feed_cache
  set refresh_lease_until = v_now + interval '2 minutes',
      refresh_lease_id = v_lease_id,
      next_refresh_at = v_now + make_interval(secs => v_control.minimum_refresh_interval_seconds),
      updated_at = v_now
  where provider = 'jobicy';
  return jsonb_build_object('allowed', true, 'action', 'refresh', 'records', v_cache.records,
    'refreshed_at', v_cache.refreshed_at, 'lease_id', v_lease_id);
end;
$$;

create function public.complete_jobicy_snapshot(p_user_id uuid, p_lease_id uuid, p_records jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  if p_lease_id is null then raise exception 'Jobicy refresh lease required' using errcode = '22023'; end if;
  if jsonb_typeof(p_records) is distinct from 'array' then
    raise exception 'Invalid Jobicy snapshot' using errcode = '22023';
  end if;
  if jsonb_array_length(p_records) > 100 or octet_length(p_records::text) > 8388608 then
    raise exception 'Invalid Jobicy snapshot' using errcode = '22023';
  end if;
  update public.job_provider_feed_cache
  set records = p_records, refreshed_at = v_now, refresh_lease_until = null,
      refresh_lease_id = null, updated_at = v_now
  where provider = 'jobicy' and refresh_lease_id = p_lease_id and refresh_lease_until > v_now;
  if not found then raise exception 'Jobicy snapshot lease expired' using errcode = '55000'; end if;
end;
$$;

create function public.release_jobicy_snapshot(p_user_id uuid, p_lease_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  if p_lease_id is null then raise exception 'Jobicy refresh lease required' using errcode = '22023'; end if;
  update public.job_provider_feed_cache
  set refresh_lease_until = null, refresh_lease_id = null, updated_at = clock_timestamp()
  where provider = 'jobicy' and refresh_lease_id = p_lease_id;
end;
$$;

revoke all on function public.claim_jobicy_snapshot(uuid) from public, anon, authenticated;
revoke all on function public.complete_jobicy_snapshot(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.release_jobicy_snapshot(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_jobicy_snapshot(uuid) to service_role;
grant execute on function public.complete_jobicy_snapshot(uuid, uuid, jsonb) to service_role;
grant execute on function public.release_jobicy_snapshot(uuid, uuid) to service_role;

-- Preserve the existing user-owned match and application behavior while
-- retaining provider-specific metadata and source-qualified persistence keys.
create or replace function public.record_job_search(p_user_id uuid, p_resume_id uuid, p_matches jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_listing jsonb;
  v_persistent_id uuid;
  v_saved_status public.job_match_status;
  v_stored jsonb := '[]'::jsonb;
  v_source_name text;
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  if p_resume_id is not null and not exists (
    select 1 from public.resumes where user_id = p_user_id and id = p_resume_id
  ) then raise exception 'Résumé version is unavailable' using errcode = '42501'; end if;
  if jsonb_typeof(p_matches) is distinct from 'array' or jsonb_array_length(p_matches) > 20 then
    raise exception 'Invalid search result batch';
  end if;

  for v_listing in select value from jsonb_array_elements(p_matches) order by value->>'source', value->>'externalId' loop
    v_source_name := coalesce(nullif(v_listing->>'source', ''), 'Adzuna');
    insert into public.jobs (
      source, external_id, title, company, location, description, url, workplace,
      posted_at, salary_min, salary_max, category, description_completeness,
      source_attribution, seniority, employment_type, geographic_eligibility
    ) values (
      v_source_name, v_listing->>'externalId', v_listing->>'title', v_listing->>'company',
      v_listing->>'location', v_listing->>'description', nullif(v_listing->>'url', ''),
      coalesce(nullif(v_listing->>'workplace', ''), 'unknown'),
      nullif(v_listing->>'postedDate', '')::timestamptz,
      nullif(v_listing->>'salaryMin', '')::numeric, nullif(v_listing->>'salaryMax', '')::numeric,
      v_listing->>'category', coalesce(nullif(v_listing->>'descriptionCompleteness', ''), 'unknown'),
      coalesce(nullif(v_listing->>'sourceAttribution', ''), v_source_name),
      nullif(v_listing->>'seniority', ''), nullif(v_listing->>'employmentType', ''),
      nullif(v_listing->>'geographicEligibility', '')
    ) on conflict (source, external_id) do update set
      title = excluded.title, company = excluded.company, location = excluded.location,
      description = excluded.description, url = excluded.url, workplace = excluded.workplace,
      posted_at = excluded.posted_at, salary_min = excluded.salary_min,
      salary_max = excluded.salary_max, category = excluded.category,
      description_completeness = excluded.description_completeness,
      source_attribution = excluded.source_attribution, seniority = excluded.seniority,
      employment_type = excluded.employment_type, geographic_eligibility = excluded.geographic_eligibility
    returning id into v_persistent_id;

    insert into public.job_matches (
      user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps,
      required_skills, preferred_skills, uncertainties
    ) values (
      p_user_id, v_persistent_id, p_resume_id, (v_listing->>'fitScore')::integer,
      v_listing->>'recommendation', array(select jsonb_array_elements_text(v_listing->'reasons')),
      array(select jsonb_array_elements_text(v_listing->'gaps')),
      array(select jsonb_array_elements_text(v_listing->'requiredSkills')),
      array(select jsonb_array_elements_text(v_listing->'preferredSkills')),
      array(select jsonb_array_elements_text(v_listing->'uncertainties'))
    ) on conflict (user_id, job_id) do update set
      resume_id = excluded.resume_id, fit_score = excluded.fit_score,
      recommendation = excluded.recommendation, reasons = excluded.reasons, gaps = excluded.gaps,
      required_skills = excluded.required_skills, preferred_skills = excluded.preferred_skills,
      uncertainties = excluded.uncertainties
    returning status into v_saved_status;

    v_stored := v_stored || jsonb_build_array(jsonb_build_object(
      'source', v_source_name, 'externalId', v_listing->>'externalId',
      'id', v_persistent_id, 'status', v_saved_status
    ));
  end loop;
  return v_stored;
end;
$$;

revoke all on function public.record_job_search(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_job_search(uuid, uuid, jsonb) to service_role;
