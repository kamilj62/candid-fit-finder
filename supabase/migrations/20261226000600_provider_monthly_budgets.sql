-- Add a shared UTC calendar-month provider budget without rewriting job or user data.
alter table public.job_provider_controls
  add column requests_per_month integer not null default 1
    check (requests_per_month between 1 and 10000000);

alter table public.job_provider_request_budget
  add column month_window date not null default date_trunc('month', timezone('UTC', clock_timestamp()))::date,
  add column month_count integer not null default 0 check (month_count >= 0);

update public.job_provider_controls
set requests_per_minute = case when provider = 'adzuna' then 6 else requests_per_minute end,
    requests_per_day = case when provider = 'adzuna' then 40 else requests_per_day end,
    requests_per_month = case when provider = 'adzuna' then 1200 else requests_per_month end,
    updated_at = clock_timestamp();

create or replace function public.reserve_job_provider_request(p_user_id uuid, p_provider text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  control_row public.job_provider_controls;
  budget_row public.job_provider_request_budget;
  v_now timestamptz := clock_timestamp();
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

  select * into control_row
  from public.job_provider_controls
  where provider = p_provider;
  if not found then
    return jsonb_build_object('allowed', false, 'reason', 'disabled', 'retry_after', 0);
  end if;
  if not control_row.enabled then
    return jsonb_build_object('allowed', false, 'reason', 'disabled', 'retry_after', 0);
  end if;
  if control_row.permission_status not in ('legacy_active', 'verified') then
    return jsonb_build_object('allowed', false, 'reason', 'permission_required', 'retry_after', 0);
  end if;
  if control_row.cooldown_until is not null and control_row.cooldown_until > v_now then
    return jsonb_build_object(
      'allowed', false, 'reason', 'rate_limited',
      'retry_after', ceil(extract(epoch from control_row.cooldown_until - v_now))::integer
    );
  end if;

  v_minute_window := date_trunc('minute', v_now at time zone 'UTC') at time zone 'UTC';
  v_day_window := (v_now at time zone 'UTC')::date;
  v_month_window := date_trunc('month', v_now at time zone 'UTC')::date;

  insert into public.job_provider_request_budget (provider, minute_window, day_window, month_window)
  values (p_provider, v_minute_window, v_day_window, v_month_window)
  on conflict (provider) do nothing;

  -- One locked provider row serializes minute, day, and monthly reservations
  -- across every Edge Function instance.
  select * into budget_row
  from public.job_provider_request_budget
  where provider = p_provider
  for update;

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
  else
    v_budget_window := null;
    v_retry_seconds := 0;
  end if;

  if v_budget_window is not null then
    return jsonb_build_object(
      'allowed', false, 'reason', 'budget_exhausted', 'budget_window', v_budget_window,
      'retry_after', v_retry_seconds
    );
  end if;

  update public.job_provider_request_budget set
    minute_window = v_minute_window,
    minute_count = v_minute_count + 1,
    day_window = v_day_window,
    day_count = v_day_count + 1,
    month_window = v_month_window,
    month_count = v_month_count + 1,
    updated_at = v_now
  where provider = p_provider;

  return jsonb_build_object(
    'allowed', true, 'reason', null, 'retry_after', 0,
    'remaining_minute', control_row.requests_per_minute - v_minute_count - 1,
    'remaining_day', control_row.requests_per_day - v_day_count - 1,
    'remaining_month', control_row.requests_per_month - v_month_count - 1
  );
end;
$$;

revoke all on function public.reserve_job_provider_request(uuid, text) from public, anon, authenticated;
grant execute on function public.reserve_job_provider_request(uuid, text) to service_role;
