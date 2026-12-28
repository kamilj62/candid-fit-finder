-- Preserve original matching scores and eligibility adjustment details for saved
-- matches and historical agent results. Existing rows remain readable: their
-- former score is retained as the original score with a zero penalty.
alter table public.job_matches
  add column original_fit_score integer,
  add column eligibility_penalty integer not null default 0,
  add column eligibility_penalties jsonb not null default '[]'::jsonb,
  add column eligibility_assessment jsonb not null default '{}'::jsonb;
update public.job_matches set original_fit_score = fit_score where original_fit_score is null;
alter table public.job_matches alter column original_fit_score set not null;
alter table public.job_matches
  add constraint job_matches_original_fit_score_check check (original_fit_score between 0 and 100),
  add constraint job_matches_eligibility_penalty_check check (eligibility_penalty between 0 and 45),
  add constraint job_matches_adjusted_score_check check (fit_score = greatest(0, original_fit_score - eligibility_penalty)),
  add constraint job_matches_eligibility_penalties_check check (jsonb_typeof(eligibility_penalties) = 'array' and jsonb_array_length(eligibility_penalties) <= 8 and octet_length(eligibility_penalties::text) <= 8192),
  add constraint job_matches_eligibility_assessment_check check (jsonb_typeof(eligibility_assessment) = 'object' and octet_length(eligibility_assessment::text) <= 16384);

alter table public.agent_run_jobs
  add column original_fit_score integer,
  add column eligibility_penalty integer not null default 0,
  add column eligibility_penalties jsonb not null default '[]'::jsonb,
  add column eligibility_assessment jsonb not null default '{}'::jsonb;
update public.agent_run_jobs set original_fit_score = fit_score where original_fit_score is null;
alter table public.agent_run_jobs alter column original_fit_score set not null;
alter table public.agent_run_jobs
  add constraint agent_run_jobs_original_fit_score_check check (original_fit_score between 0 and 100),
  add constraint agent_run_jobs_eligibility_penalty_check check (eligibility_penalty between 0 and 45),
  add constraint agent_run_jobs_adjusted_score_check check (fit_score = greatest(0, original_fit_score - eligibility_penalty)),
  add constraint agent_run_jobs_eligibility_penalties_check check (jsonb_typeof(eligibility_penalties) = 'array' and jsonb_array_length(eligibility_penalties) <= 8 and octet_length(eligibility_penalties::text) <= 8192),
  add constraint agent_run_jobs_eligibility_assessment_check check (jsonb_typeof(eligibility_assessment) = 'object' and octet_length(eligibility_assessment::text) <= 16384);

-- A redacted result may retain a user-created draft for historical review, but
-- it must no longer advertise Apply. Migration 012's original constraint
-- required Apply whenever a draft existed, so replace it while preserving the
-- requirement that active, non-redacted drafts have a proceed assessment.
alter table public.agent_run_jobs
  drop constraint if exists agent_run_jobs_draft_consistency_check;

-- The per-result marker is only a cached copy of trusted job state. Refuse to
-- bless an orphaned or forged marker during migration rather than treating a
-- client-controlled value as proof that a listing was redacted.
do $$
begin
  if exists (
    select 1
    from public.agent_run_jobs as arj
    join public.jobs as j on j.id = arj.job_id
    where arj.provider_listing_redacted_at is not null
      and (j.source <> 'Himalayas' or j.provider_redacted_at is null)
  ) then
    raise exception 'Agent result redaction marker has no matching redacted Himalayas job';
  end if;
end;
$$;

-- Normalize historical redacted records before enforcing the revised
-- constraint. Keep user-owned draft text and references intact.
update public.job_matches as jm set
  fit_score = 0,
  original_fit_score = 0,
  eligibility_penalty = 0,
  eligibility_penalties = '[]'::jsonb,
  eligibility_assessment = '{}'::jsonb,
  recommendation = 'maybe',
  reasons = '{}',
  gaps = '{}',
  required_skills = '{}',
  preferred_skills = '{}',
  uncertainties = '{}'
