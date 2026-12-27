#!/usr/bin/env python3
"""Prove quota and duplicate-application safety with overlapping DB sessions."""

from __future__ import annotations

import concurrent.futures
import os
import re
import subprocess
import uuid


PROJECT_ID = os.environ.get("SUPABASE_CI_PROJECT_ID", "")
if not re.fullmatch(r"ci[0-9]+a[0-9]+", PROJECT_ID):
    raise SystemExit("SUPABASE_CI_PROJECT_ID must be an isolated per-run ID.")

CONTAINER = f"supabase_db_{PROJECT_ID}"
OWNER_ID = str(uuid.uuid4())
RESUME_ID = str(uuid.uuid4())
SERIES_ID = str(uuid.uuid4())
JOB_ID = str(uuid.uuid4())
EXTERNAL_ID = f"ci-concurrency-{uuid.uuid4()}"
QUOTA_BARRIER_ID = str(uuid.uuid4())
APPLICATION_BARRIER_ID = str(uuid.uuid4())
JOBICY_BARRIER_ID = str(uuid.uuid4())


def psql(sql: str, variables: dict[str, str] | None = None) -> tuple[int, str]:
    command = [
        "docker",
        "exec",
        "-i",
        "--user",
        "postgres",
        "--env",
        "PGOPTIONS=-c statement_timeout=15000",
        CONTAINER,
        "psql",
        "-X",
        "-q",
        "-A",
        "-t",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "postgres",
        "-d",
        "postgres",
    ]
    for name, value in (variables or {}).items():
        if not re.fullmatch(r"[a-z_]+", name) or not re.fullmatch(r"[A-Za-z0-9_-]+", value):
            raise ValueError("Unsafe psql variable rejected.")
        command.extend(["-v", f"{name}={value}"])
    result = subprocess.run(command, input=sql, text=True, capture_output=True, check=False, timeout=20)
    return result.returncode, result.stdout + result.stderr


def run_pair(sql: str, variables: dict[str, str], barrier_id: str) -> list[str]:
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(
                psql,
                sql,
                {**variables, "barrier_id": barrier_id, "worker": str(worker)},
            )
            for worker in (1, 2)
        ]
        results = [future.result() for future in futures]
    for returncode, output in results:
        if returncode != 0:
            print("A concurrent psql session failed:")
            print(output[-4000:])
            raise SystemExit(returncode)
    return [output for _, output in results]


def marker_count(outputs: list[str], marker: str) -> int:
    return sum(output.count(marker) for output in outputs)


