-- USAJOBS uses the provider-neutral cache and atomic request-budget controls.
-- It stays disabled and review-gated until access terms and account limits are
-- confirmed. The existing provider records and application references remain.
alter table public.job_provider_controls
  drop constraint job_provider_controls_provider_check;
alter table public.job_provider_controls
  add constraint job_provider_controls_provider_check
    check (provider in ('adzuna', 'jobicy', 'himalayas', 'greenhouse', 'lever', 'ashby', 'usajobs'));

insert into public.job_provider_controls (
  provider, enabled, permission_status, requests_per_minute, requests_per_day,
  requests_per_month, minimum_refresh_interval_seconds, failed_refresh_backoff_seconds
) values ('usajobs', false, 'review_required', 6, 200, 3000, 900, 60);

-- Preserve federal eligibility and workplace facts alongside provider-neutral
-- job columns. These are public listing facts, never candidate declarations.
alter table public.jobs
  add column provider_metadata jsonb not null default '{}'::jsonb
    check (jsonb_typeof(provider_metadata) = 'object' and octet_length(provider_metadata::text) <= 8000);

comment on column public.jobs.provider_metadata is
  'Bounded public provider-specific fields; USAJOBS hiring paths, applicant scope, pay plan/grade, clearance and telework facts are retained here.';

create or replace function public.record_job_search(p_user_id uuid, p_resume_id uuid, p_matches jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_listing jsonb;
  v_persistent_id uuid;
  v_saved_status public.job_match_status;
  v_stored jsonb := '[]'::jsonb;
  v_source_name text;
  v_apply_url text;
  v_source_url text;
  v_provider_metadata jsonb;
  v_expiration timestamptz;
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  if p_resume_id is not null and not exists (
    select 1 from public.resumes where user_id = p_user_id and id = p_resume_id
  ) then raise exception 'Résumé version is unavailable' using errcode = '42501'; end if;
  if jsonb_typeof(p_matches) is distinct from 'array' or jsonb_array_length(p_matches) > 20 then
    raise exception 'Invalid search result batch' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_matches) as item(value)
      where item.value->>'source' = 'Himalayas') then
    -- Keep the existing closure tombstone lock and ordering unchanged.
    perform pg_catalog.pg_advisory_xact_lock(4417094, 12);
  end if;
  for v_listing in select value from jsonb_array_elements(p_matches) order by value->>'source', value->>'externalId' loop
    v_source_name := coalesce(nullif(v_listing->>'source', ''), 'Adzuna');
    -- Final write-time fence: an announcement can close after provider fetch
    -- or while waiting for this RPC. Invalid nonempty deadlines fail closed.
    if v_source_name = 'USAJOBS' and nullif(v_listing->>'expiresAt', '') is not null then
      begin
        v_expiration := (v_listing->>'expiresAt')::timestamptz;
      exception when others then
        raise exception 'Invalid USAJOBS application deadline' using errcode = '22023';
      end;
      if v_expiration <= clock_timestamp() then continue; end if;
    end if;
    if v_source_name = 'Himalayas' and exists (
      select 1 from public.himalayas_listing_tombstones as t
      where t.external_id_hash = encode(pg_catalog.sha256(convert_to(v_listing->>'externalId', 'UTF8')), 'hex')
    ) then
      continue;
    end if;
    if v_listing ? 'providerMetadata' and (
      jsonb_typeof(v_listing->'providerMetadata') is distinct from 'object' or
      octet_length((v_listing->'providerMetadata')::text) > 8000
    ) then
      raise exception 'Invalid bounded provider metadata' using errcode = '22023';
    end if;
    v_provider_metadata := coalesce(v_listing->'providerMetadata', '{}'::jsonb);
    v_apply_url := coalesce(nullif(v_listing->>'applicationUrl', ''), nullif(v_listing->>'url', ''));
    v_source_url := coalesce(nullif(v_listing->>'sourceUrl', ''), nullif(v_listing->>'url', ''));
    insert into public.jobs (
      source, external_id, title, company, location, description, url, workplace,
      posted_at, salary_min, salary_max, category, description_completeness,
      source_attribution, seniority, employment_type, geographic_eligibility,
      application_url, source_url, salary_currency, salary_period, provider_expires_at,
      provider_availability_checked_at, provider_closed_at, provider_redacted_at, provider_metadata
    ) values (
      v_source_name, v_listing->>'externalId', v_listing->>'title', v_listing->>'company',
      v_listing->>'location', v_listing->>'description', v_apply_url,
      coalesce(nullif(v_listing->>'workplace', ''), 'unknown'),
      nullif(v_listing->>'postedDate', '')::timestamptz,
      nullif(v_listing->>'salaryMin', '')::numeric, nullif(v_listing->>'salaryMax', '')::numeric,
      v_listing->>'category', coalesce(nullif(v_listing->>'descriptionCompleteness', ''), 'unknown'),
      coalesce(nullif(v_listing->>'sourceAttribution', ''), v_source_name),
      nullif(v_listing->>'seniority', ''), nullif(v_listing->>'employmentType', ''),
      nullif(v_listing->>'geographicEligibility', ''), v_apply_url, v_source_url,
      nullif(v_listing->>'salaryCurrency', ''), nullif(v_listing->>'salaryPeriod', ''),
      nullif(v_listing->>'expiresAt', '')::timestamptz,
      nullif(v_listing->>'availabilityCheckedAt', '')::timestamptz, null, null, v_provider_metadata
    ) on conflict (source, external_id) do update set
      title = excluded.title, company = excluded.company, location = excluded.location,
      description = excluded.description, url = excluded.url, workplace = excluded.workplace,
      posted_at = excluded.posted_at, salary_min = excluded.salary_min, salary_max = excluded.salary_max,
      category = excluded.category, description_completeness = excluded.description_completeness,
      source_attribution = excluded.source_attribution, seniority = excluded.seniority,
      employment_type = excluded.employment_type, geographic_eligibility = excluded.geographic_eligibility,
      application_url = excluded.application_url, source_url = excluded.source_url,
      salary_currency = excluded.salary_currency, salary_period = excluded.salary_period,
      provider_expires_at = excluded.provider_expires_at,
      provider_availability_checked_at = excluded.provider_availability_checked_at,
      provider_closed_at = null, provider_redacted_at = null,
      provider_metadata = case when v_listing ? 'providerMetadata' then excluded.provider_metadata else public.jobs.provider_metadata end,
      updated_at = clock_timestamp()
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

