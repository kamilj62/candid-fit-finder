-- JSearch is an opt-in, multi-publisher source. Provider authorization alone
-- is insufficient: each original publisher must have its own reviewed basis.
alter table public.job_provider_controls
  drop constraint job_provider_controls_provider_check;
alter table public.job_provider_controls
  add constraint job_provider_controls_provider_check
  check (provider in ('adzuna', 'jobicy', 'himalayas', 'greenhouse', 'lever', 'ashby', 'usajobs', 'jsearch')),
  add column subscription_expires_at timestamptz check (isfinite(subscription_expires_at)),
  add column cache_retention_seconds integer not null default 86400
    check (cache_retention_seconds between 60 and 604800);

insert into public.job_provider_controls (
  provider, enabled, permission_status, requests_per_minute, requests_per_day,
  requests_per_month, minimum_refresh_interval_seconds, failed_refresh_backoff_seconds,
  subscription_expires_at, cache_retention_seconds
) values ('jsearch', false, 'review_required', 5, 50, 1500, 21600, 300, null, 86400);

-- Verified account periods are populated by an operator after confirming the
-- reset instant and remaining allowance. Calendar rollovers never create one.
create table public.jsearch_quota_windows (
  quota_window tstzrange primary key,
  request_limit integer not null check (request_limit between 1 and 1500),
  reserved_count integer not null default 0 check (reserved_count between 0 and request_limit),
  check (not isempty(quota_window) and lower_inc(quota_window) and not upper_inc(quota_window)
    and not lower_inf(quota_window) and not upper_inf(quota_window)
    and isfinite(lower(quota_window)) and isfinite(upper(quota_window))),
  exclude using gist (quota_window with &&)
);
alter table public.jsearch_quota_windows enable row level security;
revoke all on public.jsearch_quota_windows from public, anon, authenticated, authenticator, service_role;

alter table public.job_provider_controls add constraint jsearch_internal_safeguards check (
  provider <> 'jsearch' or (requests_per_minute <= 5 and requests_per_day <= 50
    and requests_per_month <= 1500 and minimum_refresh_interval_seconds >= 21600
    and cache_retention_seconds <= 86400)
);

create table public.job_provider_source_controls (
  provider text not null references public.job_provider_controls(provider) on delete cascade,
  source_key text not null check (source_key = lower(btrim(source_key)) and length(source_key) between 1 and 120),
  display_name text not null check (length(btrim(display_name)) between 1 and 120),
  permission_status text not null check (permission_status in ('review_required', 'verified', 'blocked')) default 'review_required',
  permission_basis text,
  permission_expires_at timestamptz check (isfinite(permission_expires_at)),
  max_cache_retention_seconds integer not null default 3600 check (max_cache_retention_seconds between 60 and 604800),
  reviewed_at timestamptz,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (provider, source_key),
  check (permission_status <> 'verified' or (permission_basis is not null and length(btrim(permission_basis)) between 1 and 1000
    and permission_expires_at is not null and reviewed_at is not null))
);
alter table public.job_provider_source_controls enable row level security;
revoke all on public.job_provider_source_controls from public, anon, authenticated;
grant select, insert, update, delete on public.job_provider_source_controls to service_role;

alter table public.job_provider_query_cache add column cache_expires_at timestamptz;
alter table public.jobs add column provider_permission_expires_at timestamptz;
create index jobs_jsearch_permission_expiry_idx on public.jobs (provider_permission_expires_at, id)
  where lower(source) = 'jsearch' and provider_redacted_at is null;