from public.jobs as j
where j.id = jm.job_id and j.source = 'Himalayas' and j.provider_redacted_at is not null;

update public.agent_run_jobs as arj set
  fit_score = 0,
  original_fit_score = 0,
  eligibility_penalty = 0,
  eligibility_penalties = '[]'::jsonb,
  eligibility_assessment = '{}'::jsonb,
  recommendation = 'maybe',
  reasons = '{}',
  gaps = '{}',
  uncertainties = '{}',
  provider_listing_redacted_at = j.provider_redacted_at,
  assessment = case when arj.draft_resume is null then null
    else 'Listing details removed after provider retention review.' end,
  verdict = case when arj.draft_resume is null then null else 'review' end
from public.jobs as j
where j.id = arj.job_id and j.source = 'Himalayas'
  and j.provider_redacted_at is not null;

alter table public.agent_run_jobs add constraint agent_run_jobs_draft_consistency_check check (
  draft_resume is null or (
    recommendation in ('apply', 'maybe') and length(btrim(draft_resume)) > 0
    and length(btrim(draft_cover_letter)) > 0 and assessment is not null and (
      (provider_listing_redacted_at is null and recommendation = 'apply' and verdict = 'proceed')
      or (provider_listing_redacted_at is not null and recommendation = 'maybe' and verdict = 'review')
    )
  )
);

comment on column public.job_matches.fit_score is 'Eligibility-adjusted overall fit score.';
comment on column public.job_matches.original_fit_score is 'Original matching score before mandatory eligibility penalty.';
comment on column public.job_matches.eligibility_penalties is 'Bounded explanation of provisional penalties for unresolved mandatory eligibility.';

create function public.initialize_original_fit_score()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.original_fit_score is null then new.original_fit_score := new.fit_score; end if;
  return new;
end;
$$;
revoke all on function public.initialize_original_fit_score() from public, anon, authenticated, authenticator, service_role;
create trigger job_matches_original_fit_score_default
before insert on public.job_matches for each row execute function public.initialize_original_fit_score();
create trigger agent_run_jobs_original_fit_score_default
before insert on public.agent_run_jobs for each row execute function public.initialize_original_fit_score();

