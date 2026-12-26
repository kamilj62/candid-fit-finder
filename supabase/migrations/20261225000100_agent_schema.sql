create type public.experience_level as enum ('entry', 'mid', 'senior');
create type public.search_mode as enum ('remote', 'nearby', 'both');
create type public.job_match_status as enum ('discovered', 'saved', 'dismissed');
create type public.application_status as enum (
  'discovered', 'shortlisted', 'preparing', 'ready_for_review', 'approved',
  'submitted', 'interview', 'rejected', 'offer', 'withdrawn'
);

create table public.candidate_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  contact_email text not null default '',
  phone text not null default '',
  education jsonb not null default '[]' check (jsonb_typeof(education) = 'array'),
  employment jsonb not null default '[]' check (jsonb_typeof(employment) = 'array'),
  technical_skills text[] not null default '{}',
  portfolio_url text not null default '',
  github_url text not null default '',
  linkedin_url text not null default '',
  preferred_titles text[] not null default '{}',
  experience_level public.experience_level,
  preferred_location text not null default '',
  search_mode public.search_mode not null default 'both',
  minimum_salary integer check (minimum_salary >= 0),
  maximum_salary integer check (maximum_salary >= 0),
  salary_currency text not null default 'USD' check (salary_currency ~ '^[A-Z]{3}$'),
  work_authorization text not null default '',
  max_commute_minutes integer check (max_commute_minutes between 1 and 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (minimum_salary is null or maximum_salary is null or minimum_salary <= maximum_salary)
);

create table public.resumes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  series_id uuid not null default gen_random_uuid(),
  version integer not null check (version > 0),
  label text not null check (length(btrim(label)) between 1 and 120),
  category text not null check (length(btrim(category)) between 1 and 80),
  resume_text text not null default '' check (length(resume_text) <= 20000),
  object_path text unique,
  original_filename text check (length(original_filename) between 1 and 255),
  created_at timestamptz not null default now(),
  unique (user_id, id),
  unique (user_id, series_id, version),
  check (resume_text ~ '[^[:space:]]' or object_path is not null),
  check ((object_path is null) = (original_filename is null))
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  external_id text not null check (length(external_id) between 1 and 200),
  title text not null,
  company text not null,
  location text not null,
  description text not null,
  url text not null,
  workplace text not null check (workplace in ('remote', 'hybrid', 'onsite', 'unknown')),
  posted_at timestamptz,
  salary_min numeric,
  salary_max numeric,
  category text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, external_id)
);

create table public.job_matches (
  user_id uuid not null references auth.users(id) on delete cascade,
  job_id uuid not null references public.jobs(id),
  resume_id uuid,
  status public.job_match_status not null default 'discovered',
  fit_score integer not null check (fit_score between 0 and 100),
  recommendation text not null check (recommendation in ('apply', 'maybe', 'skip')),
  reasons text[] not null,
  gaps text[] not null,
  required_skills text[] not null default '{}',
  preferred_skills text[] not null default '{}',
  uncertainties text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, job_id),
  foreign key (user_id, resume_id) references public.resumes(user_id, id)
);
create index job_matches_user_status_idx on public.job_matches (user_id, status, updated_at desc);
create index job_matches_job_id_idx on public.job_matches (job_id);
create index job_matches_resume_id_idx on public.job_matches (user_id, resume_id);

