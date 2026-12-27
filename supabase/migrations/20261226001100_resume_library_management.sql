-- Additive résumé-library metadata. Original content and historical versions
-- remain immutable; only family labels/category and library state are mutable.
alter table public.resumes
  add column archived_at timestamptz,
  add column deletion_pending_at timestamptz,
  add column is_default boolean not null default false;

with latest as (
  select id, row_number() over (partition by user_id order by created_at desc, version desc, id) as position
  from public.resumes
)
update public.resumes r set is_default = true
from latest l where l.id = r.id and l.position = 1;

create unique index resumes_one_default_per_user_idx on public.resumes(user_id) where is_default;
create index resumes_active_family_idx on public.resumes(user_id, series_id, version desc)
  where archived_at is null and deletion_pending_at is null;

comment on column public.resumes.archived_at is 'Résumé family is retained for history but excluded from new selection.';
comment on column public.resumes.deletion_pending_at is 'Unreferenced résumé family is being safely removed from private Storage.';
comment on column public.resumes.is_default is 'User-selected default active résumé version.';

grant delete on storage.objects to authenticated;
create policy resume_file_delete on storage.objects for delete to authenticated using (
  bucket_id = 'resumes'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
  and owner_id = (select auth.uid()::text)
);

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
  -- Serialize owner-level library mutations before acquiring résumé row locks.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('resume-library:' || v_owner::text, 0));
  if p_object_path is not null and not exists (
    select 1 from storage.objects o where o.bucket_id = 'resumes' and o.name = p_object_path
      and o.owner_id = v_owner::text and (storage.foldername(o.name))[1] = v_owner::text
  ) then raise exception 'Original file is unavailable' using errcode = '42501'; end if;
  if p_object_path is not null and exists (select 1 from public.resumes r where r.object_path = p_object_path) then
    raise exception 'Original file is already linked to a retained résumé' using errcode = '23505';
  end if;

  if p_previous_id is not null then
    select r.series_id into v_series
    from public.resumes r where r.user_id = v_owner and r.id = p_previous_id
      and r.archived_at is null and r.deletion_pending_at is null for update;
    if not found then raise exception 'Active résumé version is unavailable' using errcode = '42501'; end if;
    perform 1 from public.resumes r where r.user_id = v_owner and r.series_id = v_series order by r.version for update;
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

create or replace function public.update_resume_family_metadata(p_resume_id uuid, p_label text, p_category text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare v_owner uuid := auth.uid(); v_series uuid;
begin
  if v_owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('resume-library:' || v_owner::text, 0));
  if p_label is null or length(btrim(p_label)) not between 1 and 120
    or p_category is null or length(btrim(p_category)) not between 1 and 80 then
    raise exception 'Invalid résumé name or category' using errcode = '23514';
  end if;
  select series_id into v_series from public.resumes where user_id = v_owner and id = p_resume_id
    and archived_at is null and deletion_pending_at is null for update;
  if not found then raise exception 'Active résumé is unavailable' using errcode = '42501'; end if;
  update public.resumes set label = btrim(p_label), category = btrim(p_category)
    where user_id = v_owner and series_id = v_series and archived_at is null and deletion_pending_at is null;
end;
$$;

create or replace function public.set_default_resume(p_resume_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare v_owner uuid := auth.uid();
begin
  if v_owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('resume-library:' || v_owner::text, 0));
  perform 1 from public.resumes where user_id = v_owner and id = p_resume_id
    and archived_at is null and deletion_pending_at is null for update;
  if not found then raise exception 'Active résumé is unavailable' using errcode = '42501'; end if;
  update public.resumes set is_default = false where user_id = v_owner and is_default;
  update public.resumes set is_default = true where user_id = v_owner and id = p_resume_id;
end;
$$;

create or replace function public.archive_resume_family(p_resume_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare v_owner uuid := auth.uid(); v_series uuid; v_was_default boolean;
begin
  if v_owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('resume-library:' || v_owner::text, 0));
  select series_id into v_series from public.resumes where user_id = v_owner and id = p_resume_id;
  if not found then raise exception 'Résumé is unavailable' using errcode = '42501'; end if;
  perform 1 from public.resumes where user_id = v_owner and series_id = v_series order by version for update;
  if exists (select 1 from public.resumes where user_id = v_owner and series_id = v_series and deletion_pending_at is not null) then
    raise exception 'Résumé deletion is already pending' using errcode = '40001';
  end if;
  select coalesce(bool_or(is_default), false) into v_was_default from public.resumes where user_id = v_owner and series_id = v_series;
  update public.resumes set archived_at = coalesce(archived_at, clock_timestamp()),
    is_default = false where user_id = v_owner and series_id = v_series;
  if v_was_default then
    update public.resumes set is_default = true where id = (
      select r.id from public.resumes r where r.user_id = v_owner and r.archived_at is null and r.deletion_pending_at is null
      order by r.created_at desc, r.version desc limit 1
    );
  end if;
end;
$$;

