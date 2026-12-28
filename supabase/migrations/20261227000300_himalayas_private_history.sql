-- Himalayas permission scope permits narrowly bounded metadata in each user's
-- private application history. Shared job/cache rows still lose all listing
-- content at expiry or confirmed closure.
alter table public.applications
  add column job_title_snapshot text,
  add column company_snapshot text,
  add column source_attribution_snapshot text,
  add column application_url_snapshot text,
  add constraint applications_himalayas_snapshot_shape_check check (
    num_nonnulls(job_title_snapshot, company_snapshot, source_attribution_snapshot, application_url_snapshot) in (0, 4)
  ),
  add constraint applications_himalayas_snapshot_bounds_check check (
    (job_title_snapshot is null or char_length(job_title_snapshot) between 1 and 300) and
    (company_snapshot is null or char_length(company_snapshot) between 1 and 300) and
    (source_attribution_snapshot is null or source_attribution_snapshot = 'Himalayas') and
    (application_url_snapshot is null or
      (char_length(application_url_snapshot) between 9 and 2000 and application_url_snapshot ~* '^https://'))
  );

alter table public.agent_run_jobs
  add column job_title_snapshot text,
  add column company_snapshot text,
  add column source_attribution_snapshot text,
  add column application_url_snapshot text,
  add constraint agent_run_jobs_himalayas_snapshot_shape_check check (
    num_nonnulls(job_title_snapshot, company_snapshot, source_attribution_snapshot, application_url_snapshot) in (0, 4)
  ),
  add constraint agent_run_jobs_himalayas_snapshot_bounds_check check (
    (job_title_snapshot is null or char_length(job_title_snapshot) between 1 and 300) and
    (company_snapshot is null or char_length(company_snapshot) between 1 and 300) and
    (source_attribution_snapshot is null or source_attribution_snapshot = 'Himalayas') and
    (application_url_snapshot is null or
      (char_length(application_url_snapshot) between 9 and 2000 and application_url_snapshot ~* '^https://'))
  );

-- Backfill only from extant, unredacted trusted rows (including rows whose
-- retention sweep is pending). Never infer or reconstruct from placeholders or tombstones.
-- Use the same lock as redaction so the backfill cannot race a retention pass.
select pg_catalog.pg_advisory_xact_lock(4417094, 12);
update public.applications as a set
  job_title_snapshot = j.title,
  company_snapshot = j.company,
  source_attribution_snapshot = j.source_attribution,
  application_url_snapshot = j.application_url
from public.jobs as j
where j.id = a.job_id and j.source = 'Himalayas'
  and j.provider_redacted_at is null
  and j.title <> 'Listing details removed' and j.company <> 'Listing details removed'
  and char_length(j.title) between 1 and 300 and char_length(j.company) between 1 and 300
  and j.source_attribution = 'Himalayas'
  and char_length(j.application_url) between 9 and 2000 and j.application_url ~* '^https://'
  and not exists (select 1 from public.himalayas_listing_tombstones as t
    where t.external_id_hash = encode(pg_catalog.sha256(convert_to(j.external_id, 'UTF8')), 'hex'))
  and a.job_title_snapshot is null and a.company_snapshot is null
  and a.source_attribution_snapshot is null and a.application_url_snapshot is null;

update public.agent_run_jobs as arj set
  job_title_snapshot = j.title,
  company_snapshot = j.company,
  source_attribution_snapshot = j.source_attribution,
  application_url_snapshot = j.application_url
from public.jobs as j
where j.id = arj.job_id and j.source = 'Himalayas'
  and arj.draft_resume is not null
  and j.provider_redacted_at is null
  and j.title <> 'Listing details removed' and j.company <> 'Listing details removed'
  and char_length(j.title) between 1 and 300 and char_length(j.company) between 1 and 300
  and j.source_attribution = 'Himalayas'
  and char_length(j.application_url) between 9 and 2000 and j.application_url ~* '^https://'
  and not exists (select 1 from public.himalayas_listing_tombstones as t
    where t.external_id_hash = encode(pg_catalog.sha256(convert_to(j.external_id, 'UTF8')), 'hex'))
  and arj.job_title_snapshot is null and arj.company_snapshot is null
  and arj.source_attribution_snapshot is null and arj.application_url_snapshot is null;

-- Snapshots are filled only from trusted database state on INSERT. The user
-- can read them through the existing owner-only application RLS, but clients
-- have no direct write privilege on applications or agent_run_jobs.
create function public.snapshot_himalayas_application_history()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_job public.jobs%rowtype;
  v_source text;
