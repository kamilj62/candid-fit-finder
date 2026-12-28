-- Per-listing résumé comparison is owner-scoped and bounded. Existing match,
-- application, approval, draft and immutable résumé rows are left in place.
alter table public.job_matches
  add column recommended_resume_id uuid,
  add column resume_override_id uuid,
  add column resume_selection_mode text not null default 'manual'
    check (resume_selection_mode in ('manual', 'automatic'));

alter table public.job_matches
  add constraint job_matches_recommended_resume_owner_fkey
    foreign key (user_id, recommended_resume_id) references public.resumes(user_id, id)
      on delete set null (recommended_resume_id),
  add constraint job_matches_resume_override_owner_fkey
    foreign key (user_id, resume_override_id) references public.resumes(user_id, id)
      on delete set null (resume_override_id);

create table public.job_match_resume_scores (
  user_id uuid not null,
  job_id uuid not null,
  resume_id uuid not null,
  original_fit_score integer not null check (original_fit_score between 0 and 100),
  fit_score integer not null check (fit_score between 0 and 100),
  eligibility_penalty integer not null default 0 check (eligibility_penalty between 0 and 45),
  eligibility_penalties jsonb not null default '[]'::jsonb
    check (jsonb_typeof(eligibility_penalties) = 'array' and octet_length(eligibility_penalties::text) <= 8192),
  eligibility_assessment jsonb not null default '{}'::jsonb
    check (jsonb_typeof(eligibility_assessment) = 'object' and octet_length(eligibility_assessment::text) <= 16384),
  recommendation text not null check (recommendation in ('apply', 'maybe', 'skip')),
  matching_qualifications text[] not null default '{}',
  gaps text[] not null default '{}',
  uncertainties text[] not null default '{}',
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, job_id, resume_id),
  foreign key (user_id, job_id) references public.job_matches(user_id, job_id) on delete cascade,
  foreign key (user_id, resume_id) references public.resumes(user_id, id) on delete cascade,
  check (fit_score = greatest(0, original_fit_score - eligibility_penalty)),
  check (cardinality(matching_qualifications) <= 20 and cardinality(gaps) <= 20 and cardinality(uncertainties) <= 20),
  check (octet_length(array_to_string(matching_qualifications, E'\n')) <= 12000),
  check (octet_length(array_to_string(gaps, E'\n')) <= 12000),
  check (octet_length(array_to_string(uncertainties, E'\n')) <= 12000)
);
create index job_match_resume_scores_owner_idx on public.job_match_resume_scores (user_id, job_id);
alter table public.job_match_resume_scores enable row level security;
revoke all on public.job_match_resume_scores from public, anon, authenticated;
grant select on public.job_match_resume_scores to authenticated;
grant select, insert, update, delete on public.job_match_resume_scores to service_role;
create policy job_match_resume_scores_owner_read on public.job_match_resume_scores
  for select to authenticated using (user_id = (select auth.uid()));

create or replace function public.guard_himalayas_resume_score_content()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_source text; v_redacted_at timestamptz; v_external_id text;
begin
  select j.source, j.provider_redacted_at, j.external_id into v_source, v_redacted_at, v_external_id
    from public.jobs j where j.id = new.job_id;
  if v_source = 'Himalayas' and (v_redacted_at is not null or exists (
    select 1 from public.himalayas_listing_tombstones t
    where t.external_id_hash = encode(pg_catalog.sha256(convert_to(v_external_id, 'UTF8')), 'hex')
  )) then
    new.original_fit_score := 0; new.fit_score := 0; new.eligibility_penalty := 0;
    new.eligibility_penalties := '[]'::jsonb; new.eligibility_assessment := '{}'::jsonb;
    new.recommendation := 'maybe'; new.matching_qualifications := '{}'; new.gaps := '{}'; new.uncertainties := '{}';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_himalayas_resume_score_content() from public, anon, authenticated, authenticator, service_role;
create trigger guard_himalayas_resume_score_content before insert or update on public.job_match_resume_scores
  for each row execute function public.guard_himalayas_resume_score_content();

create or replace function public.clear_himalayas_resume_comparisons()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.source = 'Himalayas' and new.provider_redacted_at is not null and old.provider_redacted_at is null then
    update public.job_match_resume_scores set original_fit_score = 0, fit_score = 0, eligibility_penalty = 0,
      eligibility_penalties = '[]'::jsonb, eligibility_assessment = '{}'::jsonb, recommendation = 'maybe',
      matching_qualifications = '{}', gaps = '{}', uncertainties = '{}', updated_at = clock_timestamp()
    where job_id = new.id;
    update public.agent_run_jobs set resume_scores = '[]'::jsonb where job_id = new.id;
  end if;
  return new;