def main() -> int:
    fixture_sql = """
    insert into auth.users (id, email)
    values (:'owner_id', 'ci-concurrency@example.test');

    insert into public.resumes (id, user_id, series_id, version, label, category, resume_text)
    values (:'resume_id', :'owner_id', :'series_id', 1, 'CI original', 'Custom', 'Synthetic test résumé');

    insert into public.jobs (
      id, source, external_id, title, company, location, description, url, workplace
    ) values (
      :'job_id', 'CI', :'external_id', 'Synthetic Engineer', 'Example Test Company',
      'Remote', 'Synthetic database concurrency fixture', 'https://example.test/ci-job', 'remote'
    );

    insert into public.job_matches (
      user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps
    ) values (
      :'owner_id', :'job_id', :'resume_id', 70, 'maybe', array['synthetic match'], array[]::text[]
    );

    create table public.ci_concurrency_barrier (
      barrier_id uuid not null,
      worker integer not null,
      primary key (barrier_id, worker)
    );
    grant select, insert on public.ci_concurrency_barrier to authenticated, service_role;
    """
    variables = {
        "owner_id": OWNER_ID,
        "resume_id": RESUME_ID,
        "series_id": SERIES_ID,
        "job_id": JOB_ID,
        "external_id": EXTERNAL_ID,
    }
    code, output = psql(fixture_sql, variables)
    if code:
        print("Could not create synthetic concurrency fixtures:")
        print(output[-4000:])
        return code

    try:
        quota_sql = """
        set role service_role;
        select set_config('candid_ci.owner_id', :'owner_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker)
        values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        do $$
        declare
          reservation jsonb;
          deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then
              raise exception 'Concurrent quota barrier timed out';
            end if;
            perform pg_sleep(0.02);
          end loop;
          perform pg_sleep(0.05);
          reservation := public.reserve_agent_run(
            current_setting('candid_ci.owner_id')::uuid, 'run-agent', 1, 10
          );
          if reservation ? 'run_id' then
            raise notice 'CI_QUOTA=reserved';
          elsif reservation ? 'retry_after' then
            raise notice 'CI_QUOTA=blocked';
          else
            raise exception 'Unexpected quota response';
          end if;
        end;
        $$;
        """
        quota_outputs = run_pair(quota_sql, {"owner_id": OWNER_ID}, QUOTA_BARRIER_ID)
        if marker_count(quota_outputs, "CI_QUOTA=reserved") != 1 or marker_count(
            quota_outputs, "CI_QUOTA=blocked"
        ) != 1:
            print("Concurrent quota calls did not yield exactly one reservation and one rejection.")
            for output in quota_outputs:
                print(output[-2000:])
            return 1

        application_sql = """
        set role authenticated;
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        select set_config('candid_ci.job_id', :'job_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker)
        values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then
              raise exception 'Concurrent application barrier timed out';
            end if;
            perform pg_sleep(0.02);
          end loop;
          perform pg_sleep(0.05);
          begin
            perform public.create_application(
              current_setting('candid_ci.job_id')::uuid,
              current_setting('candid_ci.resume_id')::uuid
            );
            raise notice 'CI_APPLICATION=created';
          exception when unique_violation then
            raise notice 'CI_APPLICATION=duplicate';
          end;
        end;
        $$;
        """
        application_outputs = run_pair(
            application_sql,
            {"owner_id": OWNER_ID, "job_id": JOB_ID, "resume_id": RESUME_ID},
            APPLICATION_BARRIER_ID,
        )
        if marker_count(application_outputs, "CI_APPLICATION=created") != 1 or marker_count(
            application_outputs, "CI_APPLICATION=duplicate"
        ) != 1:
            print("Concurrent application calls did not yield exactly one create and one duplicate rejection.")
            for output in application_outputs:
                print(output[-2000:])
            return 1

        provider_sql = """
        set role service_role;
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.budget_window', :'budget_window', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker)
        values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        do $$
        declare
          reservation jsonb;
          deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then
              raise exception 'Concurrent provider budget barrier timed out';
            end if;
            perform pg_sleep(0.02);
          end loop;
          perform pg_sleep(0.05);
          reservation := public.reserve_job_provider_request(
            current_setting('candid_ci.owner_id')::uuid, 'adzuna'
          );
          if (reservation->>'allowed')::boolean then
            raise notice 'CI_PROVIDER=reserved:%', current_setting('candid_ci.budget_window');
          elsif reservation->>'reason' = 'budget_exhausted' then
            if reservation->>'budget_window' <> current_setting('candid_ci.budget_window') then
              raise exception 'Expected provider budget window %, got %',
                current_setting('candid_ci.budget_window'), reservation->>'budget_window';
            end if;
            raise notice 'CI_PROVIDER=blocked:%', reservation->>'budget_window';
          else
            raise exception 'Unexpected shared provider budget response';
          end if;
        end;
        $$;
        """
        limits = {
            "minute": (1, 10, 10),
            "day": (10, 1, 10),
            "month": (10, 10, 1),
        }
        for window, (per_minute, per_day, per_month) in limits.items():
            code, output = psql(
                """
                update public.job_provider_controls
                set enabled = true, permission_status = 'verified',
                  requests_per_minute = :'per_minute'::integer,
                  requests_per_day = :'per_day'::integer,
                  requests_per_month = :'per_month'::integer,
                  cooldown_until = null
                where provider = 'adzuna';
                delete from public.job_provider_request_budget where provider = 'adzuna';
                """,
                {
                    "per_minute": str(per_minute),
                    "per_day": str(per_day),
                    "per_month": str(per_month),
                },
            )
            if code:
                print(f"Could not prepare synthetic provider {window} budget fixtures:")
                print(output[-4000:])
                return code

            provider_outputs = run_pair(
                provider_sql,
                {"owner_id": OWNER_ID, "budget_window": window},
                str(uuid.uuid4()),
            )
            if marker_count(provider_outputs, f"CI_PROVIDER=reserved:{window}") != 1 or marker_count(
                provider_outputs, f"CI_PROVIDER=blocked:{window}"
            ) != 1:
                print(f"Concurrent provider reservations did not enforce the {window} budget.")
                for result in provider_outputs:
                    print(result[-2000:])
                return 1

        code, output = psql(
            """
            update public.job_provider_controls
            set enabled = true, permission_status = 'verified', cooldown_until = null,
              minimum_refresh_interval_seconds = 3600
            where provider = 'jobicy';
            update public.job_provider_feed_cache
            set records = '[]'::jsonb, refreshed_at = null, refresh_lease_until = null,
              refresh_lease_id = null, next_refresh_at = null
            where provider = 'jobicy';
            """
        )
        if code:
            print("Could not prepare the synthetic Jobicy refresh fixture:")
            print(output[-4000:])
            return code

        jobicy_sql = """
        set role service_role;
        select set_config('candid_ci.owner_id', :'owner_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker)
        values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        do $$
        declare
          claim jsonb;
          deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then
              raise exception 'Concurrent Jobicy refresh barrier timed out';
            end if;
            perform pg_sleep(0.02);
          end loop;
          perform pg_sleep(0.05);
          claim := public.claim_jobicy_snapshot(current_setting('candid_ci.owner_id')::uuid);
          if claim->>'action' = 'refresh' and claim->>'lease_id' is not null then
            raise notice 'CI_JOBICY=refresh';
          elsif claim->>'action' = 'refreshing' then
            raise notice 'CI_JOBICY=refreshing';
          else
            raise exception 'Unexpected concurrent Jobicy snapshot claim';
          end if;
        end;
        $$;
        """
        jobicy_outputs = run_pair(jobicy_sql, {"owner_id": OWNER_ID}, JOBICY_BARRIER_ID)
        if marker_count(jobicy_outputs, "CI_JOBICY=refresh\n") != 1 or marker_count(
            jobicy_outputs, "CI_JOBICY=refreshing"
        ) != 1:
            print("Concurrent Jobicy claims did not produce exactly one refresh lease and one reuse response.")
            for result in jobicy_outputs:
                print(result[-2000:])
            return 1

        code, output = psql(
            """
            select (select count(*) from public.agent_runs
              where user_id = :'owner_id' and operation = 'run-agent') as runs,
              (select count(*) from public.applications
              where user_id = :'owner_id' and job_id = :'job_id') as applications,
            (select month_count from public.job_provider_request_budget
              where provider = 'adzuna') as provider_month_count;
            """,
            {"owner_id": OWNER_ID, "job_id": JOB_ID},
        )
        if code or output.strip() != "1|1|1":
            print("Concurrent database invariants failed; expected one run, one application, and one monthly provider reservation.")
            print(output[-2000:])
            return code or 1

        print("PASS: two simultaneous PostgreSQL sessions produced one quota reservation and one blocked run.")
        print("PASS: two simultaneous authenticated sessions produced one application and one duplicate rejection.")
        print("PASS: simultaneous service sessions enforced minute, daily, and monthly provider budgets independently.")
        print("PASS: simultaneous Jobicy refresh claims produced one lease and one cache-reuse response.")
        print("PASS: persistent rows confirm exactly one run, one application, and one final monthly provider reservation.")
        return 0
    finally:
        psql(
            "delete from auth.users where id = :'owner_id'; delete from public.jobs where id = :'job_id'; delete from public.job_provider_request_budget where provider = 'adzuna'; update public.job_provider_controls set enabled = true, permission_status = 'legacy_active', requests_per_minute = 6, requests_per_day = 40, requests_per_month = 1200, cooldown_until = null where provider = 'adzuna'; update public.job_provider_controls set enabled = false, permission_status = 'review_required', requests_per_minute = 1, requests_per_day = 24, requests_per_month = 744, minimum_refresh_interval_seconds = 3600, cooldown_until = null where provider = 'jobicy'; update public.job_provider_feed_cache set records = '[]'::jsonb, refreshed_at = null, refresh_lease_until = null, refresh_lease_id = null, next_refresh_at = null where provider = 'jobicy'; drop table if exists public.ci_concurrency_barrier;",
            {"owner_id": OWNER_ID, "job_id": JOB_ID},
        )


if __name__ == "__main__":
    raise SystemExit(main())