create function public.authorize_job_provider_sources(p_user_id uuid, p_provider text, p_source_keys text[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_result jsonb;
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  if p_provider is distinct from 'jsearch' or p_source_keys is null or cardinality(p_source_keys) > 100 or
     exists (select 1 from unnest(p_source_keys) as input(source_key)
       where source_key is null or length(source_key) > 120 or source_key <> lower(btrim(source_key))) then
    raise exception 'Invalid provider source authorization query' using errcode = '22023';
  end if;
  if not exists (select 1 from public.job_provider_controls c
    where c.provider = p_provider and c.enabled and c.permission_status = 'verified'
      and c.subscription_expires_at > v_now) then
    return '[]'::jsonb;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'source_key', s.source_key,
      'display_name', s.display_name,
      'cache_ttl_seconds', least(s.max_cache_retention_seconds, c.cache_retention_seconds,
        floor(extract(epoch from least(s.permission_expires_at, c.subscription_expires_at) - v_now)))::integer
    ) order by s.source_key), '[]'::jsonb)
  into v_result
  from public.job_provider_source_controls s
  join public.job_provider_controls c on c.provider = s.provider
  where s.provider = p_provider and s.source_key = any(p_source_keys)
    and s.permission_status = 'verified' and s.permission_expires_at > v_now
    and s.permission_basis is not null and c.enabled and c.permission_status = 'verified'
    and c.subscription_expires_at > v_now + interval '60 seconds'
    and s.permission_expires_at > v_now + interval '60 seconds';
  return v_result;
end;
$$;
revoke all on function public.authorize_job_provider_sources(uuid, text, text[]) from public, anon, authenticated, authenticator;
grant execute on function public.authorize_job_provider_sources(uuid, text, text[]) to service_role;

create function public.is_jsearch_source_current(p_source_key text)
returns boolean language sql volatile security definer set search_path = '' as $$
  select exists (select 1 from public.job_provider_controls c
    join public.job_provider_source_controls s on s.provider = c.provider
    where c.provider = 'jsearch' and c.enabled and c.permission_status = 'verified'
      and c.subscription_expires_at > clock_timestamp()
      and s.source_key = p_source_key and s.permission_status = 'verified'
      and s.permission_expires_at > clock_timestamp() and s.permission_basis is not null)
$$;
revoke all on function public.is_jsearch_source_current(text) from public, anon;
grant execute on function public.is_jsearch_source_current(text) to authenticated, service_role;