end;
$$;
revoke all on function public.clear_himalayas_resume_comparisons() from public, anon, authenticated, authenticator, service_role;
create trigger clear_himalayas_resume_comparisons after update of provider_redacted_at on public.jobs
  for each row execute function public.clear_himalayas_resume_comparisons();

-- Keep the established late-write fence while clearing the newly added nested
-- per-résumé summaries whenever authoritative listing state is redacted.
create or replace function public.guard_himalayas_agent_result_content()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_job record; v_now timestamptz := clock_timestamp();
begin
  if new.job_id is null then return new; end if;
  new.provider_listing_redacted_at := null;
  perform pg_catalog.pg_advisory_xact_lock(4417094, 12);
  select j.source, j.external_id, j.provider_expires_at, j.provider_redacted_at into v_job
    from public.jobs j where j.id = new.job_id;
  if not found or v_job.source <> 'Himalayas' then return new; end if;
  if v_job.provider_redacted_at is null and (v_job.provider_expires_at is null or v_job.provider_expires_at <= v_now or exists (
      select 1 from public.himalayas_listing_tombstones t
      where t.external_id_hash = encode(pg_catalog.sha256(convert_to(v_job.external_id, 'UTF8')), 'hex')))
  then
    perform public.redact_himalayas_listing_content(array[v_job.external_id], v_now);
    select j.provider_redacted_at into v_job from public.jobs j where j.id = new.job_id;
  end if;
  if v_job.provider_redacted_at is not null then
    new.fit_score := 0; new.original_fit_score := 0; new.eligibility_penalty := 0;
    new.eligibility_penalties := '[]'::jsonb; new.eligibility_assessment := '{}'::jsonb;
    new.recommendation := 'maybe'; new.reasons := '{}'; new.gaps := '{}'; new.uncertainties := '{}';
    new.resume_scores := '[]'::jsonb;
    new.assessment := case when new.draft_resume is null then null else 'Listing details removed after provider retention review.' end;
    new.verdict := case when new.draft_resume is null then null else 'review' end;
    new.provider_listing_redacted_at := v_job.provider_redacted_at;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_himalayas_agent_result_content() from public, anon, authenticated, authenticator, service_role;

-- Keep historical rows valid, while all newly persisted agent rows can identify
-- the original résumé used for that particular job.
alter table public.agent_run_jobs add column resume_id uuid;
alter table public.agent_run_jobs add column recommended_resume_id uuid;
alter table public.agent_run_jobs add column resume_selection_mode text not null default 'manual'
  check (resume_selection_mode in ('manual', 'automatic'));
alter table public.agent_run_jobs add column resume_scores jsonb not null default '[]'::jsonb
  check (jsonb_typeof(resume_scores) = 'array' and jsonb_array_length(resume_scores) <= 5 and octet_length(resume_scores::text) <= 65536);
alter table public.agent_run_jobs
  add constraint agent_run_jobs_resume_owner_fkey
    foreign key (user_id, resume_id) references public.resumes(user_id, id),
  add constraint agent_run_jobs_recommended_resume_owner_fkey
    foreign key (user_id, recommended_resume_id) references public.resumes(user_id, id);
update public.agent_run_jobs as arj
set resume_id = arr.resume_id,
    recommended_resume_id = arr.resume_id
from public.agent_run_results as arr
where arr.user_id = arj.user_id and arr.run_id = arj.run_id and arj.resume_id is null;
update public.agent_run_jobs set recommended_resume_id = resume_id where recommended_resume_id is null;
create index agent_run_jobs_resume_idx on public.agent_run_jobs (user_id, resume_id);

