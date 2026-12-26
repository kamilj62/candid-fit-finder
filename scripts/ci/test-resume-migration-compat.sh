#!/usr/bin/env bash
set -euo pipefail

container_name="${1:-}"
if [[ -z "$container_name" ]]; then
  echo "Usage: $0 <isolated-postgres-container>" >&2
  exit 2
fi

compat_db="resume_compat_${GITHUB_RUN_ID:-local}_$$"
migration="supabase/migrations/20261226000400_resume_profile_import.sql"
if [[ ! -f "$migration" ]]; then
  echo "Résumé profile migration file is unavailable." >&2
  exit 1
fi

cleanup() {
  docker exec --user postgres "$container_name" dropdb --if-exists "$compat_db" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker exec --user postgres "$container_name" createdb "$compat_db"
docker exec -i --user postgres "$container_name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$compat_db" <<'SQL'
create table public.candidate_profiles (
  user_id uuid primary key,
  full_name text not null,
  contact_email text not null,
  phone text not null default '',
  education jsonb not null default '[]'::jsonb,
  employment jsonb not null default '[]'::jsonb,
  technical_skills text[] not null default '{}',
  portfolio_url text not null default '',
  github_url text not null default '',
  linkedin_url text not null default '',
  preferred_titles text[] not null default '{}',
  experience_level text,
  preferred_location text not null default '',
  search_mode text not null default 'both',
  minimum_salary integer,
  maximum_salary integer,
  salary_currency text not null default 'USD',
  work_authorization text not null default '',
  max_commute_minutes integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.agent_runs (
  id uuid primary key,
  operation text not null,
  constraint agent_runs_operation_check check (operation in (
    'search-jobs', 'assess-fit', 'tailor-application', 'run-agent'
  ))
);
insert into public.candidate_profiles (
  user_id, full_name, contact_email, phone, education, employment,
  technical_skills, portfolio_url, github_url, linkedin_url, preferred_titles,
  experience_level, preferred_location, search_mode, minimum_salary, maximum_salary,
  salary_currency, work_authorization, max_commute_minutes
) values (
  '00000000-0000-4000-8000-000000000001',
  'Existing Candidate',
  'existing@example.test',
  '555-123-4567',
  '[{"institution":"Existing University","program":"Existing Degree"}]'::jsonb,
  '[{"organization":"Existing Employer","title":"Existing Role"}]'::jsonb,
  array['Python', 'SQL'],
  'https://portfolio.example.test',
  'https://github.com/existing',
  'https://linkedin.com/in/existing',
  array['Software Engineer'],
  'mid',
  'Los Angeles, CA',
  'both',
  90000,
  120000,
  'USD',
  'Existing user-entered notes',
  45
);
SQL

docker exec -i --user postgres "$container_name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$compat_db" < "$migration"
docker exec --user postgres "$container_name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$compat_db" -c \
  "insert into public.agent_runs (id, operation) values ('00000000-0000-4000-8000-000000000002', 'parse-resume')" >/dev/null

preserved="$(docker exec --user postgres "$container_name" psql -X -U postgres -d "$compat_db" -Atqc "
  select full_name = 'Existing Candidate'
    and contact_email = 'existing@example.test'
    and phone = '555-123-4567'
    and education = '[{\"institution\":\"Existing University\",\"program\":\"Existing Degree\"}]'::jsonb
    and employment = '[{\"organization\":\"Existing Employer\",\"title\":\"Existing Role\"}]'::jsonb
    and technical_skills = array['Python', 'SQL']
    and portfolio_url = 'https://portfolio.example.test'
    and github_url = 'https://github.com/existing'
    and linkedin_url = 'https://linkedin.com/in/existing'
    and preferred_titles = array['Software Engineer']
    and experience_level = 'mid'
    and preferred_location = 'Los Angeles, CA'
    and search_mode = 'both'
    and minimum_salary = 90000
    and maximum_salary = 120000
    and salary_currency = 'USD'
    and work_authorization = 'Existing user-entered notes'
    and max_commute_minutes = 45
    and certifications = '[]'::jsonb
    and projects = '[]'::jsonb
    and exists (select 1 from public.agent_runs where operation = 'parse-resume')
  from public.candidate_profiles
  where user_id = '00000000-0000-4000-8000-000000000001'")"
if [[ "$preserved" != "t" ]]; then
  echo "Résumé profile migration changed or failed to preserve legacy profile data." >&2
  exit 1
fi

echo "Résumé profile migration preserved existing profile values and initialized new sections."
