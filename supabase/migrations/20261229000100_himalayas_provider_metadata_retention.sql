-- Himalayas listing content is never retained in the generic provider_metadata
-- column. Current Edge persistence already omits it; this database invariant
-- also covers historical rows and delayed or alternate write paths.
create function public.clear_himalayas_provider_metadata()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if lower(btrim(coalesce(new.source, ''))) = 'himalayas' then
    new.provider_metadata := '{}'::jsonb;
  elsif tg_op = 'UPDATE' then
    if lower(btrim(coalesce(old.source, ''))) = 'himalayas' then
      new.provider_metadata := '{}'::jsonb;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.clear_himalayas_provider_metadata() from public, anon, authenticated, authenticator, service_role;

create trigger jobs_clear_himalayas_provider_metadata
before insert or update on public.jobs
for each row execute function public.clear_himalayas_provider_metadata();

-- If any older or alternate writer left provider content here, remove only
-- this provider's generic metadata. Application and agent history columns,
-- links, approvals, attribution, other provider metadata, and tombstones are
-- intentionally untouched.
update public.jobs
set provider_metadata = '{}'::jsonb
where lower(btrim(source)) = 'himalayas'
  and provider_metadata is distinct from '{}'::jsonb;

comment on function public.clear_himalayas_provider_metadata() is
  'Prevents generic provider metadata from retaining or restoring Himalayas listing content.';