-- Agent history stores the exact résumé version used for a job. Include those
-- references in the existing archive-before-delete flow so physical deletion
-- cannot erase a historical comparison or leave deletion permanently pending.
create or replace function public.begin_resume_family_delete(p_resume_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid(); v_series uuid; v_was_default boolean; v_references bigint; v_files jsonb;
begin
  if v_owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('resume-library:' || v_owner::text, 0));
  select series_id into v_series from public.resumes where user_id = v_owner and id = p_resume_id;
  if not found then raise exception 'Résumé is unavailable' using errcode = '42501'; end if;
  perform 1 from public.resumes where user_id = v_owner and series_id = v_series order by version for update;
  select coalesce(bool_or(is_default), false) into v_was_default from public.resumes where user_id = v_owner and series_id = v_series;
  select count(*) into v_references from public.resumes r where r.user_id = v_owner and r.series_id = v_series
    and (exists (select 1 from public.job_matches m where m.user_id = v_owner
        and (m.resume_id = r.id or m.recommended_resume_id = r.id or m.resume_override_id = r.id))
      or exists (select 1 from public.job_match_resume_scores s where s.user_id = v_owner and s.resume_id = r.id)
      or exists (select 1 from public.applications a where a.user_id = v_owner and (a.resume_id = r.id or a.approved_resume_id = r.id))
      or exists (select 1 from public.agent_run_results ar where ar.user_id = v_owner and ar.resume_id = r.id)
      or exists (select 1 from public.agent_run_jobs aj where aj.user_id = v_owner and (aj.resume_id = r.id or aj.recommended_resume_id = r.id))
      or exists (select 1 from public.agent_run_jobs aj
        cross join lateral jsonb_array_elements(case when jsonb_typeof(aj.resume_scores) = 'array' then aj.resume_scores else '[]'::jsonb end) as score(value)
        where aj.user_id = v_owner and score.value->>'resumeId' = r.id::text));
  if v_references > 0 then
    update public.resumes set archived_at = coalesce(archived_at, clock_timestamp()), deletion_pending_at = null,
      is_default = false where user_id = v_owner and series_id = v_series;
    if v_was_default then update public.resumes set is_default = true where id = (
      select r.id from public.resumes r where r.user_id = v_owner and r.archived_at is null and r.deletion_pending_at is null
      order by r.created_at desc, r.version desc limit 1); end if;
    return jsonb_build_object('action', 'archived', 'reference_count', v_references);
  end if;
  update public.resumes set archived_at = coalesce(archived_at, clock_timestamp()), deletion_pending_at = clock_timestamp(), is_default = false
    where user_id = v_owner and series_id = v_series;
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'object_path', r.object_path) order by r.version)
    filter (where r.object_path is not null and not exists (
      select 1 from public.resumes retained where retained.object_path = r.object_path and retained.id <> r.id)), '[]'::jsonb)
    into v_files from public.resumes r where r.user_id = v_owner and r.series_id = v_series;
  if v_was_default then update public.resumes set is_default = true where id = (
    select r.id from public.resumes r where r.user_id = v_owner and r.archived_at is null and r.deletion_pending_at is null
    order by r.created_at desc, r.version desc limit 1); end if;
  return jsonb_build_object('action', 'delete', 'files', v_files);
end;
$$;

create or replace function public.finalize_resume_family_delete(p_resume_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := auth.uid(); v_series uuid;
begin
  if v_owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('resume-library:' || v_owner::text, 0));
  select series_id into v_series from public.resumes where user_id = v_owner and id = p_resume_id
    and deletion_pending_at is not null group by series_id;
  if not found then raise exception 'Résumé deletion is not pending' using errcode = '42501'; end if;
  perform 1 from public.resumes where user_id = v_owner and series_id = v_series order by version for update;
  if exists (select 1 from public.resumes r where r.user_id = v_owner and r.series_id = v_series
    and (r.deletion_pending_at is null
      or exists (select 1 from public.job_matches m where m.user_id = v_owner
        and (m.resume_id = r.id or m.recommended_resume_id = r.id or m.resume_override_id = r.id))
      or exists (select 1 from public.job_match_resume_scores s where s.user_id = v_owner and s.resume_id = r.id)
      or exists (select 1 from public.applications a where a.user_id = v_owner and (a.resume_id = r.id or a.approved_resume_id = r.id))
      or exists (select 1 from public.agent_run_results ar where ar.user_id = v_owner and ar.resume_id = r.id)
      or exists (select 1 from public.agent_run_jobs aj where aj.user_id = v_owner and (aj.resume_id = r.id or aj.recommended_resume_id = r.id))
      or exists (select 1 from public.agent_run_jobs aj
        cross join lateral jsonb_array_elements(case when jsonb_typeof(aj.resume_scores) = 'array' then aj.resume_scores else '[]'::jsonb end) as score(value)
        where aj.user_id = v_owner and score.value->>'resumeId' = r.id::text))) then
    raise exception 'Résumé family is referenced or not ready for deletion' using errcode = '23514';
  end if;
  if exists (select 1 from public.resumes r join storage.objects o on o.bucket_id = 'resumes' and o.name = r.object_path
    where r.user_id = v_owner and r.series_id = v_series and not exists (
      select 1 from public.resumes retained where retained.object_path = r.object_path
        and (retained.user_id <> v_owner or retained.series_id <> v_series))) then
    raise exception 'Private résumé files must be removed before finalization' using errcode = '23514';
  end if;
  delete from public.resumes where user_id = v_owner and series_id = v_series;
  return true;