-- Referenced history is archived. Only fully unreferenced families enter the
-- storage-removal phase; finalization is a separate owner-checked transaction.
create or replace function public.begin_resume_family_delete(p_resume_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_owner uuid := auth.uid(); v_series uuid; v_was_default boolean; v_references bigint;
  v_files jsonb;
begin
  if v_owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('resume-library:' || v_owner::text, 0));
  select series_id into v_series from public.resumes where user_id = v_owner and id = p_resume_id;
  if not found then raise exception 'Résumé is unavailable' using errcode = '42501'; end if;
  perform 1 from public.resumes where user_id = v_owner and series_id = v_series order by version for update;
  select coalesce(bool_or(is_default), false) into v_was_default from public.resumes where user_id = v_owner and series_id = v_series;

  select count(*) into v_references from public.resumes r where r.user_id = v_owner and r.series_id = v_series
    and (exists (select 1 from public.job_matches m where m.user_id = v_owner and m.resume_id = r.id)
      or exists (select 1 from public.applications a where a.user_id = v_owner and (a.resume_id = r.id or a.approved_resume_id = r.id))
      or exists (select 1 from public.agent_run_results ar where ar.user_id = v_owner and ar.resume_id = r.id));

  if v_references > 0 then
    update public.resumes set archived_at = coalesce(archived_at, clock_timestamp()), deletion_pending_at = null,
      is_default = false where user_id = v_owner and series_id = v_series;
    if v_was_default then
      update public.resumes set is_default = true where id = (
        select r.id from public.resumes r where r.user_id = v_owner and r.archived_at is null and r.deletion_pending_at is null
        order by r.created_at desc, r.version desc limit 1
      );
    end if;
    return jsonb_build_object('action', 'archived', 'reference_count', v_references);
  end if;

  update public.resumes set archived_at = coalesce(archived_at, clock_timestamp()), deletion_pending_at = clock_timestamp(), is_default = false
    where user_id = v_owner and series_id = v_series;
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'object_path', r.object_path))
    filter (where r.object_path is not null and not exists (
      select 1 from public.resumes retained where retained.object_path = r.object_path and retained.id <> r.id
    )), '[]'::jsonb)
    into v_files from public.resumes r where r.user_id = v_owner and r.series_id = v_series;
  if v_was_default then
    update public.resumes set is_default = true where id = (
      select r.id from public.resumes r where r.user_id = v_owner and r.archived_at is null and r.deletion_pending_at is null
      order by r.created_at desc, r.version desc limit 1
    );
  end if;
  return jsonb_build_object('action', 'delete', 'files', v_files);
end;
$$;

create or replace function public.finalize_resume_family_delete(p_resume_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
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
      or exists (select 1 from public.job_matches m where m.user_id = v_owner and m.resume_id = r.id)
      or exists (select 1 from public.applications a where a.user_id = v_owner and (a.resume_id = r.id or a.approved_resume_id = r.id))
      or exists (select 1 from public.agent_run_results ar where ar.user_id = v_owner and ar.resume_id = r.id))) then
    raise exception 'Résumé family is referenced or not ready for deletion' using errcode = '23514';
  end if;
  if exists (select 1 from public.resumes r join storage.objects o
    on o.bucket_id = 'resumes' and o.name = r.object_path
    where r.user_id = v_owner and r.series_id = v_series and not exists (
      select 1 from public.resumes retained where retained.object_path = r.object_path
        and (retained.user_id <> v_owner or retained.series_id <> v_series)
    )) then
    raise exception 'Private résumé files must be removed before finalization' using errcode = '23514';
  end if;
  delete from public.resumes where user_id = v_owner and series_id = v_series;
  return true;
end;
$$;

-- Disallow creating new history links to archived/deleting versions while
-- leaving existing application references and approvals untouched.
create or replace function public.enforce_active_resume_reference()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_row jsonb := to_jsonb(new); v_old jsonb; v_resume uuid; v_approved uuid;
begin
  if tg_op = 'UPDATE' then v_old := to_jsonb(old); end if;
  v_resume := nullif(v_row->>'resume_id', '')::uuid;
  if v_resume is not null and (tg_op = 'INSERT' or v_resume is distinct from nullif(v_old->>'resume_id', '')::uuid) then
    perform 1 from public.resumes r where r.id = v_resume and r.user_id = (v_row->>'user_id')::uuid
      and r.archived_at is null and r.deletion_pending_at is null for share;
    if not found then raise exception 'Active résumé version required' using errcode = '42501'; end if;
  end if;
  v_approved := nullif(v_row->>'approved_resume_id', '')::uuid;
  if v_approved is not null and (tg_op = 'INSERT' or v_approved is distinct from nullif(v_old->>'approved_resume_id', '')::uuid) then
    perform 1 from public.resumes r where r.id = v_approved and r.user_id = (v_row->>'user_id')::uuid
      and r.archived_at is null and r.deletion_pending_at is null for share;
    if not found then raise exception 'Active approved résumé version required' using errcode = '42501'; end if;
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_active_resume_reference() from public, anon, authenticated, service_role;
create trigger job_match_active_resume before insert or update of resume_id on public.job_matches
  for each row execute function public.enforce_active_resume_reference();
create trigger application_active_resume before insert or update of resume_id, approved_resume_id on public.applications
  for each row execute function public.enforce_active_resume_reference();
create trigger agent_result_active_resume before insert or update of resume_id on public.agent_run_results
  for each row execute function public.enforce_active_resume_reference();

revoke all on function public.update_resume_family_metadata(uuid, text, text), public.set_default_resume(uuid),
  public.archive_resume_family(uuid), public.begin_resume_family_delete(uuid), public.finalize_resume_family_delete(uuid)
from public, anon, service_role;
grant execute on function public.update_resume_family_metadata(uuid, text, text), public.set_default_resume(uuid),
  public.archive_resume_family(uuid), public.begin_resume_family_delete(uuid), public.finalize_resume_family_delete(uuid)
to authenticated;
