-- Fail closed for USAJOBS announcements whose application deadline is missing,
-- unverifiable, or elapsed. Historical applications and agent rows are not
-- deleted or rewritten by this migration.

create function public.is_verifiable_usajobs_deadline(
  p_provider_metadata jsonb, p_provider_expires_at timestamptz, p_as_of timestamptz
) returns boolean
language sql
set search_path = ''
as $$
  select case
    when p_provider_expires_at is null or p_provider_expires_at <= p_as_of or
      jsonb_typeof(p_provider_metadata) is distinct from 'object' or
      (p_provider_metadata->>'applicationCloseDate') is null or
      (p_provider_metadata->>'applicationCloseDate') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z$' or
      not pg_catalog.pg_input_is_valid(p_provider_metadata->>'applicationCloseDate', 'timestamp with time zone')
    then false
    else (p_provider_metadata->>'applicationCloseDate')::timestamptz = p_provider_expires_at
  end
$$;
revoke all on function public.is_verifiable_usajobs_deadline(jsonb, timestamptz, timestamptz)
  from public, anon, authenticated, authenticator, service_role;

create or replace function public.require_verifiable_usajobs_deadline()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Run after INSERT/ON CONFLICT resolution. A BEFORE INSERT trigger sees an
  -- incomplete legacy payload before PostgreSQL can preserve existing metadata
  -- in the conflict UPDATE. The AFTER trigger validates the final canonical
  -- row; raising still rolls the statement back atomically.
  if new.source is distinct from 'USAJOBS' then return null; end if;
  if new.provider_closed_at is not null then return null; end if;
  if not public.is_verifiable_usajobs_deadline(
    new.provider_metadata, new.provider_expires_at, clock_timestamp()
  ) then
    raise exception 'USAJOBS listing requires a verifiable, future application deadline'
      using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke all on function public.require_verifiable_usajobs_deadline() from public, anon, authenticated, authenticator, service_role;

create trigger jobs_usajobs_deadline_required
after insert or update of source, provider_expires_at, provider_closed_at, provider_metadata on public.jobs
for each row execute function public.require_verifiable_usajobs_deadline();

-- Replaces migration 013's snapshot fence with strict deadline validation.
-- In particular, a missing expiresAt is no longer admitted to a fresh cache.
create or replace function public.complete_job_provider_snapshot(
  p_user_id uuid, p_provider text, p_cache_key text, p_lease_id uuid, p_records jsonb,
  p_closed_external_ids text[] default '{}'
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
    where jsonb_typeof(e.value->'expiresAt') = 'string'
      and nullif(e.value->>'expiresAt', '') is not null
      and e.value->'providerMetadata'->>'applicationCloseDate' = e.value->>'expiresAt'
      and (e.value->>'expiresAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z$'
      and pg_catalog.pg_input_is_valid(e.value->>'expiresAt', 'timestamp with time zone')
      and case when pg_catalog.pg_input_is_valid(e.value->>'expiresAt', 'timestamp with time zone')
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
revoke all on function public.complete_job_provider_snapshot(uuid, text, text, uuid, jsonb, text[])
  from public, anon, authenticated, authenticator, service_role;
grant execute on function public.complete_job_provider_snapshot(uuid, text, text, uuid, jsonb, text[])
  to service_role;

-- Lock the canonical job row before checking it. Provider updates and any
-- application-preparation operation therefore serialize on the same row.
create or replace function public.protect_closed_usajobs_preparation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source text;
  v_closed boolean;
  v_new_preparation boolean;
begin
  if tg_op = 'INSERT' then
    v_new_preparation := true;
  else
    v_new_preparation := new.status in ('preparing', 'ready_for_review', 'approved') and (
      old.status is distinct from new.status or old.resume_id is distinct from new.resume_id or
      old.draft_resume is distinct from new.draft_resume or old.draft_cover_letter is distinct from new.draft_cover_letter
    );
  end if;
  if not v_new_preparation then return new; end if;

  select j.source, j.provider_closed_at is not null or j.provider_expires_at is null or
    not public.is_verifiable_usajobs_deadline(j.provider_metadata, j.provider_expires_at, clock_timestamp())
    into v_source, v_closed
  from public.jobs as j where j.id = new.job_id for update;
  if v_source = 'USAJOBS' and v_closed is true then
    raise exception 'Closed or unverifiable USAJOBS announcements cannot start or update application preparation'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.protect_closed_usajobs_preparation() from public, anon, authenticated, authenticator, service_role;

-- A deferred commit-time check covers a deadline that expires after a BEFORE
-- trigger ran but before the preparation transaction commits. The trigger
-- function returns immediately for edits that do not create/update materials
-- or move an application into an actionable preparation state.
create constraint trigger applications_usajobs_deadline_at_commit
after insert or update on public.applications
deferrable initially deferred
for each row execute function public.protect_closed_usajobs_preparation();

-- Agent rows persist assessments and may also contain generated drafts. Reject
-- both when the canonical USAJOBS listing is closed or cannot be verified.
create or replace function public.protect_closed_usajobs_agent_result()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source text;
  v_closed boolean;
begin
  select j.source, j.provider_closed_at is not null or j.provider_expires_at is null or
    not public.is_verifiable_usajobs_deadline(j.provider_metadata, j.provider_expires_at, clock_timestamp())
    into v_source, v_closed
  from public.jobs as j where j.id = new.job_id for update;
  if v_source = 'USAJOBS' and v_closed is true then
    raise exception 'Closed or unverifiable USAJOBS announcements cannot persist new agent assessments or drafts'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.protect_closed_usajobs_agent_result() from public, anon, authenticated, authenticator, service_role;

create trigger agent_run_jobs_usajobs_deadline_required
before insert or update on public.agent_run_jobs
for each row execute function public.protect_closed_usajobs_agent_result();

create constraint trigger agent_run_jobs_usajobs_deadline_at_commit
after insert or update on public.agent_run_jobs
deferrable initially deferred
for each row execute function public.protect_closed_usajobs_agent_result();
