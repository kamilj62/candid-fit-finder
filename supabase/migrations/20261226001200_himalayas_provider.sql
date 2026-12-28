-- Additive Himalayas fields/cache. User application rows and their foreign keys remain intact;
-- provider-derived scores and assessments are redacted when listing content expires/closes.
alter table public.job_provider_controls drop constraint job_provider_controls_provider_check;
alter table public.job_provider_controls
  add column failed_refresh_backoff_seconds integer not null default 60
    check (failed_refresh_backoff_seconds between 1 and 86400);
update public.job_provider_controls set failed_refresh_backoff_seconds = 3600 where provider = 'jobicy';
-- Adzuna remains inactive while the application uses only approved sources.
update public.job_provider_controls set enabled = false where provider = 'adzuna';
alter table public.job_provider_controls add constraint job_provider_controls_provider_check
  check (provider in ('adzuna', 'jobicy', 'himalayas', 'greenhouse', 'lever', 'ashby'));

alter table public.jobs
  add column application_url text,
  add column source_url text,
  add column salary_currency text,
  add column salary_period text,
  add column provider_expires_at timestamptz,
  add column provider_availability_checked_at timestamptz,
  add column provider_closed_at timestamptz,
  add column provider_redacted_at timestamptz;

update public.jobs set application_url = url, source_url = url
where application_url is null or source_url is null;

alter table public.agent_run_jobs add column provider_listing_redacted_at timestamptz;
do $$
declare v_constraint record;
begin
  for v_constraint in
    select conname from pg_catalog.pg_constraint
    where conrelid = 'public.agent_run_jobs'::regclass and contype = 'c'
      and lower(pg_catalog.pg_get_constraintdef(oid)) like '%draft_resume%'
      and lower(pg_catalog.pg_get_constraintdef(oid)) like '%verdict%'
      and lower(pg_catalog.pg_get_constraintdef(oid)) like '%proceed%'
      and lower(pg_catalog.pg_get_constraintdef(oid)) like '%recommendation%'
  loop
    execute format('alter table public.agent_run_jobs drop constraint %I', v_constraint.conname);
  end loop;
end;
$$;
alter table public.agent_run_jobs add constraint agent_run_jobs_draft_consistency_check check (
  draft_resume is null or (
    recommendation = 'apply' and length(btrim(draft_resume)) > 0 and length(btrim(draft_cover_letter)) > 0 and (
      (provider_listing_redacted_at is null and verdict = 'proceed' and assessment is not null)
      or (provider_listing_redacted_at is not null and verdict = 'review' and assessment is not null)
    )
  )
);

insert into public.job_provider_controls (
  provider, enabled, permission_status, requests_per_minute, requests_per_day,
  requests_per_month, minimum_refresh_interval_seconds, failed_refresh_backoff_seconds
) values ('himalayas', false, 'review_required', 6, 200, 3000, 14400, 60);

create index jobs_himalayas_expiry_idx on public.jobs (provider_expires_at, id)
  where source = 'Himalayas' and provider_redacted_at is null;

create table public.job_provider_query_cache (
  provider text not null references public.job_provider_controls(provider) on delete cascade,
  cache_key text not null check (cache_key ~ '^[a-f0-9]{64}$'),
  records jsonb not null default '[]'::jsonb check (jsonb_typeof(records) = 'array'),
  refreshed_at timestamptz,
  refresh_lease_until timestamptz,
  refresh_lease_id uuid,
  retry_after_at timestamptz,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (provider, cache_key)
);
alter table public.job_provider_query_cache enable row level security;
revoke all on public.job_provider_query_cache from public, anon, authenticated;
grant select, insert, update, delete on public.job_provider_query_cache to service_role;

-- Hash-only tombstones prevent a concurrent query for another title from
-- reintroducing a confirmed closed/expired provider ID into a later snapshot.
-- The opaque hashes are private and service-role-only, but their retention is
-- still a provider-terms clarification blocker (see docs/himalayas-provider.md).
create table public.himalayas_listing_tombstones (
  external_id_hash text primary key check (external_id_hash ~ '^[a-f0-9]{64}$'),
  redacted_at timestamptz not null default clock_timestamp()
);
alter table public.himalayas_listing_tombstones enable row level security;
revoke all on public.himalayas_listing_tombstones from public, anon, authenticated;
grant select, insert, update, delete on public.himalayas_listing_tombstones to service_role;


