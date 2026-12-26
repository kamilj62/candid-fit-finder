-- Store résumé-derived profile sections without mixing projects or certifications
-- into employment history. Imports remain visible and editable in the client.
alter table public.candidate_profiles
  add column certifications jsonb not null default '[]'::jsonb
    check (jsonb_typeof(certifications) = 'array'),
  add column projects jsonb not null default '[]'::jsonb
    check (jsonb_typeof(projects) = 'array');

-- Résumé parsing uses the same transactional per-user rate limiter as other
-- authenticated agent operations.
alter table public.agent_runs
  drop constraint agent_runs_operation_check;

alter table public.agent_runs
  add constraint agent_runs_operation_check
  check (operation in (
    'search-jobs',
    'assess-fit',
    'tailor-application',
    'run-agent',
    'parse-resume'
  ));