-- Keep the provider-retention redaction RPC compatible with the new score invariant.
-- Redacted listing-derived score/evidence is cleared while user application history remains intact.
create or replace function public.redact_himalayas_listing_content(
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
    update public.job_matches as jm set fit_score = 0, original_fit_score = 0, eligibility_penalty = 0,
      eligibility_penalties = '[]'::jsonb, eligibility_assessment = '{}'::jsonb, recommendation = 'maybe',
      reasons = '{}', gaps = '{}', required_skills = '{}', preferred_skills = '{}', uncertainties = '{}',
      updated_at = p_as_of
    where jm.job_id = v_job.id;
    update public.agent_run_jobs as arj set
      fit_score = 0, original_fit_score = 0, eligibility_penalty = 0,
      eligibility_penalties = '[]'::jsonb, eligibility_assessment = '{}'::jsonb,
      recommendation = 'maybe',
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
revoke all on function public.redact_himalayas_listing_content(text[], timestamptz) from public, anon, authenticated, authenticator, service_role;
grant execute on function public.redact_himalayas_listing_content(text[], timestamptz) to service_role;

-- Reassert the intended API boundary for the existing snapshot RPCs too. This
-- removes any direct or default authenticator grant while keeping the
-- service-role-only Edge Function path intact.
revoke all on function public.claim_job_provider_snapshot(uuid, text, text) from public, anon, authenticated, authenticator, service_role;
revoke all on function public.complete_job_provider_snapshot(uuid, text, text, uuid, jsonb, text[]) from public, anon, authenticated, authenticator, service_role;
revoke all on function public.release_job_provider_snapshot(uuid, text, text, uuid, text[]) from public, anon, authenticated, authenticator, service_role;
grant execute on function public.claim_job_provider_snapshot(uuid, text, text) to service_role;
grant execute on function public.complete_job_provider_snapshot(uuid, text, text, uuid, jsonb, text[]) to service_role;
grant execute on function public.release_job_provider_snapshot(uuid, text, text, uuid, text[]) to service_role;

-- Preserve the score invariant for direct and upserted user match rows as well
-- as the service RPC path. This trigger does not modify user-owned save state.
create function public.guard_himalayas_job_match_content()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_job record;
begin
  if new.job_id is null then return new; end if;
  select j.source, j.external_id, j.provider_redacted_at
  into v_job from public.jobs as j where j.id = new.job_id;
  if not found or v_job.source <> 'Himalayas' then return new; end if;
  if v_job.provider_redacted_at is not null or exists (
      select 1 from public.himalayas_listing_tombstones as t
      where t.external_id_hash = encode(pg_catalog.sha256(convert_to(v_job.external_id, 'UTF8')), 'hex')
    ) then
    new.fit_score := 0;
    new.original_fit_score := 0;
    new.eligibility_penalty := 0;
    new.eligibility_penalties := '[]'::jsonb;
    new.eligibility_assessment := '{}'::jsonb;
    new.recommendation := 'maybe';
    new.reasons := '{}';
    new.gaps := '{}';
    new.required_skills := '{}';
    new.preferred_skills := '{}';
    new.uncertainties := '{}';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_himalayas_job_match_content() from public, anon, authenticated, authenticator, service_role;
create trigger guard_himalayas_job_match_content
  before insert or update on public.job_matches
  for each row execute function public.guard_himalayas_job_match_content();

-- Existing and delayed agent writes pass through this trigger. Keep both legacy
-- payloads and eligibility-aware payloads consistent with redacted job state.
create or replace function public.guard_himalayas_agent_result_content()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_job record;
  v_now timestamptz := clock_timestamp();
begin
  if new.job_id is null then return new; end if;

  -- Never trust a marker supplied by a write payload. Recompute it from the
  -- authoritative jobs row below before allowing the retained-draft exception.
  new.provider_listing_redacted_at := null;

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
    new.original_fit_score := 0;
    new.eligibility_penalty := 0;
    new.eligibility_penalties := '[]'::jsonb;
    new.eligibility_assessment := '{}'::jsonb;
    new.recommendation := 'maybe';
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
revoke all on function public.guard_himalayas_agent_result_content() from public, anon, authenticated, authenticator, service_role;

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
      user_id, job_id, resume_id, fit_score, original_fit_score, eligibility_penalty, eligibility_penalties, eligibility_assessment, recommendation, reasons, gaps,
      required_skills, preferred_skills, uncertainties
    ) values (
      p_user_id, v_persistent_id, p_resume_id, (v_listing->>'fitScore')::integer,
      coalesce((v_listing->>'originalFitScore')::integer, (v_listing->>'fitScore')::integer),
      coalesce((v_listing->>'eligibilityPenalty')::integer, 0),
      coalesce(v_listing->'eligibilityPenalties', '[]'::jsonb),
      coalesce(v_listing->'eligibilityAssessment', '{}'::jsonb),
      v_listing->>'recommendation', array(select jsonb_array_elements_text(v_listing->'reasons')),
      array(select jsonb_array_elements_text(v_listing->'gaps')),
      array(select jsonb_array_elements_text(v_listing->'requiredSkills')),
      array(select jsonb_array_elements_text(v_listing->'preferredSkills')),
      array(select jsonb_array_elements_text(v_listing->'uncertainties'))
    ) on conflict (user_id, job_id) do update set
      resume_id = excluded.resume_id, fit_score = excluded.fit_score,
      original_fit_score = excluded.original_fit_score, eligibility_penalty = excluded.eligibility_penalty,
      eligibility_penalties = excluded.eligibility_penalties, eligibility_assessment = excluded.eligibility_assessment, recommendation = excluded.recommendation, reasons = excluded.reasons, gaps = excluded.gaps,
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

revoke all on function public.record_job_search(uuid, uuid, jsonb) from public, anon, authenticated, authenticator, service_role;
grant execute on function public.record_job_search(uuid, uuid, jsonb) to service_role;