end;
$$;

create or replace function public.record_job_search_with_resume_selection(
  p_user_id uuid, p_resume_id uuid, p_matches jsonb, p_selection_mode text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_listing jsonb;
  v_saved jsonb;
  v_score jsonb;
  v_job_id uuid;
  v_resume_id uuid;
  v_recommended_id uuid;
  v_source text;
  v_result jsonb := '[]'::jsonb;
  v_count integer := 0;
begin
  if p_user_id is null or p_selection_mode is null or p_selection_mode not in ('manual', 'automatic') then
    raise exception 'Invalid résumé selection request' using errcode = '22023';
  end if;
  if jsonb_typeof(p_matches) is distinct from 'array' or jsonb_array_length(p_matches) > 20
    or octet_length(p_matches::text) > 1048576 then
    raise exception 'Invalid search result batch' using errcode = '23514';
  end if;

  -- Library mutations use this same owner lock before touching default or
  -- family rows. Search persistence also takes it before its row locks so it
  -- cannot invert set-default/replacement/deletion lock order.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('resume-library:' || p_user_id::text, 0));

  -- Keep a deterministic row order within the owner lock for future code paths
  -- and multi-version comparison sets spanning multiple résumé families.
  for v_resume_id in
    select candidates.resume_id from (
      select distinct all_candidates.resume_id from (
        select p_resume_id as resume_id
        union all
        select nullif(item->>'resumeId', '')::uuid
          from jsonb_array_elements(p_matches) as listings(item)
          where p_selection_mode = 'automatic'
        union all
        select nullif(item->>'recommendedResumeId', '')::uuid
          from jsonb_array_elements(p_matches) as listings(item)
          where p_selection_mode = 'automatic'
        union all
        select nullif(score.value->>'resumeId', '')::uuid
          from jsonb_array_elements(p_matches) as listings(item)
          cross join lateral jsonb_array_elements(
            case when jsonb_typeof(item->'resumeScores') = 'array' then item->'resumeScores' else '[]'::jsonb end
          ) as score(value)
          where p_selection_mode = 'automatic'
      ) as all_candidates
      where all_candidates.resume_id is not null
    ) as candidates
    left join public.resumes r on r.user_id = p_user_id and r.id = candidates.resume_id
    order by r.series_id nulls last, r.version nulls last, candidates.resume_id
  loop
    perform 1 from public.resumes r where r.user_id = p_user_id and r.id = v_resume_id
      and r.archived_at is null and r.deletion_pending_at is null for share;
    if not found then raise exception 'Active résumé version is unavailable' using errcode = '42501'; end if;
  end loop;

  v_saved := public.record_job_search(p_user_id, p_resume_id, p_matches);
  for v_listing in select value from jsonb_array_elements(p_matches) loop
    v_count := v_count + 1;
    v_source := coalesce(nullif(v_listing->>'source', ''), 'Adzuna');
    select j.id into v_job_id from public.jobs j
      where j.source = v_source and j.external_id = v_listing->>'externalId';
    if v_job_id is null then raise exception 'Persisted job is unavailable'; end if;
    v_recommended_id := nullif(v_listing->>'recommendedResumeId', '')::uuid;
    v_resume_id := nullif(v_listing->>'resumeId', '')::uuid;
    if p_selection_mode = 'automatic' then
      if v_recommended_id is null or v_resume_id is null or v_recommended_id <> v_resume_id then
        raise exception 'Automatic résumé selection is incomplete' using errcode = '23514';
      end if;
      perform 1 from public.resumes r where r.user_id = p_user_id and r.id = v_recommended_id
        and r.archived_at is null and r.deletion_pending_at is null for share;
      if not found then
        raise exception 'Recommended résumé is not active and owned by this user' using errcode = '42501';
      end if;
    else
      v_resume_id := p_resume_id;
      v_recommended_id := p_resume_id;
    end if;

    update public.job_matches as jm set
      resume_selection_mode = p_selection_mode,
      recommended_resume_id = v_recommended_id,
      resume_id = case
        when p_selection_mode = 'automatic' and jm.resume_override_id is not null
          and exists (select 1 from public.resumes r where r.user_id = p_user_id and r.id = jm.resume_override_id
            and r.archived_at is null and r.deletion_pending_at is null) then jm.resume_override_id
        else v_resume_id
      end,
      resume_override_id = case
        when p_selection_mode = 'automatic' and jm.resume_override_id is not null
          and exists (select 1 from public.resumes r where r.user_id = p_user_id and r.id = jm.resume_override_id
            and r.archived_at is null and r.deletion_pending_at is null) then jm.resume_override_id
        else null
      end
    where jm.user_id = p_user_id and jm.job_id = v_job_id;

    if p_selection_mode = 'manual' then
      delete from public.job_match_resume_scores s where s.user_id = p_user_id and s.job_id = v_job_id;
      if p_resume_id is not null then
        insert into public.job_match_resume_scores (
          user_id, job_id, resume_id, original_fit_score, fit_score, eligibility_penalty,
          eligibility_penalties, eligibility_assessment, recommendation, matching_qualifications, gaps, uncertainties
        ) values (
          p_user_id, v_job_id, p_resume_id,
          coalesce((v_listing->>'originalFitScore')::integer, (v_listing->>'fitScore')::integer),
          (v_listing->>'fitScore')::integer, coalesce((v_listing->>'eligibilityPenalty')::integer, 0),
          coalesce(v_listing->'eligibilityPenalties', '[]'::jsonb), coalesce(v_listing->'eligibilityAssessment', '{}'::jsonb),
          v_listing->>'recommendation', array(select jsonb_array_elements_text(coalesce(v_listing->'reasons', '[]'::jsonb))),
          array(select jsonb_array_elements_text(coalesce(v_listing->'gaps', '[]'::jsonb))),
          array(select jsonb_array_elements_text(coalesce(v_listing->'uncertainties', '[]'::jsonb)))
        ) on conflict (user_id, job_id, resume_id) do update set
          original_fit_score = excluded.original_fit_score, fit_score = excluded.fit_score,
          eligibility_penalty = excluded.eligibility_penalty, eligibility_penalties = excluded.eligibility_penalties,
          eligibility_assessment = excluded.eligibility_assessment, recommendation = excluded.recommendation,
          matching_qualifications = excluded.matching_qualifications, gaps = excluded.gaps,
          uncertainties = excluded.uncertainties, updated_at = clock_timestamp();
      end if;
    else
      if jsonb_typeof(v_listing->'resumeScores') is distinct from 'array' then
        raise exception 'Invalid résumé comparison set' using errcode = '23514';
      end if;
      if jsonb_array_length(v_listing->'resumeScores') < 1 or jsonb_array_length(v_listing->'resumeScores') > 5 then
        raise exception 'Invalid résumé comparison set' using errcode = '23514';
      end if;
      if (select count(distinct item->>'resumeId') from jsonb_array_elements(v_listing->'resumeScores') item) <> jsonb_array_length(v_listing->'resumeScores')
        or not exists (select 1 from jsonb_array_elements(v_listing->'resumeScores') item where item->>'resumeId' = v_recommended_id::text) then
        raise exception 'Résumé comparison IDs must be unique and include the recommendation' using errcode = '23514';
      end if;
      -- These rows represent the latest comparison set, not historical
      -- résumé versions that were no longer part of this bounded run.
      delete from public.job_match_resume_scores s
      where s.user_id = p_user_id and s.job_id = v_job_id
        and not exists (select 1 from jsonb_array_elements(v_listing->'resumeScores') item
          where item->>'resumeId' = s.resume_id::text);
      for v_score in select value from jsonb_array_elements(v_listing->'resumeScores') loop
        v_resume_id := (v_score->>'resumeId')::uuid;
        perform 1 from public.resumes r where r.user_id = p_user_id and r.id = v_resume_id
          and r.archived_at is null and r.deletion_pending_at is null for share;
        if not found then
          raise exception 'Compared résumé is not active and owned by this user' using errcode = '42501';
        end if;
        insert into public.job_match_resume_scores (
          user_id, job_id, resume_id, original_fit_score, fit_score, eligibility_penalty,
          eligibility_penalties, eligibility_assessment, recommendation, matching_qualifications, gaps, uncertainties
        ) values (
          p_user_id, v_job_id, v_resume_id, (v_score->>'originalFitScore')::integer, (v_score->>'fitScore')::integer,
          coalesce((v_score->>'eligibilityPenalty')::integer, 0), coalesce(v_score->'eligibilityPenalties', '[]'::jsonb),
          coalesce(v_score->'eligibilityAssessment', '{}'::jsonb), v_score->>'recommendation',
          array(select jsonb_array_elements_text(coalesce(v_score->'reasons', '[]'::jsonb))),
          array(select jsonb_array_elements_text(coalesce(v_score->'gaps', '[]'::jsonb))),
          array(select jsonb_array_elements_text(coalesce(v_score->'uncertainties', '[]'::jsonb)))
        ) on conflict (user_id, job_id, resume_id) do update set
          original_fit_score = excluded.original_fit_score, fit_score = excluded.fit_score,
          eligibility_penalty = excluded.eligibility_penalty, eligibility_penalties = excluded.eligibility_penalties,
          eligibility_assessment = excluded.eligibility_assessment, recommendation = excluded.recommendation,
          matching_qualifications = excluded.matching_qualifications, gaps = excluded.gaps,
          uncertainties = excluded.uncertainties, updated_at = clock_timestamp();
      end loop;
    end if;
    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'externalId', v_listing->>'externalId', 'source', v_source, 'id', v_job_id,
      'status', (select jm.status from public.job_matches jm where jm.user_id = p_user_id and jm.job_id = v_job_id),
      'resumeId', (select jm.resume_id from public.job_matches jm where jm.user_id = p_user_id and jm.job_id = v_job_id),
      'recommendedResumeId', v_recommended_id,
      'resumeOverrideId', (select jm.resume_override_id from public.job_matches jm where jm.user_id = p_user_id and jm.job_id = v_job_id)
    ));
  end loop;
  if v_count <> jsonb_array_length(p_matches) then raise exception 'Search persistence count mismatch'; end if;
  return v_result;
