-- Persistent, owner-scoped agent execution results.

alter table public.agent_runs
  add constraint agent_runs_user_id_id_key
  unique (user_id, id);

create table public.agent_run_results (
  run_id uuid primary key,
  user_id uuid not null,
  resume_id uuid not null,

  status text not null check (
    status in (
      'completed',
      'partial',
      'failed',
      'awaiting_approval'
    )
  ),

  request jsonb not null check (
    jsonb_typeof(request) = 'object'
  ),

  usage jsonb not null check (
    jsonb_typeof(usage) = 'object'
  ),

  events jsonb not null check (
    jsonb_typeof(events) = 'array'
  ),

  created_at timestamptz not null default clock_timestamp(),

  unique (user_id, run_id),

  foreign key (user_id, run_id)
    references public.agent_runs(user_id, id)
    on delete cascade,

  foreign key (user_id, resume_id)
    references public.resumes(user_id, id),

  check (jsonb_array_length(events) <= 30),
  check (octet_length(request::text) <= 16384),
  check (octet_length(usage::text) <= 4096),
  check (octet_length(events::text) <= 65536)
);

create table public.agent_run_jobs (
  user_id uuid not null,
  run_id uuid not null,
  job_id uuid not null,

  rank integer not null check (
    rank between 1 and 20
  ),

  fit_score integer not null check (
    fit_score between 0 and 100
  ),

  recommendation text not null check (
    recommendation in ('apply', 'maybe', 'skip')
  ),

  reasons text[] not null default '{}',
  gaps text[] not null default '{}',
  uncertainties text[] not null default '{}',

  assessment text,
  verdict text check (
    verdict in ('proceed', 'review', 'reject')
  ),

  draft_resume text,
  draft_cover_letter text,

  created_at timestamptz not null default clock_timestamp(),

  primary key (run_id, job_id),
  unique (run_id, rank),

  foreign key (user_id, run_id)
    references public.agent_run_results(user_id, run_id)
    on delete cascade,

  foreign key (user_id, job_id)
    references public.job_matches(user_id, job_id),

  check ((assessment is null) = (verdict is null)),
  check (length(assessment) <= 24000),

  check (
    (draft_resume is null) =
    (draft_cover_letter is null)
  ),

  check (length(draft_resume) <= 24000),
  check (length(draft_cover_letter) <= 12000),

  check (
    draft_resume is null or (
      recommendation = 'apply'
      and verdict is not distinct from 'proceed'
      and length(btrim(draft_resume)) > 0
      and length(btrim(draft_cover_letter)) > 0
    )
  )
);

create index agent_run_results_owner_idx
  on public.agent_run_results (
    user_id, created_at desc
  );

create index agent_run_results_resume_idx
  on public.agent_run_results (
    user_id, resume_id
  );

create index agent_run_jobs_owner_idx
  on public.agent_run_jobs (
    user_id, run_id, rank
  );

create index agent_run_jobs_match_idx
  on public.agent_run_jobs (
    user_id, job_id
  );

alter table public.agent_run_results
  enable row level security;

alter table public.agent_run_jobs
  enable row level security;

revoke all on
  public.agent_run_results,
  public.agent_run_jobs
from public, anon, authenticated;

grant select on
  public.agent_run_results,
  public.agent_run_jobs
to authenticated;

create policy agent_run_result_owner
  on public.agent_run_results
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy agent_run_job_owner
  on public.agent_run_jobs
  for select to authenticated
  using (user_id = (select auth.uid()));

-- Atomically persist an orchestration result.
-- Only the trusted backend may invoke this function.

create function public.persist_agent_result(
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
) from public, anon, authenticated;

grant execute on function public.persist_agent_result(
  uuid, uuid, uuid, text, jsonb, jsonb, jsonb, jsonb
) to service_role;
