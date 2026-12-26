-- Provider-neutral listing metadata and shared, service-enforced request controls.
-- Existing jobs and user-owned matches remain intact.
alter table public.jobs alter column url drop not null;
alter table public.jobs
  add column description_completeness text not null default 'unknown'
    check (description_completeness in ('full', 'excerpt', 'unknown')),
  add column source_attribution text not null default '';

update public.jobs set source_attribution = source where source_attribution = '';

create table public.job_provider_controls (
  provider text primary key check (provider in ('adzuna', 'greenhouse', 'lever', 'ashby')),
  enabled boolean not null default false,
  permission_status text not null check (permission_status in ('legacy_active', 'verified', 'review_required', 'blocked')),
  requests_per_minute integer not null check (requests_per_minute between 1 and 10000),
  requests_per_day integer not null check (requests_per_day between 1 and 1000000),
  cooldown_until timestamptz,
  updated_at timestamptz not null default clock_timestamp()
);

create table public.job_provider_request_budget (
  provider text primary key references public.job_provider_controls(provider) on delete cascade,
  minute_window timestamptz not null,
  minute_count integer not null default 0 check (minute_count >= 0),
  day_window date not null,
  day_count integer not null default 0 check (day_count >= 0),
  updated_at timestamptz not null default clock_timestamp()
);

alter table public.job_provider_controls enable row level security;
alter table public.job_provider_request_budget enable row level security;
revoke all on public.job_provider_controls, public.job_provider_request_budget from public, anon, authenticated;
grant select, insert, update on public.job_provider_controls, public.job_provider_request_budget to service_role;

insert into public.job_provider_controls (provider, enabled, permission_status, requests_per_minute, requests_per_day)
values
  ('adzuna', true, 'legacy_active', 12, 400),
  ('greenhouse', false, 'review_required', 1, 1),
  ('lever', false, 'review_required', 1, 1),
  ('ashby', false, 'review_required', 1, 1);

create function public.reserve_job_provider_request(p_user_id uuid, p_provider text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  control_row public.job_provider_controls;
  budget_row public.job_provider_request_budget;
  now_at timestamptz := clock_timestamp();
  minute_at timestamptz := date_trunc('minute', clock_timestamp());
  day_at date := (clock_timestamp() at time zone 'UTC')::date;
  v_minute_count integer;
  v_day_count integer;
  retry_seconds integer;
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  select * into control_row from public.job_provider_controls where provider = p_provider;
  if not found then return jsonb_build_object('allowed', false, 'reason', 'disabled', 'retry_after', 0); end if;
  if not control_row.enabled then return jsonb_build_object('allowed', false, 'reason', 'disabled', 'retry_after', 0); end if;
  if control_row.permission_status not in ('legacy_active', 'verified') then
    return jsonb_build_object('allowed', false, 'reason', 'permission_required', 'retry_after', 0);
  end if;
  if control_row.cooldown_until is not null and control_row.cooldown_until > now_at then
    return jsonb_build_object('allowed', false, 'reason', 'rate_limited',
      'retry_after', ceil(extract(epoch from control_row.cooldown_until - now_at))::integer);
  end if;

  insert into public.job_provider_request_budget (provider, minute_window, day_window)
  values (p_provider, minute_at, day_at) on conflict (provider) do nothing;
  select * into budget_row from public.job_provider_request_budget where provider = p_provider for update;
  v_minute_count := case when budget_row.minute_window = minute_at then budget_row.minute_count else 0 end;
  v_day_count := case when budget_row.day_window = day_at then budget_row.day_count else 0 end;

  if v_minute_count >= control_row.requests_per_minute then
    return jsonb_build_object('allowed', false, 'reason', 'budget_exhausted',
      'retry_after', greatest(1, ceil(extract(epoch from (minute_at + interval '1 minute') - now_at))::integer));
  end if;
  if v_day_count >= control_row.requests_per_day then
    retry_seconds := greatest(1, ceil(extract(epoch from ((day_at + 1)::timestamp at time zone 'UTC') - now_at))::integer);
    return jsonb_build_object('allowed', false, 'reason', 'budget_exhausted', 'retry_after', retry_seconds);
  end if;

  update public.job_provider_request_budget set
    minute_window = minute_at,
    minute_count = v_minute_count + 1,
    day_window = day_at,
    day_count = v_day_count + 1,
    updated_at = now_at
  where provider = p_provider;
  return jsonb_build_object('allowed', true, 'reason', null, 'retry_after', 0,
    'remaining_minute', control_row.requests_per_minute - v_minute_count - 1,
    'remaining_day', control_row.requests_per_day - v_day_count - 1);
end;
$$;

create function public.set_job_provider_cooldown(p_user_id uuid, p_provider text, p_seconds integer)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  if p_seconds is null or p_seconds < 1 or p_seconds > 3600 then
    raise exception 'Invalid provider cooldown' using errcode = '22023';
  end if;
  update public.job_provider_controls set
    cooldown_until = greatest(coalesce(cooldown_until, clock_timestamp()), clock_timestamp() + make_interval(secs => p_seconds)),
    updated_at = clock_timestamp()
  where provider = p_provider;
  if not found then raise exception 'Unknown provider' using errcode = '22023'; end if;
end;
$$;

revoke all on function public.reserve_job_provider_request(uuid, text) from public, anon, authenticated;
revoke all on function public.set_job_provider_cooldown(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.reserve_job_provider_request(uuid, text) to service_role;
grant execute on function public.set_job_provider_cooldown(uuid, text, integer) to service_role;

create or replace function public.record_job_search(p_user_id uuid, p_resume_id uuid, p_matches jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  listing jsonb;
  persistent_id uuid;
  saved_status public.job_match_status;
  stored jsonb := '[]';
  source_name text;
begin
  if p_resume_id is not null and not exists (
    select 1 from public.resumes where user_id = p_user_id and id = p_resume_id
  ) then raise exception 'Résumé version is unavailable' using errcode = '42501'; end if;
  if jsonb_typeof(p_matches) is distinct from 'array' or jsonb_array_length(p_matches) > 20 then
    raise exception 'Invalid search result batch';
  end if;

  for listing in select value from jsonb_array_elements(p_matches) order by value->>'externalId' loop
    source_name := coalesce(nullif(listing->>'source', ''), 'Adzuna');
    insert into public.jobs (
      source, external_id, title, company, location, description, url, workplace,
      posted_at, salary_min, salary_max, category, description_completeness, source_attribution
    ) values (
      source_name, listing->>'externalId', listing->>'title', listing->>'company', listing->>'location',
      listing->>'description', nullif(listing->>'url', ''), listing->>'workplace', (listing->>'postedDate')::timestamptz,
      (listing->>'salaryMin')::numeric, (listing->>'salaryMax')::numeric, listing->>'category',
      coalesce(nullif(listing->>'descriptionCompleteness', ''), 'unknown'),
      coalesce(nullif(listing->>'sourceAttribution', ''), source_name)
    ) on conflict (source, external_id) do update set
      title = excluded.title, company = excluded.company, location = excluded.location,
      description = excluded.description, url = excluded.url, workplace = excluded.workplace,
      posted_at = excluded.posted_at, salary_min = excluded.salary_min,
      salary_max = excluded.salary_max, category = excluded.category,
      description_completeness = excluded.description_completeness,
      source_attribution = excluded.source_attribution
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

revoke all on function public.record_job_search(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_job_search(uuid, uuid, jsonb) to service_role;