end;
$$;
revoke all on function public.record_job_search_with_resume_selection(uuid, uuid, jsonb, text) from public, anon, authenticated, authenticator;
grant execute on function public.record_job_search_with_resume_selection(uuid, uuid, jsonb, text) to service_role;

create or replace function public.set_job_match_resume_selection(p_job_id uuid, p_resume_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_match public.job_matches;
  v_selected uuid;
begin
  if v_owner is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  select * into v_match from public.job_matches jm where jm.user_id = v_owner and jm.job_id = p_job_id for update;
  if not found then raise exception 'Saved job unavailable' using errcode = '42501'; end if;
  if p_resume_id is null then
    if v_match.resume_selection_mode <> 'automatic' or v_match.recommended_resume_id is null then
      raise exception 'No automatic résumé recommendation is available' using errcode = '23514';
    end if;
    v_selected := v_match.recommended_resume_id;
  else
    v_selected := p_resume_id;
  end if;
  perform 1 from public.resumes r where r.user_id = v_owner and r.id = v_selected
    and r.archived_at is null and r.deletion_pending_at is null for share;
  if not found then
    if p_resume_id is null then
      raise exception 'Recommended résumé version is no longer active' using errcode = '42501';
    else
      raise exception 'Active résumé version unavailable' using errcode = '42501';
    end if;
  end if;
  update public.job_matches set resume_id = v_selected,
    resume_override_id = case when p_resume_id is null or p_resume_id = recommended_resume_id then null else p_resume_id end,
    updated_at = clock_timestamp()
  where user_id = v_owner and job_id = p_job_id;
  return jsonb_build_object('job_id', p_job_id, 'resume_id', v_selected,
    'recommended_resume_id', v_match.recommended_resume_id,
    'resume_override_id', case when p_resume_id is null or p_resume_id = v_match.recommended_resume_id then null else p_resume_id end);
end;
$$;
revoke all on function public.set_job_match_resume_selection(uuid, uuid) from public, anon, authenticated, authenticator;
grant execute on function public.set_job_match_resume_selection(uuid, uuid) to authenticated;

comment on table public.job_match_resume_scores is
  'Per-owner deterministic résumé scores for a saved job. Stores summaries and evidence assessments, never résumé text.';
comment on column public.job_matches.resume_override_id is
  'Explicit user override for application preparation; changing it never mutates an existing application or its approval.';

-- Replacement, archive, deletion, and automatic search persistence acquire
-- family-version locks in the same order. The prior implementation first
-- locked p_previous_id and then walked the family, which could deadlock with a
-- search locking an older version before the selected prior version.
create or replace function public.create_resume_version(
  p_label text, p_category text, p_resume_text text,
  p_previous_id uuid default null, p_object_path text default null, p_original_filename text default null
)
returns public.resumes
language plpgsql security definer set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_series uuid := gen_random_uuid();
  v_next integer := 1;
  v_inherit_default boolean := false;
  v_result public.resumes;
begin
  if v_owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_label is null or length(btrim(p_label)) not between 1 and 120
    or p_category is null or length(btrim(p_category)) not between 1 and 80
    or p_resume_text is null or length(p_resume_text) > 20000
    or (p_resume_text !~ '[^[:space:]]' and p_object_path is null)
    or ((p_object_path is null) <> (p_original_filename is null)) then
    raise exception 'Invalid résumé version' using errcode = '23514';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('resume-library:' || v_owner::text, 0));
  if p_object_path is not null and not exists (
    select 1 from storage.objects o where o.bucket_id = 'resumes' and o.name = p_object_path
      and o.owner_id = v_owner::text and (storage.foldername(o.name))[1] = v_owner::text
  ) then raise exception 'Original file is unavailable' using errcode = '42501'; end if;
  if p_object_path is not null and exists (select 1 from public.resumes r where r.object_path = p_object_path) then
    raise exception 'Original file is already linked to a retained résumé' using errcode = '23505';
  end if;

  if p_previous_id is not null then
    select r.series_id into v_series from public.resumes r
    where r.user_id = v_owner and r.id = p_previous_id
      and r.archived_at is null and r.deletion_pending_at is null;
    if not found then raise exception 'Active résumé version is unavailable' using errcode = '42501'; end if;
    perform 1 from public.resumes r where r.user_id = v_owner and r.series_id = v_series
      order by r.version, r.id for update;
    if not exists (select 1 from public.resumes r where r.user_id = v_owner and r.id = p_previous_id
      and r.series_id = v_series and r.archived_at is null and r.deletion_pending_at is null) then
      raise exception 'Active résumé version is unavailable' using errcode = '42501';
    end if;
    select coalesce(max(r.version), 0) + 1 into v_next from public.resumes r where r.user_id = v_owner and r.series_id = v_series;
    select exists (select 1 from public.resumes r where r.user_id = v_owner and r.series_id = v_series and r.is_default)
      into v_inherit_default;
  else
    v_inherit_default := not exists (select 1 from public.resumes r where r.user_id = v_owner and r.is_default);
  end if;

  if v_inherit_default then update public.resumes set is_default = false where user_id = v_owner and is_default; end if;
  insert into public.resumes (user_id, series_id, version, label, category, resume_text, object_path, original_filename, is_default)
    values (v_owner, v_series, v_next, btrim(p_label), btrim(p_category), p_resume_text, p_object_path, p_original_filename, v_inherit_default)
    returning * into v_result;
  return v_result;
