#!/usr/bin/env bash
set -euo pipefail

container_name="${1:-}"
if [[ -z "$container_name" ]]; then
  echo "Usage: $0 <isolated-postgres-container>" >&2
  exit 2
fi
compat_db="eligibility_compat_${GITHUB_RUN_ID:-local}_$$"
migration="supabase/migrations/20261226001000_candidate_eligibility.sql"
[[ -f "$migration" ]] || { echo "Candidate eligibility migration is unavailable." >&2; exit 1; }
cleanup() { docker exec --user postgres "$container_name" dropdb --if-exists "$compat_db" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker exec --user postgres "$container_name" createdb "$compat_db"
docker exec -i --user postgres "$container_name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$compat_db" <<'SQL'
create table public.candidate_profiles (
  user_id uuid primary key,
  full_name text not null default '',
  education jsonb not null default '[]'::jsonb,
  employment jsonb not null default '[]'::jsonb,
  technical_skills text[] not null default '{}',
  certifications jsonb not null default '[]'::jsonb,
  projects jsonb not null default '[]'::jsonb
);
insert into public.candidate_profiles (user_id, full_name, education, employment, technical_skills, certifications, projects)
values ('00000000-0000-4000-8000-000000000051', 'Legacy Synthetic Candidate',
  '[{"institution":"Example University","program":"Bachelor of Science","verified":false}]',
  '[{"organization":"Example Clinic","title":"Assistant","experience_type":"employee"}]',
  array['Python', 'SQL'], '[]', '[]');
SQL
docker exec -i --user postgres "$container_name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$compat_db" < "$migration"
preserved="$(docker exec --user postgres "$container_name" psql -X -U postgres -d "$compat_db" -Atqc "
  select full_name = 'Legacy Synthetic Candidate'
    and education = '[{\"institution\":\"Example University\",\"program\":\"Bachelor of Science\",\"verified\":false}]'::jsonb
    and employment = '[{\"organization\":\"Example Clinic\",\"title\":\"Assistant\",\"experience_type\":\"employee\"}]'::jsonb
    and technical_skills = array['Python', 'SQL']
    and certifications = '[]'::jsonb and projects = '[]'::jsonb and eligibility = '{}'::jsonb
  from public.candidate_profiles where user_id = '00000000-0000-4000-8000-000000000051'")"
[[ "$preserved" == "t" ]] || { echo "Eligibility migration changed or failed to preserve legacy profile data." >&2; exit 1; }
echo "Candidate eligibility migration preserved legacy profile data and defaulted eligibility to unknown."