create or replace function public.reserve_job_provider_request(p_user_id uuid, p_provider text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  control_row public.job_provider_controls;
  budget_row public.job_provider_request_budget;
  v_now timestamptz := clock_timestamp();
  v_quota public.jsearch_quota_windows;
  v_minute_window timestamptz;
  v_day_window date;
  v_month_window date;
  v_minute_count integer;
  v_day_count integer;
  v_month_count integer;
  v_retry_seconds integer;
  v_budget_window text;
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  select * into control_row from public.job_provider_controls where provider = p_provider for share;
  if not found or not control_row.enabled then return jsonb_build_object('allowed', false, 'reason', 'disabled', 'retry_after', 0); end if;
  if control_row.permission_status not in ('legacy_active', 'verified') then
    return jsonb_build_object('allowed', false, 'reason', 'permission_required', 'retry_after', 0);
  end if;
  if control_row.cooldown_until is not null and control_row.cooldown_until > v_now then
    return jsonb_build_object('allowed', false, 'reason', 'rate_limited',
      'retry_after', ceil(extract(epoch from control_row.cooldown_until - v_now))::integer);
  end if;
  insert into public.job_provider_request_budget (provider, minute_window, day_window, month_window)
  values (p_provider, date_trunc('minute', v_now at time zone 'UTC') at time zone 'UTC',
    (v_now at time zone 'UTC')::date, date_trunc('month', v_now at time zone 'UTC')::date)
  on conflict (provider) do nothing;
  select * into budget_row from public.job_provider_request_budget where provider = p_provider for update;
  if p_provider = 'jsearch' then
    v_now := clock_timestamp();
    if control_row.permission_status <> 'verified' or control_row.subscription_expires_at is null
      or control_row.subscription_expires_at <= v_now + interval '60 seconds'
      or not exists (select 1 from public.job_provider_source_controls s
        where s.provider = 'jsearch' and s.permission_status = 'verified'
          and s.permission_expires_at > v_now + interval '60 seconds' and s.permission_basis is not null) then
      return jsonb_build_object('allowed', false, 'reason', 'permission_required', 'retry_after', 0);
    end if;
    select * into v_quota from public.jsearch_quota_windows
      where quota_window @> v_now and upper(quota_window) > v_now + interval '60 seconds' for update;
    if not found then
      return jsonb_build_object('allowed', false, 'reason', 'permission_required', 'retry_after', 0);
    end if;
    if v_quota.reserved_count >= v_quota.request_limit then
      return jsonb_build_object('allowed', false, 'reason', 'budget_exhausted', 'budget_window', 'provider_cycle',
        'retry_after', greatest(1, least(86400, ceil(extract(epoch from upper(v_quota.quota_window) - v_now))))::integer);
    end if;
  end if;
  v_minute_window := date_trunc('minute', v_now at time zone 'UTC') at time zone 'UTC';
  v_day_window := (v_now at time zone 'UTC')::date;
  v_month_window := date_trunc('month', v_now at time zone 'UTC')::date;
  v_minute_count := case when budget_row.minute_window = v_minute_window then budget_row.minute_count else 0 end;
  v_day_count := case when budget_row.day_window = v_day_window then budget_row.day_count else 0 end;
  v_month_count := case when budget_row.month_window = v_month_window then budget_row.month_count else 0 end;
  if v_minute_count >= control_row.requests_per_minute then
    v_budget_window := 'minute';
    v_retry_seconds := greatest(1, ceil(extract(epoch from (v_minute_window + interval '1 minute') - v_now))::integer);
  elsif v_day_count >= control_row.requests_per_day then
    v_budget_window := 'day';
    v_retry_seconds := greatest(1, ceil(extract(epoch from (((v_day_window + 1)::timestamp) at time zone 'UTC') - v_now))::integer);
  elsif v_month_count >= control_row.requests_per_month then
    v_budget_window := 'month';
    v_retry_seconds := greatest(1, ceil(extract(epoch from (((v_month_window + interval '1 month')::date)::timestamp at time zone 'UTC') - v_now))::integer);
  else v_budget_window := null; v_retry_seconds := 0;
  end if;
  if v_budget_window is not null then return jsonb_build_object('allowed', false, 'reason', 'budget_exhausted', 'budget_window', v_budget_window, 'retry_after', v_retry_seconds); end if;
  update public.job_provider_request_budget set minute_window = v_minute_window, minute_count = v_minute_count + 1,
    day_window = v_day_window, day_count = v_day_count + 1, month_window = v_month_window, month_count = v_month_count + 1,
    updated_at = v_now where provider = p_provider;
  if p_provider = 'jsearch' then
    update public.jsearch_quota_windows set reserved_count = reserved_count + 1
      where quota_window = v_quota.quota_window;
    return jsonb_build_object('allowed', true, 'reason', null, 'retry_after', 0,
      'request_before_ms', floor(extract(epoch from v_now + interval '30 seconds') * 1000)::bigint);
  end if;
  return jsonb_build_object('allowed', true, 'reason', null, 'retry_after', 0,
    'remaining_minute', control_row.requests_per_minute - v_minute_count - 1,
    'remaining_day', control_row.requests_per_day - v_day_count - 1,
    'remaining_month', control_row.requests_per_month - v_month_count - 1);
end;
$$;
revoke all on function public.reserve_job_provider_request(uuid, text) from public, anon, authenticated;
grant execute on function public.reserve_job_provider_request(uuid, text) to service_role;

create function public.require_jsearch_source_permission()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_source_key text;
  v_source public.job_provider_source_controls;
  v_subscription_expiry timestamptz;
begin
  if lower(new.source) <> 'jsearch' then
    new.provider_permission_expires_at := null;
    return new;
  end if;
  if tg_op = 'UPDATE' and new.provider_redacted_at is not null then
    return new;
  end if;
  v_source_key := new.provider_metadata->>'jsearchPublisherKey';
  select c.subscription_expires_at into v_subscription_expiry from public.job_provider_controls c
    where c.provider = 'jsearch' and c.enabled and c.permission_status = 'verified'
      and c.subscription_expires_at > v_now for share;
  if not found or v_source_key is null then
    raise exception 'JSearch source is not currently authorized' using errcode = '23514';
  end if;
  select * into v_source from public.job_provider_source_controls s
    where s.provider = 'jsearch' and s.source_key = v_source_key and s.permission_status = 'verified'
      and s.permission_expires_at > v_now and s.permission_basis is not null for share;
  if not found then raise exception 'JSearch publisher is not currently authorized' using errcode = '23514'; end if;
  new.source_attribution := 'JSearch via ' || v_source.display_name;
  new.provider_permission_expires_at := least(v_subscription_expiry, v_source.permission_expires_at);
  return new;
end;
$$;
revoke all on function public.require_jsearch_source_permission() from public, anon, authenticated, authenticator, service_role;
create trigger jobs_require_jsearch_source_permission
before insert or update on public.jobs for each row execute function public.require_jsearch_source_permission();

drop policy job_visible_through_match on public.jobs;
create policy job_visible_through_match on public.jobs for select to authenticated using (
  exists (select 1 from public.job_matches m where m.job_id = jobs.id and m.user_id = (select auth.uid()))
  and (lower(source) <> 'jsearch' or provider_redacted_at is not null or
    (provider_permission_expires_at > clock_timestamp() and public.is_jsearch_source_current(provider_metadata->>'jsearchPublisherKey')))
);

-- Saved drafts and submitted history can still be tracked. New preparation
-- and newly persisted agent content require a current listing at commit.
create function public.require_jsearch_preparation_permission()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_job public.jobs;
begin
  if tg_table_name = 'applications' and tg_op = 'UPDATE' then
    if old.draft_resume is not distinct from new.draft_resume
      and old.draft_cover_letter is not distinct from new.draft_cover_letter
      and (new.status not in ('preparing', 'ready_for_review', 'approved') or (
        old.status is not distinct from new.status and old.job_id is not distinct from new.job_id
        and old.resume_id is not distinct from new.resume_id
      )) then return null; end if;
  elsif tg_table_name = 'agent_run_jobs' and tg_op = 'UPDATE' then
    if new.provider_listing_redacted_at is not null then return null; end if;
  end if;
  select * into v_job from public.jobs where id = new.job_id and lower(source) = 'jsearch' for share;
  if found and (v_job.provider_redacted_at is not null or v_job.provider_permission_expires_at is null
    or v_job.provider_permission_expires_at <= clock_timestamp()
    or not public.is_jsearch_source_current(v_job.provider_metadata->>'jsearchPublisherKey')) then
    raise exception 'JSearch listing is no longer authorized for preparation' using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke all on function public.require_jsearch_preparation_permission()
  from public, anon, authenticated, authenticator, service_role;

create constraint trigger applications_jsearch_permission_at_commit
after insert or update on public.applications
deferrable initially deferred
for each row execute function public.require_jsearch_preparation_permission();

create constraint trigger agent_run_jobs_jsearch_permission_at_commit
after insert or update on public.agent_run_jobs
deferrable initially deferred
for each row execute function public.require_jsearch_preparation_permission();

-- Snapshot reads are subscription gated and publisher-filtered even when a
-- source authorization is revoked before its scheduled cleanup runs.
create or replace function public.claim_job_provider_snapshot(p_user_id uuid, p_provider text, p_cache_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_control public.job_provider_controls;
  v_cache public.job_provider_query_cache;
  v_lease_id uuid := gen_random_uuid();
  v_filtered_records jsonb;
begin
  if p_user_id is null then raise exception 'Authenticated caller required' using errcode = '42501'; end if;
  if p_provider is null or p_cache_key is null or p_cache_key !~ '^[a-f0-9]{64}$' then raise exception 'Invalid provider cache key' using errcode = '22023'; end if;
  if p_provider = 'jsearch' then perform pg_catalog.pg_advisory_xact_lock(4417094, 14); end if;
  select * into v_control from public.job_provider_controls where provider = p_provider for share;
  if not found or not v_control.enabled then return jsonb_build_object('allowed', false, 'reason', 'disabled', 'retry_after', 0); end if;
  if v_control.permission_status <> 'verified' then return jsonb_build_object('allowed', false, 'reason', 'permission_required', 'retry_after', 0); end if;
  if p_provider = 'jsearch' and (v_control.subscription_expires_at is null or v_control.subscription_expires_at <= v_now) then
    return jsonb_build_object('allowed', false, 'reason', 'permission_required', 'retry_after', 0);
  end if;
  if p_provider = 'jsearch' and not exists (select 1 from public.job_provider_source_controls s
    where s.provider = 'jsearch' and s.permission_status = 'verified' and s.permission_expires_at > v_now
      and s.permission_basis is not null) then
    return jsonb_build_object('allowed', false, 'reason', 'permission_required', 'retry_after', 0);
  end if;
  if v_control.cooldown_until is not null and v_control.cooldown_until > v_now then
    return jsonb_build_object('allowed', false, 'reason', 'rate_limited', 'retry_after', ceil(extract(epoch from v_control.cooldown_until - v_now))::integer);
  end if;
  if p_provider = 'himalayas' then perform public.redact_himalayas_listing_content('{}'::text[], v_now); end if;
  insert into public.job_provider_query_cache(provider, cache_key) values (p_provider, p_cache_key) on conflict (provider, cache_key) do nothing;
  select * into v_cache from public.job_provider_query_cache where provider = p_provider and cache_key = p_cache_key for update;
  if p_provider = 'jsearch' then
    v_now := clock_timestamp();
    perform 1 from public.job_provider_source_controls s where s.provider = p_provider
      and s.source_key = any(array(select e.value->'providerMetadata'->>'jsearchPublisherKey'
        from jsonb_array_elements(v_cache.records) as e(value)))
      and s.permission_status = 'verified' and s.permission_expires_at > v_now for share;
    select coalesce(jsonb_agg(e.value order by e.ordinality), '[]'::jsonb) into v_filtered_records
    from jsonb_array_elements(v_cache.records) with ordinality as e(value, ordinality)
    where exists (select 1 from public.job_provider_source_controls s where s.provider = p_provider
      and s.source_key = e.value->'providerMetadata'->>'jsearchPublisherKey'
      and s.permission_status = 'verified' and s.permission_expires_at > v_now and s.permission_basis is not null);
    if v_cache.cache_expires_at is null or v_cache.cache_expires_at <= v_now
      or v_control.subscription_expires_at <= v_now then
      v_filtered_records := '[]'::jsonb;
    end if;
  else v_filtered_records := v_cache.records;
  end if;
  if v_cache.refreshed_at is not null and v_cache.refreshed_at + make_interval(secs => v_control.minimum_refresh_interval_seconds) > v_now then
    return jsonb_build_object('allowed', true, 'action', 'fresh', 'records', v_filtered_records, 'refreshed_at', v_cache.refreshed_at);
  end if;
  if v_cache.refresh_lease_until is not null and v_cache.refresh_lease_until > v_now then
    return jsonb_build_object('allowed', true, 'action', 'refreshing', 'records', v_filtered_records, 'refreshed_at', v_cache.refreshed_at);
  end if;
  if v_cache.retry_after_at is not null and v_cache.retry_after_at > v_now then
    if jsonb_array_length(v_filtered_records) > 0 then
      return jsonb_build_object('allowed', true, 'action', 'stale', 'records', v_filtered_records,
        'refreshed_at', v_cache.refreshed_at, 'retry_after', ceil(extract(epoch from v_cache.retry_after_at - v_now))::integer);
    end if;
    return jsonb_build_object('allowed', false, 'reason', 'rate_limited', 'retry_after', ceil(extract(epoch from v_cache.retry_after_at - v_now))::integer);
  end if;
  update public.job_provider_query_cache set refresh_lease_until = v_now + interval '2 minutes', refresh_lease_id = v_lease_id,
    retry_after_at = null, updated_at = v_now where provider = p_provider and cache_key = p_cache_key;
  return jsonb_build_object('allowed', true, 'action', 'refresh', 'records', v_filtered_records,
    'refreshed_at', v_cache.refreshed_at, 'lease_id', v_lease_id);
end;
$$;

create function public.filter_jsearch_snapshot_before_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_control public.job_provider_controls;
  v_ttl integer;
  v_records jsonb;
begin
  if new.provider <> 'jsearch' then return new; end if;
  if tg_op = 'UPDATE' and new.refreshed_at is not distinct from old.refreshed_at then
    -- Lease/backoff writes must never extend the retention of old content.
    return new;
  end if;
  select * into v_control from public.job_provider_controls c where c.provider = 'jsearch' and c.enabled
    and c.permission_status = 'verified' and c.subscription_expires_at > v_now for share;
  if new.records = '[]'::jsonb and new.refreshed_at is null then return new; end if;
  if not found then raise exception 'JSearch subscription or provider authorization expired' using errcode = '23514'; end if;
  if new.records = '[]'::jsonb then
    new.cache_expires_at := null;
    return new;
  end if;
  perform 1 from public.job_provider_source_controls s where s.provider = 'jsearch'
    and s.source_key = any(array(select e.value->'providerMetadata'->>'jsearchPublisherKey' from jsonb_array_elements(new.records) as e(value)))
    and s.permission_status = 'verified' and s.permission_expires_at > v_now and s.permission_basis is not null for share;
  select coalesce(min(least(s.max_cache_retention_seconds, v_control.cache_retention_seconds,
      floor(extract(epoch from least(s.permission_expires_at, v_control.subscription_expires_at) - v_now))))::integer,
      v_control.cache_retention_seconds)
    into v_ttl
  from jsonb_array_elements(new.records) as e(value)
  join public.job_provider_source_controls s on s.provider = 'jsearch'
    and s.source_key = e.value->'providerMetadata'->>'jsearchPublisherKey'
  where s.permission_status = 'verified' and s.permission_expires_at > v_now and s.permission_basis is not null;
  select coalesce(jsonb_agg(e.value order by e.ordinality), '[]'::jsonb) into v_records
  from jsonb_array_elements(new.records) with ordinality as e(value, ordinality)
  where exists (select 1 from public.job_provider_source_controls s where s.provider = 'jsearch'
    and s.source_key = e.value->'providerMetadata'->>'jsearchPublisherKey'
    and s.permission_status = 'verified' and s.permission_expires_at > v_now and s.permission_basis is not null);
  new.records := v_records;
  new.cache_expires_at := least(v_now + make_interval(secs => v_ttl), v_control.subscription_expires_at);
  return new;
end;
$$;
revoke all on function public.filter_jsearch_snapshot_before_write() from public, anon, authenticated, authenticator, service_role;
create trigger job_provider_query_cache_filter_jsearch
before insert or update on public.job_provider_query_cache
for each row execute function public.filter_jsearch_snapshot_before_write();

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
  if p_provider = 'jsearch' then
    perform pg_catalog.pg_advisory_xact_lock(4417094, 14);
    v_now := clock_timestamp();
  end if;
  update public.job_provider_query_cache set records = v_records, refreshed_at = v_now,
    refresh_lease_until = null, refresh_lease_id = null, retry_after_at = null, updated_at = v_now
  where provider = p_provider and cache_key = p_cache_key and refresh_lease_id = p_lease_id and refresh_lease_until > v_now
  returning records into v_records;
  if not found then raise exception 'Provider snapshot lease expired' using errcode = '55000'; end if;
  return v_records;
end;
$$;

create function public.redact_jsearch_expired_content(p_as_of timestamptz default clock_timestamp())
returns integer language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  if p_as_of is null then raise exception 'Invalid JSearch retention time' using errcode = '22023'; end if;
  -- Serialize with search/match persistence before taking any job locks.
  perform pg_catalog.pg_advisory_xact_lock(4417094, 12);
  perform pg_catalog.pg_advisory_xact_lock(4417094, 14);
  update public.jobs set external_id = 'redacted-' || id::text,
    title = 'Listing details removed', company = 'Listing details removed', location = 'Location unavailable',
    description = '', url = null, application_url = null, source_url = null, salary_min = null, salary_max = null,
    salary_currency = null, salary_period = null, category = null, source_attribution = 'JSearch', provider_metadata = '{}'::jsonb,
    provider_redacted_at = p_as_of, updated_at = p_as_of
  where lower(source) = 'jsearch' and provider_redacted_at is null
    and (provider_permission_expires_at is null or provider_permission_expires_at <= p_as_of
      or not public.is_jsearch_source_current(provider_metadata->>'jsearchPublisherKey'));
  get diagnostics v_count = row_count;
  update public.job_provider_query_cache set records = '[]'::jsonb, cache_expires_at = null, updated_at = p_as_of
    where provider = 'jsearch' and records <> '[]'::jsonb
      and (cache_expires_at is null or cache_expires_at <= p_as_of or exists (
      select 1 from jsonb_array_elements(records) as e(value)
      where not public.is_jsearch_source_current(e.value->'providerMetadata'->>'jsearchPublisherKey')));
  update public.job_matches m set fit_score = 0, original_fit_score = 0, eligibility_penalty = 0,
    eligibility_penalties = '[]'::jsonb, eligibility_assessment = '{}'::jsonb,
    recommendation = 'maybe', reasons = '{}', gaps = '{}', required_skills = '{}',
    preferred_skills = '{}', uncertainties = '{}', updated_at = p_as_of
  from public.jobs j where j.id = m.job_id and lower(j.source) = 'jsearch' and j.provider_redacted_at = p_as_of;
  update public.agent_run_jobs arj set fit_score = 0, original_fit_score = 0, eligibility_penalty = 0,
    eligibility_penalties = '[]'::jsonb, eligibility_assessment = '{}'::jsonb,
    recommendation = 'maybe', reasons = '{}', gaps = '{}', uncertainties = '{}', resume_scores = '[]'::jsonb,
    assessment = case when arj.draft_resume is null then null else 'Listing details are no longer available; the existing user draft is retained for history.' end,
    verdict = case when arj.draft_resume is null then null else 'review' end,
    provider_listing_redacted_at = p_as_of
  from public.jobs j where j.id = arj.job_id and lower(j.source) = 'jsearch' and j.provider_redacted_at = p_as_of;
  delete from public.job_match_resume_scores s using public.jobs j
    where j.id = s.job_id and lower(j.source) = 'jsearch' and j.provider_redacted_at = p_as_of;
  return v_count;
end;
$$;
revoke all on function public.redact_jsearch_expired_content(timestamptz) from public, anon, authenticated, authenticator, service_role;

select cron.unschedule(jobid) from cron.job where jobname = 'candid-fit-finder-jsearch-retention';
select cron.schedule('candid-fit-finder-jsearch-retention', '*/5 * * * *',
  $cron$select public.redact_jsearch_expired_content(clock_timestamp());$cron$);