-- Fence expiry at cache completion as well as at the edge adapter. This is
-- deliberately provider-specific; Himalayas tombstone/redaction semantics stay
-- the same as migration 012.
create or replace function public.complete_job_provider_snapshot(
  p_user_id uuid, p_provider text, p_cache_key text, p_lease_id uuid, p_records jsonb,
  p_closed_external_ids text[] default '{}'
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_records jsonb;
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  if p_provider is null or not exists (select 1 from public.job_provider_controls where provider = p_provider) or
     p_cache_key is null or p_cache_key !~ '^[a-f0-9]{64}$' or p_lease_id is null or
     jsonb_typeof(p_records) is distinct from 'array' or jsonb_array_length(p_records) > 100 or
     octet_length(p_records::text) > 8388608 or p_closed_external_ids is null or cardinality(p_closed_external_ids) > 100 then
    raise exception 'Invalid provider snapshot' using errcode = '22023';
  end if;
  if p_provider = 'himalayas' then
    perform public.redact_himalayas_listing_content(p_closed_external_ids, v_now);
    select coalesce(jsonb_agg(e.value order by e.ordinality), '[]'::jsonb) into v_records
    from jsonb_array_elements(p_records) with ordinality as e(value, ordinality)
    where (e.value->>'providerJobId') <> all(p_closed_external_ids)
      and jsonb_typeof(e.value->'expiresAt') = 'string'
      and pg_catalog.pg_input_is_valid(e.value->>'expiresAt', 'timestamp with time zone')
      and (e.value->>'expiresAt')::timestamptz > v_now
      and not exists (select 1 from public.himalayas_listing_tombstones as t
        where t.external_id_hash = encode(pg_catalog.sha256(convert_to(e.value->>'providerJobId', 'UTF8')), 'hex'));
  elsif p_provider = 'usajobs' then
    select coalesce(jsonb_agg(e.value order by e.ordinality), '[]'::jsonb) into v_records
    from jsonb_array_elements(p_records) with ordinality as e(value, ordinality)
    where nullif(e.value->>'expiresAt', '') is null
      or case when pg_catalog.pg_input_is_valid(e.value->>'expiresAt', 'timestamp with time zone')
        then (e.value->>'expiresAt')::timestamptz > clock_timestamp()
        else false end;
  else
    v_records := p_records;
  end if;
  update public.job_provider_query_cache set records = v_records, refreshed_at = v_now,
    refresh_lease_until = null, refresh_lease_id = null, retry_after_at = null, updated_at = v_now
  where provider = p_provider and cache_key = p_cache_key and refresh_lease_id = p_lease_id
    and refresh_lease_until > v_now;
  if not found then raise exception 'Provider snapshot lease expired' using errcode = '55000'; end if;
  return v_records;
end;
$$;
revoke all on function public.complete_job_provider_snapshot(uuid, text, text, uuid, jsonb, text[]) from public, anon, authenticated;
grant execute on function public.complete_job_provider_snapshot(uuid, text, text, uuid, jsonb, text[]) to service_role;

-- Closed announcements cannot start a new application or new preparation. The
-- guard does not delete/update existing records: historical drafts and approvals
-- remain intact, and existing approvals can still be tracked as submitted.
create or replace function public.protect_closed_usajobs_preparation()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_source text;
  v_closed boolean;
  v_new_preparation boolean;
begin
  select j.source, j.provider_closed_at is not null or
    (j.provider_expires_at is not null and j.provider_expires_at <= clock_timestamp())
    into v_source, v_closed
  from public.jobs as j where j.id = new.job_id;
  if v_source is distinct from 'USAJOBS' or v_closed is not true then return new; end if;

  if tg_op = 'INSERT' then
    v_new_preparation := true;
  else
    v_new_preparation := new.status in ('preparing', 'ready_for_review', 'approved') and (
      old.status is distinct from new.status or old.resume_id is distinct from new.resume_id or
      old.draft_resume is distinct from new.draft_resume or old.draft_cover_letter is distinct from new.draft_cover_letter
    );
  end if;
  if v_new_preparation then
    raise exception 'Closed USAJOBS announcements cannot start or update application preparation' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.protect_closed_usajobs_preparation() from public, anon, authenticated;
create trigger applications_open_usajobs_only
  before insert or update of job_id, resume_id, status, draft_resume, draft_cover_letter on public.applications
  for each row execute function public.protect_closed_usajobs_preparation();
