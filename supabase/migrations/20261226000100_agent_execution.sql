-- Allow authenticated agent executions to use the
-- existing server-controlled quota reservation system.

alter table public.agent_runs
  drop constraint agent_runs_operation_check;

alter table public.agent_runs
  add constraint agent_runs_operation_check
  check (
    operation in (
      'search-jobs',
      'assess-fit',
      'tailor-application',
      'run-agent'
    )
  );