create or replace function public.persist_agent_result(
  p_user_id uuid,
  p_run_id uuid,
  p_resume_id uuid,
  p_status text,
  p_request jsonb,
  p_usage jsonb,
  p_events jsonb,
  p_jobs jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  execution public.agent_runs;
  candidate jsonb;
  ranking integer := 0;
begin
  select *
  into execution
  from public.agent_runs
  where user_id = p_user_id
    and id = p_run_id
    and operation = 'run-agent'
  for update;

  if not found then
    raise exception 'Agent execution unavailable'
      using errcode = '42501';
  end if;

  if execution.status <> 'running'
    or execution.created_at <=
      clock_timestamp() - interval '5 minutes'
  then
    raise exception 'Agent execution is no longer active'
      using errcode = '23514';
  end if;

  if not exists (
    select 1
    from public.resumes
    where user_id = p_user_id
      and id = p_resume_id
  ) then
    raise exception 'Resume version unavailable'
      using errcode = '42501';
  end if;

  if p_status is null or p_status not in (
    'completed',
    'partial',
    'failed',
    'awaiting_approval'
  ) then
    raise exception 'Invalid execution status'
      using errcode = '23514';
  end if;

  if jsonb_typeof(p_jobs) is distinct from 'array' then
    raise exception 'Invalid job results'
      using errcode = '23514';
  end if;

  if jsonb_array_length(p_jobs) > 20
    or octet_length(p_jobs::text) > 1048576
  then
    raise exception 'Job result limit exceeded'
      using errcode = '23514';
  end if;

  insert into public.agent_run_results (
    run_id,
    user_id,
    resume_id,
    status,
    request,
    usage,
    events
  )
  values (
    p_run_id,
    p_user_id,
    p_resume_id,
    p_status,
    p_request,
    p_usage,
    p_events
  );

  for candidate in
    select value
    from jsonb_array_elements(p_jobs)
  loop
    ranking := ranking + 1;

    insert into public.agent_run_jobs (
      user_id,
      run_id,
      job_id,
      rank,
      fit_score,
      original_fit_score,
      eligibility_penalty,
      eligibility_penalties,
      eligibility_assessment,
      recommendation,
      reasons,
      gaps,
      uncertainties,
      assessment,
      verdict,
      draft_resume,
      draft_cover_letter
    )
    values (
      p_user_id,
      p_run_id,
      (candidate->'job'->>'id')::uuid,
      ranking,
      (candidate->'job'->>'fitScore')::integer,
      coalesce((candidate->'job'->>'originalFitScore')::integer, (candidate->'job'->>'fitScore')::integer),
      coalesce((candidate->'job'->>'eligibilityPenalty')::integer, 0),
      coalesce(candidate->'job'->'eligibilityPenalties', '[]'::jsonb),
      coalesce(candidate->'job'->'eligibilityAssessment', '{}'::jsonb),
      candidate->'job'->>'recommendation',
      array(
        select jsonb_array_elements_text(
          candidate->'job'->'reasons'
        )
      ),
      array(
        select jsonb_array_elements_text(
          candidate->'job'->'gaps'
        )
      ),
      array(
        select jsonb_array_elements_text(
          candidate->'job'->'uncertainties'
        )
      ),
      candidate->'assessment'->>'assessment',
      candidate->'assessment'->>'verdict',
      candidate->'draft'->>'resume',
      candidate->'draft'->>'cover_letter'
    );
  end loop;

  -- Finalize execution in the same transaction.
  update public.agent_runs
  set status = case
        when p_status = 'awaiting_approval'
          then 'completed'
        else p_status
      end,
      completed_at = clock_timestamp()
  where user_id = p_user_id
    and id = p_run_id
    and status = 'running';

  return jsonb_build_object(
    'saved', true,
    'run_id', p_run_id,
    'job_count', ranking
  );
end;
$$;

revoke all on function public.persist_agent_result(
  uuid, uuid, uuid, text, jsonb, jsonb, jsonb, jsonb
) from public, anon, authenticated, authenticator, service_role;

grant execute on function public.persist_agent_result(
  uuid, uuid, uuid, text, jsonb, jsonb, jsonb, jsonb
) to service_role;