create table public.applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  job_id uuid not null,
  resume_id uuid not null,
  status public.application_status not null default 'discovered',
  draft_resume text not null default '',
  draft_cover_letter text not null default '',
  draft_version integer not null default 0 check (draft_version >= 0),
  revision integer not null default 1 check (revision > 0),
  approved_at timestamptz,
  approved_resume_id uuid,
  approved_draft_version integer,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id),
  unique (user_id, job_id),
  foreign key (user_id, job_id) references public.job_matches(user_id, job_id),
  foreign key (user_id, resume_id) references public.resumes(user_id, id),
  foreign key (user_id, approved_resume_id) references public.resumes(user_id, id),
  check (length(draft_resume) <= 24000 and length(draft_cover_letter) <= 12000),
  check (
    (approved_at is null and approved_resume_id is null and approved_draft_version is null)
    or
    (approved_at is not null and approved_resume_id is not null and approved_draft_version is not null
      and approved_resume_id = resume_id and approved_draft_version = draft_version)
  ),
  check (status <> 'approved' or approved_at is not null),
  check (status not in ('submitted', 'interview', 'rejected', 'offer') or submitted_at is not null),
  check (submitted_at is null or approved_at is not null)
);
create index applications_user_status_idx on public.applications (user_id, status, updated_at desc);
create index applications_resume_idx on public.applications (user_id, resume_id);
create index applications_approved_resume_idx on public.applications (user_id, approved_resume_id);

create table public.application_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  application_id uuid not null,
  kind text not null check (kind in ('created', 'status_changed', 'draft_saved', 'approval_invalidated')),
  from_status public.application_status,
  to_status public.application_status not null,
  revision integer not null,
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (user_id, application_id) references public.applications(user_id, id) on delete cascade
);
create index application_events_history_idx on public.application_events (user_id, application_id, revision, created_at);

create table public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  operation text not null check (operation in ('search-jobs', 'assess-fit', 'tailor-application')),
  status text not null default 'running' check (status in ('running', 'completed', 'partial', 'failed')),
  created_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  check ((status = 'running') = (completed_at is null))
);
create index agent_runs_quota_idx on public.agent_runs (user_id, operation, created_at desc);

create function public.set_agent_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function public.set_agent_updated_at() from public, anon, authenticated;

create trigger candidate_profiles_updated before update on public.candidate_profiles
for each row execute function public.set_agent_updated_at();
create trigger jobs_updated before update on public.jobs
for each row execute function public.set_agent_updated_at();
create trigger job_matches_updated before update on public.job_matches
for each row execute function public.set_agent_updated_at();
create trigger applications_updated before update on public.applications
for each row execute function public.set_agent_updated_at();

alter table public.candidate_profiles enable row level security;
alter table public.resumes enable row level security;
alter table public.jobs enable row level security;
alter table public.job_matches enable row level security;
alter table public.applications enable row level security;
alter table public.application_events enable row level security;
alter table public.agent_runs enable row level security;

revoke all on public.candidate_profiles, public.resumes, public.jobs, public.job_matches,
  public.applications, public.application_events, public.agent_runs from public, anon, authenticated;
grant select, insert, update on public.candidate_profiles to authenticated;
grant select on public.resumes, public.jobs, public.job_matches, public.applications,
  public.application_events, public.agent_runs to authenticated;
grant update (status) on public.job_matches to authenticated;

create policy profile_owner on public.candidate_profiles
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy resume_owner on public.resumes
  for select to authenticated using (user_id = (select auth.uid()));
create policy match_owner on public.job_matches
  for select to authenticated using (user_id = (select auth.uid()));
create policy edit_own_match_status on public.job_matches
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy job_visible_through_match on public.jobs
  for select to authenticated using (exists (
    select 1 from public.job_matches where job_id = jobs.id and user_id = (select auth.uid())
  ));
create policy application_owner on public.applications
  for select to authenticated using (user_id = (select auth.uid()));
create policy application_event_owner on public.application_events
  for select to authenticated using (user_id = (select auth.uid()));
create policy agent_run_owner on public.agent_runs
  for select to authenticated using (user_id = (select auth.uid()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('resumes', 'resumes', false, 8388608, array[
  'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain'
]);

create policy resume_file_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'resumes'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
  and owner_id = (select auth.uid()::text)
);
create policy resume_file_read on storage.objects for select to authenticated using (
  bucket_id = 'resumes'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
  and owner_id = (select auth.uid()::text)
);