end;
$$;

create or replace function public.persist_agent_result(
  p_user_id uuid, p_run_id uuid, p_resume_id uuid, p_status text,
  p_request jsonb, p_usage jsonb, p_events jsonb, p_jobs jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_execution public.agent_runs;
  v_candidate jsonb;
  v_resume_id uuid;
  v_recommended_id uuid;
  v_score jsonb;
  v_ranking integer := 0;
begin
  select * into v_execution from public.agent_runs ar
    where ar.user_id = p_user_id and ar.id = p_run_id and ar.operation = 'run-agent' for update;
  if not found then raise exception 'Agent execution unavailable' using errcode = '42501'; end if;
  if v_execution.status <> 'running' or v_execution.created_at <= clock_timestamp() - interval '5 minutes' then
    raise exception 'Agent execution is no longer active' using errcode = '23514';
  end if;
  perform 1 from public.resumes r where r.user_id = p_user_id and r.id = p_resume_id
    and r.archived_at is null and r.deletion_pending_at is null for share;
  if not found then
    raise exception 'Resume version unavailable' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('completed', 'partial', 'failed', 'awaiting_approval') then
    raise exception 'Invalid execution status' using errcode = '23514';
  end if;
  if jsonb_typeof(p_jobs) is distinct from 'array' or jsonb_array_length(p_jobs) > 20
    or octet_length(p_jobs::text) > 1048576 then raise exception 'Invalid job results' using errcode = '23514'; end if;

  -- Serialize the final active-version check and historical references with
  -- résumé replacement, archival, deletion, default selection, and searches.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('resume-library:' || p_user_id::text, 0));

  insert into public.agent_run_results (run_id, user_id, resume_id, status, request, usage, events)
    values (p_run_id, p_user_id, p_resume_id, p_status, p_request, p_usage, p_events);
  for v_candidate in select value from jsonb_array_elements(p_jobs) loop
    v_ranking := v_ranking + 1;
    v_resume_id := coalesce(nullif(v_candidate->'job'->>'resumeId', '')::uuid, p_resume_id);
    v_recommended_id := coalesce(nullif(v_candidate->'job'->>'recommendedResumeId', '')::uuid, v_resume_id);
    if jsonb_typeof(v_candidate->'job'->'resumeScores') is not null and
      (jsonb_typeof(v_candidate->'job'->'resumeScores') is distinct from 'array' or
       jsonb_array_length(v_candidate->'job'->'resumeScores') > 5 or
       octet_length((v_candidate->'job'->'resumeScores')::text) > 65536) then
      raise exception 'Per-job résumé comparison payload is invalid' using errcode = '23514';
    end if;
    perform 1 from public.resumes r where r.user_id = p_user_id and r.id = v_resume_id
      and r.archived_at is null and r.deletion_pending_at is null for share;
    if not found then
      raise exception 'Per-job résumé is unavailable or inactive' using errcode = '42501';
    end if;
    perform 1 from public.resumes r where r.user_id = p_user_id and r.id = v_recommended_id
      and r.archived_at is null and r.deletion_pending_at is null for share;
    if not found then
      raise exception 'Recommended per-job résumé is unavailable or inactive' using errcode = '42501';
    end if;
    if v_candidate->'job'->>'resumeSelectionMode' = 'automatic' and
      (jsonb_typeof(v_candidate->'job'->'resumeScores') is distinct from 'array' or
       jsonb_array_length(v_candidate->'job'->'resumeScores') < 1) then
      raise exception 'Automatic per-job résumé comparison is missing' using errcode = '23514';
    end if;
    if jsonb_typeof(v_candidate->'job'->'resumeScores') = 'array' then
      for v_score in select value from jsonb_array_elements(v_candidate->'job'->'resumeScores') loop
        v_resume_id := nullif(v_score->>'resumeId', '')::uuid;
        if v_resume_id is null then raise exception 'Résumé comparison is missing an owner-bound version' using errcode = '23514'; end if;
        perform 1 from public.resumes r where r.user_id = p_user_id and r.id = v_resume_id
          and r.archived_at is null and r.deletion_pending_at is null for share;
        if not found then raise exception 'Résumé comparison contains an unavailable or inactive version' using errcode = '42501'; end if;
      end loop;
    end if;
    if v_candidate->'job'->>'resumeSelectionMode' = 'automatic' and not exists (
      select 1 from jsonb_array_elements(v_candidate->'job'->'resumeScores') as score(value)
      where score.value->>'resumeId' = v_recommended_id::text
    ) then
      raise exception 'Recommended résumé is absent from its comparison set' using errcode = '23514';
    end if;
    insert into public.agent_run_jobs (
      user_id, run_id, job_id, resume_id, recommended_resume_id, resume_selection_mode, resume_scores, rank, fit_score, original_fit_score, eligibility_penalty,
      eligibility_penalties, eligibility_assessment, recommendation, reasons, gaps, uncertainties,
      assessment, verdict, draft_resume, draft_cover_letter
    ) values (
      p_user_id, p_run_id, (v_candidate->'job'->>'id')::uuid, v_resume_id, v_recommended_id,
      case when v_candidate->'job'->>'resumeSelectionMode' = 'automatic' then 'automatic' else 'manual' end,
      coalesce(v_candidate->'job'->'resumeScores', '[]'::jsonb), v_ranking,
      (v_candidate->'job'->>'fitScore')::integer,
      coalesce((v_candidate->'job'->>'originalFitScore')::integer, (v_candidate->'job'->>'fitScore')::integer),
      coalesce((v_candidate->'job'->>'eligibilityPenalty')::integer, 0),
      coalesce(v_candidate->'job'->'eligibilityPenalties', '[]'::jsonb),
      coalesce(v_candidate->'job'->'eligibilityAssessment', '{}'::jsonb), v_candidate->'job'->>'recommendation',
      array(select jsonb_array_elements_text(coalesce(v_candidate->'job'->'reasons', '[]'::jsonb))),
      array(select jsonb_array_elements_text(coalesce(v_candidate->'job'->'gaps', '[]'::jsonb))),
      array(select jsonb_array_elements_text(coalesce(v_candidate->'job'->'uncertainties', '[]'::jsonb))),
      v_candidate->'assessment'->>'assessment', v_candidate->'assessment'->>'verdict',
      v_candidate->'draft'->>'resume', v_candidate->'draft'->>'cover_letter'
    );
  end loop;
  update public.agent_runs set status = case when p_status = 'awaiting_approval' then 'completed' else p_status end,
    completed_at = clock_timestamp() where user_id = p_user_id and id = p_run_id and status = 'running';
  return jsonb_build_object('saved', true, 'run_id', p_run_id, 'job_count', v_ranking);
end;
$$;
revoke all on function public.persist_agent_result(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, jsonb)
  from public, anon, authenticated, authenticator, service_role;
grant execute on function public.persist_agent_result(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, jsonb) to service_role;