-- Remove provider-supplied listing content after expiry or a confirmed early
-- closure. The job UUID remains as a foreign-key anchor for saved matches and
-- applications, but provider IDs/URLs and all listing fields are cleared.
-- Application drafts, approvals, events, résumé references and status history
-- remain untouched. This minimal internal source/FK retention still requires
-- written provider clarification before activation.
create function public.redact_himalayas_listing_content(
  p_closed_external_ids text[] default '{}',
  p_as_of timestamptz default clock_timestamp()
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_job record;
  v_cache record;
  v_removed integer := 0;
  v_records jsonb;
begin
  if p_closed_external_ids is null or cardinality(p_closed_external_ids) > 100 or
     exists (select 1 from unnest(p_closed_external_ids) as item(value)
       where value is null or length(value) < 1 or length(value) > 200) or p_as_of is null then
    raise exception 'Invalid Himalayas retention request' using errcode = '22023';
  end if;

  -- Serialize tombstone/redaction against the final job-search persistence
  -- check-and-upsert. This closes the window where a request could observe no
  -- tombstone, pause, and restore listing content after redaction committed.
  perform pg_catalog.pg_advisory_xact_lock(4417094, 12);

  insert into public.himalayas_listing_tombstones as tombstone (external_id_hash, redacted_at)
  select distinct encode(pg_catalog.sha256(convert_to(item.value, 'UTF8')), 'hex'), p_as_of
  from unnest(p_closed_external_ids) as item(value)
  on conflict (external_id_hash) do update set redacted_at = least(
    tombstone.redacted_at, excluded.redacted_at);

  -- Match record_job_search's source/external_id ordering and update each
  -- job before its match rows, preventing reverse-order row-lock cycles.
  for v_job in
    select j.id, j.external_id from public.jobs as j
    where j.source = 'Himalayas' and j.provider_redacted_at is null
      and ((j.provider_expires_at is null or j.provider_expires_at <= p_as_of)
        or j.external_id = any(p_closed_external_ids))
    order by j.source, j.external_id for update
  loop
    insert into public.himalayas_listing_tombstones as tombstone (external_id_hash, redacted_at)
    values (encode(pg_catalog.sha256(convert_to(v_job.external_id, 'UTF8')), 'hex'), p_as_of)
    on conflict (external_id_hash) do update set redacted_at = least(
      tombstone.redacted_at, excluded.redacted_at);
    update public.jobs as j set
      external_id = 'redacted-' || j.id::text,
      title = 'Listing details removed', company = 'Listing details removed',
      location = 'Location unavailable', description = '', url = '',
      application_url = null, source_url = null, workplace = 'unknown',
      posted_at = null, salary_min = null, salary_max = null, category = null,
      description_completeness = 'unknown', source_attribution = 'Listing details removed',
      seniority = null, employment_type = null, geographic_eligibility = null,
      salary_currency = null, salary_period = null, provider_expires_at = null,
      provider_availability_checked_at = null, provider_closed_at = p_as_of,
      provider_redacted_at = p_as_of, updated_at = p_as_of
    where j.id = v_job.id;

    -- Preserve whether the user saved/dismissed the opportunity and its FKs,
    -- but clear provider-derived score/explanation material.
    update public.job_matches as jm set fit_score = 0, recommendation = 'maybe',
      reasons = '{}', gaps = '{}', required_skills = '{}', preferred_skills = '{}', uncertainties = '{}',
      updated_at = p_as_of
    where jm.job_id = v_job.id;
    update public.agent_run_jobs as arj set
      fit_score = 0,
      recommendation = case when arj.draft_resume is null then 'skip' else 'apply' end,
      reasons = '{}', gaps = '{}', uncertainties = '{}',
      assessment = case when arj.draft_resume is null then null else 'Listing details removed after provider retention review.' end,
      verdict = case when arj.draft_resume is null then null else 'review' end,
      provider_listing_redacted_at = p_as_of
    where arj.job_id = v_job.id;
    v_removed := v_removed + 1;
  end loop;

  for v_cache in
    select c.provider, c.cache_key, c.records from public.job_provider_query_cache as c
    where c.provider = 'himalayas' order by c.cache_key for update
  loop
    select coalesce(jsonb_agg(e.value order by e.ordinality), '[]'::jsonb) into v_records
    from jsonb_array_elements(v_cache.records) with ordinality as e(value, ordinality)
    where (e.value->>'providerJobId') <> all(p_closed_external_ids)
      and jsonb_typeof(e.value->'expiresAt') = 'string'
      and pg_catalog.pg_input_is_valid(e.value->>'expiresAt', 'timestamp with time zone')
      and (e.value->>'expiresAt')::timestamptz > p_as_of
      and not exists (
        select 1 from public.himalayas_listing_tombstones as t
        where t.external_id_hash = encode(pg_catalog.sha256(convert_to(e.value->>'providerJobId', 'UTF8')), 'hex')
      );
    if v_records is distinct from v_cache.records then
      update public.job_provider_query_cache set records = v_records, updated_at = p_as_of
      where provider = v_cache.provider and cache_key = v_cache.cache_key;
    end if;
  end loop;
  return v_removed;
end;
$$;
revoke all on function public.redact_himalayas_listing_content(text[], timestamptz) from public, anon, authenticated;
grant execute on function public.redact_himalayas_listing_content(text[], timestamptz) to service_role;

-- An agent run can outlive a listing-retention sweep. Sanitize any late
-- assessment write under the same transaction lock; preserve user-created
-- draft materials while preventing listing-derived evidence from returning.
create function public.guard_himalayas_agent_result_content()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_job record;
  v_now timestamptz := clock_timestamp();
begin
  if new.provider_listing_redacted_at is not null or new.job_id is null then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(4417094, 12);
  select j.source, j.external_id, j.provider_expires_at, j.provider_redacted_at
  into v_job from public.jobs as j where j.id = new.job_id;
  if not found or v_job.source <> 'Himalayas' then return new; end if;

  if v_job.provider_redacted_at is null and (
      v_job.provider_expires_at is null or v_job.provider_expires_at <= v_now or
      exists (select 1 from public.himalayas_listing_tombstones as t
        where t.external_id_hash = encode(pg_catalog.sha256(convert_to(v_job.external_id, 'UTF8')), 'hex'))
    ) then
    perform public.redact_himalayas_listing_content(array[v_job.external_id], v_now);
    select j.provider_redacted_at into v_job from public.jobs as j where j.id = new.job_id;
  end if;

  if v_job.provider_redacted_at is not null then
    new.fit_score := 0;
    new.recommendation := case when new.draft_resume is null then 'skip' else 'apply' end;
    new.reasons := '{}';
    new.gaps := '{}';
    new.uncertainties := '{}';
    new.assessment := case when new.draft_resume is null then null
      else 'Listing details removed after provider retention review.' end;
    new.verdict := case when new.draft_resume is null then null else 'review' end;
    new.provider_listing_redacted_at := v_job.provider_redacted_at;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_himalayas_agent_result_content() from public, anon, authenticated;
create trigger guard_himalayas_agent_result_content
  before insert or update on public.agent_run_jobs
  for each row execute function public.guard_himalayas_agent_result_content();

-- A scheduled sweep ensures expiry cleanup does not depend on someone repeating
-- the same search. Supabase's supported pg_cron extension runs this every five
-- minutes; failure to install/schedule is a deployment blocker, not a reason to
-- retain expired content indefinitely.
create extension if not exists pg_cron with schema pg_catalog;
-- Supabase's pg_cron setup grants schema usage to postgres so it can manage
-- its own schedule through cron.schedule/unschedule. Do not grant direct table
-- writes; pg_cron intentionally owns cron.job and its functions enforce owner
-- checks. API roles receive no schema usage.
grant usage on schema cron to postgres;
select cron.unschedule(jobid) from cron.job where jobname = 'candid-fit-finder-himalayas-retention';
select cron.schedule('candid-fit-finder-himalayas-retention', '*/5 * * * *',
  $cron$select public.redact_himalayas_listing_content('{}'::text[], clock_timestamp());$cron$);

-- Preserve Jobicy's existing shared snapshot in the new provider-neutral cache.
insert into public.job_provider_query_cache (provider, cache_key, records, refreshed_at, updated_at)
select 'jobicy', repeat('0', 64), records, refreshed_at, updated_at
from public.job_provider_feed_cache where provider = 'jobicy'
on conflict (provider, cache_key) do nothing;

create function public.claim_job_provider_snapshot(p_user_id uuid, p_provider text, p_cache_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_control public.job_provider_controls;
  v_cache public.job_provider_query_cache;
  v_lease_id uuid := gen_random_uuid();
  v_filtered_records jsonb;
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  if p_provider is null or p_cache_key is null or p_cache_key !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid provider cache key' using errcode = '22023';
  end if;
  select * into v_control from public.job_provider_controls where provider = p_provider;
  if not found or not v_control.enabled then
    return jsonb_build_object('allowed', false, 'reason', 'disabled', 'retry_after', 0);
  end if;
  if v_control.permission_status <> 'verified' then
    return jsonb_build_object('allowed', false, 'reason', 'permission_required', 'retry_after', 0);
  end if;
  if v_control.cooldown_until is not null and v_control.cooldown_until > v_now then
    return jsonb_build_object('allowed', false, 'reason', 'rate_limited',
      'retry_after', ceil(extract(epoch from v_control.cooldown_until - v_now))::integer);
  end if;
  if p_provider = 'himalayas' then
    perform public.redact_himalayas_listing_content('{}'::text[], v_now);
  end if;
  insert into public.job_provider_query_cache(provider, cache_key)
  values (p_provider, p_cache_key) on conflict (provider, cache_key) do nothing;
  select * into v_cache from public.job_provider_query_cache
  where provider = p_provider and cache_key = p_cache_key for update;
  if v_cache.refreshed_at is not null and
     v_cache.refreshed_at + make_interval(secs => v_control.minimum_refresh_interval_seconds) > v_now then
    return jsonb_build_object('allowed', true, 'action', 'fresh', 'records', v_cache.records,
      'refreshed_at', v_cache.refreshed_at);
  end if;
  if v_cache.refresh_lease_until is not null and v_cache.refresh_lease_until > v_now then
    return jsonb_build_object('allowed', true, 'action', 'refreshing', 'records', v_cache.records,
      'refreshed_at', v_cache.refreshed_at);
  end if;
  if v_cache.retry_after_at is not null and v_cache.retry_after_at > v_now then
    if jsonb_array_length(v_cache.records) > 0 then
      return jsonb_build_object('allowed', true, 'action', 'stale', 'records', v_cache.records,
        'refreshed_at', v_cache.refreshed_at,
        'retry_after', ceil(extract(epoch from v_cache.retry_after_at - v_now))::integer);
    end if;
    return jsonb_build_object('allowed', false, 'reason', 'rate_limited',
      'retry_after', ceil(extract(epoch from v_cache.retry_after_at - v_now))::integer);
  end if;
  update public.job_provider_query_cache set refresh_lease_until = v_now + interval '2 minutes',
    refresh_lease_id = v_lease_id, retry_after_at = null, updated_at = v_now
  where provider = p_provider and cache_key = p_cache_key;
  return jsonb_build_object('allowed', true, 'action', 'refresh', 'records', v_cache.records,
    'refreshed_at', v_cache.refreshed_at, 'lease_id', v_lease_id);
end;
$$;

create function public.complete_job_provider_snapshot(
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
     octet_length(p_records::text) > 8388608 or p_closed_external_ids is null or
     cardinality(p_closed_external_ids) > 100 then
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
      and not exists (
        select 1 from public.himalayas_listing_tombstones as t
        where t.external_id_hash = encode(pg_catalog.sha256(convert_to(e.value->>'providerJobId', 'UTF8')), 'hex')
      );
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

create function public.release_job_provider_snapshot(
  p_user_id uuid, p_provider text, p_cache_key text, p_lease_id uuid,
  p_closed_external_ids text[] default '{}'
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  if p_provider is null or not exists (select 1 from public.job_provider_controls where provider = p_provider) or
     p_cache_key is null or p_cache_key !~ '^[a-f0-9]{64}$' or p_lease_id is null or
     p_closed_external_ids is null or cardinality(p_closed_external_ids) > 100 then
    raise exception 'Invalid provider snapshot lease' using errcode = '22023';
  end if;
  if p_provider = 'himalayas' then
    -- Closure truth is independent of the lease. Record it even when the
    -- caller lost its refresh lease; tombstones fence later snapshots.
    perform public.redact_himalayas_listing_content(p_closed_external_ids, clock_timestamp());
  end if;
  update public.job_provider_query_cache set refresh_lease_until = null, refresh_lease_id = null,
    retry_after_at = clock_timestamp() + make_interval(secs => (select failed_refresh_backoff_seconds
      from public.job_provider_controls where provider = p_provider)), updated_at = clock_timestamp()
  where provider = p_provider and cache_key = p_cache_key and refresh_lease_id = p_lease_id;
end;
$$;

revoke all on function public.claim_job_provider_snapshot(uuid, text, text) from public, anon, authenticated;
revoke all on function public.complete_job_provider_snapshot(uuid, text, text, uuid, jsonb, text[]) from public, anon, authenticated;
revoke all on function public.release_job_provider_snapshot(uuid, text, text, uuid, text[]) from public, anon, authenticated;
grant execute on function public.claim_job_provider_snapshot(uuid, text, text) to service_role;
grant execute on function public.complete_job_provider_snapshot(uuid, text, text, uuid, jsonb, text[]) to service_role;
grant execute on function public.release_job_provider_snapshot(uuid, text, text, uuid, text[]) to service_role;

-- Keep the listing URL and mandatory applicationLink distinct through saved
-- matches and application records. Existing records use url for both.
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
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  if p_resume_id is not null and not exists (
    select 1 from public.resumes where user_id = p_user_id and id = p_resume_id
  ) then raise exception 'Résumé version is unavailable' using errcode = '42501'; end if;
  if jsonb_typeof(p_matches) is distinct from 'array' or jsonb_array_length(p_matches) > 20 then
    raise exception 'Invalid search result batch';
  end if;
  if exists (select 1 from jsonb_array_elements(p_matches) as item(value)
      where item.value->>'source' = 'Himalayas') then
    -- Use the same transaction lock as the tombstone writer so the following
    -- tombstone check and upsert are ordered atomically against redaction.
    perform pg_catalog.pg_advisory_xact_lock(4417094, 12);
  end if;
  for v_listing in select value from jsonb_array_elements(p_matches) order by value->>'source', value->>'externalId' loop
    v_source_name := coalesce(nullif(v_listing->>'source', ''), 'Adzuna');
    if v_source_name = 'Himalayas' and exists (
      select 1 from public.himalayas_listing_tombstones as t
      where t.external_id_hash = encode(pg_catalog.sha256(convert_to(v_listing->>'externalId', 'UTF8')), 'hex')
    ) then
      -- The caller's snapshot raced with expiry/closure reconciliation. Do not
      -- persist or return the provider listing after a tombstone was committed.
      continue;
    end if;
    v_apply_url := coalesce(nullif(v_listing->>'applicationUrl', ''), nullif(v_listing->>'url', ''));
    v_source_url := coalesce(nullif(v_listing->>'sourceUrl', ''), nullif(v_listing->>'url', ''));
    insert into public.jobs (
      source, external_id, title, company, location, description, url, workplace,
      posted_at, salary_min, salary_max, category, description_completeness,
      source_attribution, seniority, employment_type, geographic_eligibility,
      application_url, source_url, salary_currency, salary_period, provider_expires_at,
      provider_availability_checked_at, provider_closed_at, provider_redacted_at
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
      nullif(v_listing->>'availabilityCheckedAt', '')::timestamptz, null, null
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
      provider_closed_at = null, provider_redacted_at = null, updated_at = clock_timestamp()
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