begin
  if tg_op = 'UPDATE' then
    new.job_title_snapshot := old.job_title_snapshot;
    new.company_snapshot := old.company_snapshot;
    new.source_attribution_snapshot := old.source_attribution_snapshot;
    new.application_url_snapshot := old.application_url_snapshot;
    return new;
  end if;

  new.job_title_snapshot := null;
  new.company_snapshot := null;
  new.source_attribution_snapshot := null;
  new.application_url_snapshot := null;

  select j.source into v_source from public.jobs as j where j.id = new.job_id;
  if not found or v_source <> 'Himalayas' then return new; end if;

  -- Match retention's global lock order, then re-read the row under lock.
  perform pg_catalog.pg_advisory_xact_lock(4417094, 12);
  select j.* into v_job from public.jobs as j where j.id = new.job_id for share;
  if not found then raise exception 'Himalayas listing is unavailable' using errcode = '23514'; end if;
  if v_job.source <> 'Himalayas' then return new; end if;
  if v_job.provider_redacted_at is not null or v_job.provider_closed_at is not null or
     v_job.provider_expires_at is null or v_job.provider_expires_at <= clock_timestamp() or
     v_job.application_url is null or v_job.source_attribution is distinct from 'Himalayas' or
     exists (select 1 from public.himalayas_listing_tombstones as t
       where t.external_id_hash = encode(pg_catalog.sha256(convert_to(v_job.external_id, 'UTF8')), 'hex')) then
    raise exception 'Expired, closed, redacted, or unverifiable Himalayas listings cannot create applications'
      using errcode = '23514';
  end if;

  new.job_title_snapshot := v_job.title;
  new.company_snapshot := v_job.company;
  new.source_attribution_snapshot := v_job.source_attribution;
  new.application_url_snapshot := v_job.application_url;
  return new;
end;
$$;
revoke all on function public.snapshot_himalayas_application_history()
  from public, anon, authenticated, authenticator, service_role;
create trigger applications_himalayas_history_snapshot
  before insert or update on public.applications
  for each row execute function public.snapshot_himalayas_application_history();

-- Extend the existing lease/redaction guard. On a new agent draft it copies
-- only the four authorized history fields. On redaction it preserves those
-- user-owned snapshots but continues clearing all provider-derived evidence.
create or replace function public.guard_himalayas_agent_result_content()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_job record;
  v_now timestamptz := clock_timestamp();
  v_snapshot_needed boolean;
begin
  if tg_op = 'UPDATE' then
    new.job_title_snapshot := old.job_title_snapshot;
    new.company_snapshot := old.company_snapshot;
    new.source_attribution_snapshot := old.source_attribution_snapshot;
    new.application_url_snapshot := old.application_url_snapshot;
    v_snapshot_needed := old.draft_resume is null and old.job_title_snapshot is null and
      old.company_snapshot is null and old.source_attribution_snapshot is null and
      old.application_url_snapshot is null;
  else
    new.job_title_snapshot := null;
    new.company_snapshot := null;
    new.source_attribution_snapshot := null;
    new.application_url_snapshot := null;
    v_snapshot_needed := true;
  end if;
  if new.job_id is null then return new; end if;
  new.provider_listing_redacted_at := null;
  perform pg_catalog.pg_advisory_xact_lock(4417094, 12);
  select j.source, j.external_id, j.provider_expires_at, j.provider_closed_at,
         j.provider_redacted_at, j.title, j.company, j.source_attribution, j.application_url
    into v_job from public.jobs as j where j.id = new.job_id for share;
  if not found or v_job.source <> 'Himalayas' then return new; end if;

  if v_job.provider_redacted_at is null and (
      v_job.provider_closed_at is not null or v_job.provider_expires_at is null or
      v_job.provider_expires_at <= v_now or exists (
        select 1 from public.himalayas_listing_tombstones as t
        where t.external_id_hash = encode(pg_catalog.sha256(convert_to(v_job.external_id, 'UTF8')), 'hex'))
    ) then
    perform public.redact_himalayas_listing_content(array[v_job.external_id], v_now);
    select j.source, j.external_id, j.provider_expires_at, j.provider_closed_at,
           j.provider_redacted_at, j.title, j.company, j.source_attribution, j.application_url
      into v_job from public.jobs as j where j.id = new.job_id for share;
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
    new.resume_scores := '[]'::jsonb;
    new.assessment := case when new.draft_resume is null then null
      else 'Listing details removed after provider retention review.' end;
    new.verdict := case when new.draft_resume is null then null else 'review' end;
    new.provider_listing_redacted_at := v_job.provider_redacted_at;
  elsif v_snapshot_needed and new.draft_resume is not null then
    if v_job.provider_expires_at is null or v_job.provider_expires_at <= v_now or
       v_job.provider_closed_at is not null or v_job.source_attribution is distinct from 'Himalayas' or
       v_job.title is null or v_job.company is null or v_job.application_url is null or
       char_length(v_job.title) not between 1 and 300 or char_length(v_job.company) not between 1 and 300 or
       char_length(v_job.application_url) not between 9 and 2000 or v_job.application_url !~* '^https://' then
      raise exception 'Active Himalayas listing has no complete private history snapshot' using errcode = '23514';
    end if;
    new.job_title_snapshot := v_job.title;
    new.company_snapshot := v_job.company;
    new.source_attribution_snapshot := v_job.source_attribution;
    new.application_url_snapshot := v_job.application_url;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_himalayas_agent_result_content()
  from public, anon, authenticated, authenticator, service_role;

-- create_application uses authenticated ownership/RLS and its insert trigger
-- serializes Hima creation against redaction. Keep the existing RPC grants and
-- approval workflow; no snapshot field is client-controlled.
revoke all on function public.create_application(uuid, uuid) from public, anon, authenticated, authenticator, service_role;
grant execute on function public.create_application(uuid, uuid) to authenticated;
