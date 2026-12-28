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
LIBRARY_RESUME_ID = str(uuid.uuid4())
LIBRARY_SERIES_ID = str(uuid.uuid4())
REFERENCE_RESUME_ID = str(uuid.uuid4())
REFERENCE_SERIES_ID = str(uuid.uuid4())
REFERENCE_JOB_ID = str(uuid.uuid4())
JOB_ID = str(uuid.uuid4())
EXTERNAL_ID = f"ci-concurrency-{uuid.uuid4()}"
QUOTA_BARRIER_ID = str(uuid.uuid4())
APPLICATION_BARRIER_ID = str(uuid.uuid4())
JOBICY_BARRIER_ID = str(uuid.uuid4())
USAJOBS_LEASE_BARRIER_ID = str(uuid.uuid4())
USAJOBS_EXPIRY_BARRIER_ID = str(uuid.uuid4())
USAJOBS_EXPIRED_EXTERNAL_ID = f"ci-usajobs-expired-{uuid.uuid4()}"
USAJOBS_CACHE_KEY = uuid.uuid4().hex + uuid.uuid4().hex
RESUME_VERSION_BARRIER_ID = str(uuid.uuid4())
DEFAULT_RESUME_BARRIER_ID = str(uuid.uuid4())
ARCHIVE_DELETE_BARRIER_ID = str(uuid.uuid4())
REFERENCE_DELETE_BARRIER_ID = str(uuid.uuid4())
HIMALAYAS_REDACTION_BARRIER_ID = str(uuid.uuid4())
HIMALAYAS_EXTERNAL_ID = f"ci-himalayas-{uuid.uuid4()}"
HIMALAYAS_JOB_ID = str(uuid.uuid4())
UUID_PSQL_VARIABLES = frozenset({
    "owner_id", "resume_id", "series_id", "library_resume_id", "library_series_id",
    "reference_resume_id", "reference_series_id", "reference_job_id", "job_id",
    "himalayas_job_id", "other_resume_id", "barrier_id",
})


def parse_uuid_text(value: str, label: str) -> str:
    """Accept exactly one UUID, never adjacent psql labels or output columns."""
    if not isinstance(value, str):
        raise ValueError(f"{label} must be a UUID string.")
    try:
        return str(uuid.UUID(value.strip()))
    except (ValueError, AttributeError, TypeError) as error:
        raise ValueError(f"{label} is not exactly one valid UUID.") from error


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
        if name in UUID_PSQL_VARIABLES:
            value = parse_uuid_text(value, f"psql variable {name}")
        command.extend(["-v", f"{name}={value}"])
    result = subprocess.run(command, input=sql, text=True, capture_output=True, check=False, timeout=20)
    return result.returncode, result.stdout + result.stderr


def run_pair(sql: str, variables: dict[str, str], barrier_id: str) -> list[str]:
    barrier_id = parse_uuid_text(barrier_id, "concurrency barrier id")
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

    insert into public.resumes (id, user_id, series_id, version, label, category, resume_text)
    values (:'library_resume_id', :'owner_id', :'library_series_id', 1, 'CI library original', 'Custom', 'Synthetic library résumé');

    insert into public.resumes (id, user_id, series_id, version, label, category, resume_text)
    values (:'reference_resume_id', :'owner_id', :'reference_series_id', 1, 'CI reference race original', 'Custom', 'Synthetic reference race résumé');

    insert into public.jobs (
      id, source, external_id, title, company, location, description, url, workplace
    ) values (
      :'job_id', 'CI', :'external_id', 'Synthetic Engineer', 'Example Test Company',
      'Remote', 'Synthetic database concurrency fixture', 'https://example.test/ci-job', 'remote'
    );

    insert into public.jobs (
      id, source, external_id, title, company, location, description, url, workplace,
      source_attribution, application_url, source_url, provider_expires_at
    ) values (
      :'himalayas_job_id', 'Himalayas', :'himalayas_external_id', 'Synthetic delayed role',
      'Synthetic Employer', 'Remote', 'Synthetic description to redact',
      'https://jobs.example.test/application', 'remote', 'Himalayas',
      'https://jobs.example.test/application', 'https://himalayas.app/companies/example/jobs/synthetic',
      clock_timestamp() + interval '1 day'
    );

    insert into public.job_matches (
      user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps
    ) values (
      :'owner_id', :'job_id', :'resume_id', 70, 'maybe', array['synthetic match'], array[]::text[]
    );

    insert into public.jobs (
      id, source, external_id, title, company, location, description, url, workplace
    ) values (
      :'reference_job_id', 'CI', :'reference_external_id', 'Synthetic Reference Engineer', 'Example Test Company',
      'Remote', 'Synthetic reference race listing', 'https://example.test/reference-race', 'remote'
    );

    insert into public.job_matches (user_id, job_id, fit_score, recommendation, reasons, gaps)
    values (:'owner_id', :'reference_job_id', 70, 'maybe', array['synthetic reference fixture'], array[]::text[]);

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
        "library_resume_id": LIBRARY_RESUME_ID,
        "library_series_id": LIBRARY_SERIES_ID,
        "reference_resume_id": REFERENCE_RESUME_ID,
        "reference_series_id": REFERENCE_SERIES_ID,
        "reference_job_id": REFERENCE_JOB_ID,
        "reference_external_id": f"ci-reference-{uuid.uuid4()}",
        "job_id": JOB_ID,
        "external_id": EXTERNAL_ID,
        "himalayas_job_id": HIMALAYAS_JOB_ID,
        "himalayas_external_id": HIMALAYAS_EXTERNAL_ID,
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

        code, output = psql(
            "set role authenticated; select set_config('request.jwt.claim.sub', :'owner_id', false); select public.set_default_resume(:'library_resume_id'::uuid);",
            {"owner_id": OWNER_ID, "library_resume_id": LIBRARY_RESUME_ID},
        )
        if code:
            print("Could not prepare résumé-library concurrency fixtures:")
            print(output[-3000:])
            return code

        resume_version_sql = """
        set role authenticated;
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker) values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds'; v_version integer;
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Concurrent résumé version barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          select (public.create_resume_version('CI library update', 'Custom', 'Synthetic concurrent version',
            current_setting('candid_ci.resume_id')::uuid)).version into v_version;
          raise notice 'CI_RESUME_VERSION=%', v_version;
        end;
        $$;
        """
        version_outputs = run_pair(
            resume_version_sql,
            {"owner_id": OWNER_ID, "resume_id": LIBRARY_RESUME_ID},
            RESUME_VERSION_BARRIER_ID,
        )
        if marker_count(version_outputs, "CI_RESUME_VERSION=2") != 1 or marker_count(
            version_outputs, "CI_RESUME_VERSION=3"
        ) != 1:
            print("Concurrent résumé version uploads did not create distinct ordered versions.")
            for output in version_outputs:
                print(output[-2000:])
            return 1

        code, output = psql(
            "select count(*), count(distinct version), count(*) filter (where is_default), max(version) filter (where is_default) from public.resumes where user_id = :'owner_id' and series_id = :'library_series_id';",
            {"owner_id": OWNER_ID, "library_series_id": LIBRARY_SERIES_ID},
        )
        if code or output.strip() != "3|3|1|3":
            print("Concurrent version creation did not preserve one default on the newest version.")
            print(output[-2000:])
            return code or 1

        code, newest_resume_id = psql(
            "select id from public.resumes where user_id = :'owner_id' and series_id = :'library_series_id' and version = 3;",
            {"owner_id": OWNER_ID, "library_series_id": LIBRARY_SERIES_ID},
        )
        if code:
            print("Could not identify the latest synthetic résumé version for default-selection testing.")
            print(newest_resume_id[-2000:])
            return code or 1
        newest_resume_id = parse_uuid_text(newest_resume_id, "latest synthetic résumé version id")

        default_sql = """
        set role authenticated;
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        select set_config('candid_ci.other_resume_id', :'other_resume_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker) values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.worker', :'worker', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Concurrent default résumé barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          perform public.set_default_resume(case when current_setting('candid_ci.worker')::integer = 1
            then current_setting('candid_ci.resume_id')::uuid else current_setting('candid_ci.other_resume_id')::uuid end);
          raise notice 'CI_RESUME_DEFAULT=selected';
        end;
        $$;
        """
        default_outputs = run_pair(
            default_sql,
            {"owner_id": OWNER_ID, "resume_id": LIBRARY_RESUME_ID, "other_resume_id": newest_resume_id.strip()},
            DEFAULT_RESUME_BARRIER_ID,
        )
        if marker_count(default_outputs, "CI_RESUME_DEFAULT=selected") != 2:
            print("Concurrent default résumé selections did not both complete safely.")
            for output in default_outputs:
                print(output[-2000:])
            return 1
        code, output = psql(
            "select count(*) from public.resumes where user_id = :'owner_id' and is_default;",
            {"owner_id": OWNER_ID},
        )
        if code or output.strip() != "1":
            print("Concurrent default résumé selection did not leave exactly one default.")
            print(output[-2000:])
            return code or 1

        reference_delete_sql = """
        set role authenticated;
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        select set_config('candid_ci.job_id', :'job_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker) values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.worker', :'worker', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds'; v_result jsonb;
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Concurrent reference/delete barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          if current_setting('candid_ci.worker')::integer = 1 then
            begin
              perform public.create_application(current_setting('candid_ci.job_id')::uuid,
                current_setting('candid_ci.resume_id')::uuid);
              raise notice 'CI_REFERENCE=created';
            exception when sqlstate '42501' then raise notice 'CI_REFERENCE=blocked'; end;
          else
            v_result := public.begin_resume_family_delete(current_setting('candid_ci.resume_id')::uuid);
            if v_result->>'action' = 'archived' then raise notice 'CI_REFERENCE=delete-archived';
            elsif v_result->>'action' = 'delete' then raise notice 'CI_REFERENCE=delete-pending';
            else raise exception 'Unexpected concurrent résumé deletion result'; end if;
          end if;
        end;
        $$;
        """
        reference_outputs = run_pair(
            reference_delete_sql,
            {"owner_id": OWNER_ID, "resume_id": REFERENCE_RESUME_ID, "job_id": REFERENCE_JOB_ID},
            REFERENCE_DELETE_BARRIER_ID,
        )
        reference_created = marker_count(reference_outputs, "CI_REFERENCE=created")
        reference_blocked = marker_count(reference_outputs, "CI_REFERENCE=blocked")
        delete_archived = marker_count(reference_outputs, "CI_REFERENCE=delete-archived")
        delete_pending = marker_count(reference_outputs, "CI_REFERENCE=delete-pending")
        if not ((reference_created == 1 and delete_archived == 1) or (reference_blocked == 1 and delete_pending == 1)):
            print("Concurrent application creation and résumé deletion did not preserve reference integrity.")
            for output in reference_outputs:
                print(output[-2000:])
            return 1
        if delete_pending:
            code, output = psql(
                "set role authenticated; select set_config('request.jwt.claim.sub', :'owner_id', false); select public.finalize_resume_family_delete(:'resume_id'::uuid);",
                {"owner_id": OWNER_ID, "resume_id": REFERENCE_RESUME_ID},
            )
            if code:
                print("Could not finalize the résumé after the reference insertion was safely blocked:")
                print(output[-3000:])
                return code

        archive_delete_sql = """
        set role authenticated;
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker) values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.worker', :'worker', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds'; v_result jsonb;
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Concurrent archive/delete barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          if current_setting('candid_ci.worker')::integer = 1 then
            begin
              perform public.archive_resume_family(current_setting('candid_ci.resume_id')::uuid);
              raise notice 'CI_LIBRARY=archived';
            exception when sqlstate '40001' then raise notice 'CI_LIBRARY=archive-blocked'; end;
          else
            v_result := public.begin_resume_family_delete(current_setting('candid_ci.resume_id')::uuid);
            if v_result->>'action' <> 'delete' then raise exception 'Unexpected library deletion result'; end if;
            raise notice 'CI_LIBRARY=delete-pending';
          end if;
        end;
        $$;
        """
        archive_delete_outputs = run_pair(
            archive_delete_sql,
            {"owner_id": OWNER_ID, "resume_id": LIBRARY_RESUME_ID},
            ARCHIVE_DELETE_BARRIER_ID,
        )
        if marker_count(archive_delete_outputs, "CI_LIBRARY=delete-pending") != 1 or not (
            marker_count(archive_delete_outputs, "CI_LIBRARY=archived") == 1 or
            marker_count(archive_delete_outputs, "CI_LIBRARY=archive-blocked") == 1
        ):
            print("Concurrent résumé archival and deletion did not serialize safely.")
            for output in archive_delete_outputs:
                print(output[-2000:])
            return 1
        code, output = psql(
            "set role authenticated; select set_config('request.jwt.claim.sub', :'owner_id', false); select public.finalize_resume_family_delete(:'resume_id'::uuid);",
            {"owner_id": OWNER_ID, "resume_id": LIBRARY_RESUME_ID},
        )
        if code:
            print("Could not finalize the isolated résumé-library concurrency fixture:")
            print(output[-3000:])
            return code

        provider_sql = """
        set role service_role;
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.budget_window', :'budget_window', false);
        select set_config('candid_ci.provider', :'provider', false);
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
            current_setting('candid_ci.owner_id')::uuid, current_setting('candid_ci.provider')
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
                where provider = :'provider';
                delete from public.job_provider_request_budget where provider = :'provider';
                """,
                {
                    "per_minute": str(per_minute),
                    "per_day": str(per_day),
                    "per_month": str(per_month),
                    "provider": "adzuna",
                },
            )
            if code:
                print(f"Could not prepare synthetic provider {window} budget fixtures:")
                print(output[-4000:])
                return code

            provider_outputs = run_pair(
                provider_sql,
                {"owner_id": OWNER_ID, "budget_window": window, "provider": "adzuna"},
                str(uuid.uuid4()),
            )
            if marker_count(provider_outputs, f"CI_PROVIDER=reserved:{window}") != 1 or marker_count(
                provider_outputs, f"CI_PROVIDER=blocked:{window}"
            ) != 1:
                print(f"Concurrent provider reservations did not enforce the {window} budget.")
                for result in provider_outputs:
                    print(result[-2000:])
                return 1

        for window, (per_minute, per_day, per_month) in {
            "minute": (1, 10, 10), "day": (10, 1, 10), "month": (10, 10, 1),
        }.items():
            code, output = psql(
                """
                update public.job_provider_controls
                set enabled = true, permission_status = 'verified',
                  requests_per_minute = :'per_minute'::integer,
                  requests_per_day = :'per_day'::integer,
                  requests_per_month = :'per_month'::integer, cooldown_until = null
                where provider = 'usajobs';
                delete from public.job_provider_request_budget where provider = 'usajobs';
                """,
                {"per_minute": str(per_minute), "per_day": str(per_day), "per_month": str(per_month)},
            )
            if code:
                print(f"Could not prepare synthetic USAJOBS {window} budget fixtures:")
                print(output[-3000:])
                return code
            outputs = run_pair(provider_sql,
                {"owner_id": OWNER_ID, "budget_window": window, "provider": "usajobs"},
                str(uuid.uuid4()))
            if marker_count(outputs, f"CI_PROVIDER=reserved:{window}") != 1 or marker_count(
                outputs, f"CI_PROVIDER=blocked:{window}"
            ) != 1:
                print(f"Concurrent USAJOBS reservations did not enforce the {window} budget.")
                for result in outputs:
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
            update public.job_provider_controls
            set enabled = true, permission_status = 'verified', cooldown_until = null,
              minimum_refresh_interval_seconds = 900
            where provider = 'usajobs';
            delete from public.job_provider_query_cache
            where provider = 'usajobs' and cache_key = :'cache_key';
            """, {"cache_key": USAJOBS_CACHE_KEY},
        )
        if code:
            print("Could not prepare the synthetic USAJOBS refresh fixture:")
            print(output[-3000:])
            return code

        usajobs_sql = """
        set role service_role;
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.cache_key', :'cache_key', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker)
        values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        do $$
        declare claim jsonb; deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Concurrent USAJOBS lease barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          perform pg_sleep(0.05);
          claim := public.claim_job_provider_snapshot(
            current_setting('candid_ci.owner_id')::uuid, 'usajobs', current_setting('candid_ci.cache_key'));
          if claim->>'action' = 'refresh' and claim->>'lease_id' is not null then
            raise notice 'CI_USAJOBS=refresh';
          elsif claim->>'action' = 'refreshing' then
            raise notice 'CI_USAJOBS=refreshing';
          else
            raise exception 'Unexpected concurrent USAJOBS snapshot claim: %', claim->>'action';
          end if;
        end;
        $$;
        """
        usajobs_outputs = run_pair(usajobs_sql,
            {"owner_id": OWNER_ID, "cache_key": USAJOBS_CACHE_KEY}, USAJOBS_LEASE_BARRIER_ID)
        if marker_count(usajobs_outputs, "CI_USAJOBS=refresh\n") != 1 or marker_count(
            usajobs_outputs, "CI_USAJOBS=refreshing"
        ) != 1:
            print("Concurrent USAJOBS snapshot claims did not produce exactly one refresh lease.")
            for result in usajobs_outputs:
                print(result[-2000:])
            return 1

        expired_persistence_sql = """
        set role service_role;
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.external_id', :'external_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker)
        values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds'; result jsonb;
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Expired USAJOBS persistence barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          result := public.record_job_search(current_setting('candid_ci.owner_id')::uuid, null,
            jsonb_build_array(jsonb_build_object('source','USAJOBS',
              'externalId',current_setting('candid_ci.external_id'),
              'expiresAt',(clock_timestamp() - interval '1 second')::text)));
          if jsonb_array_length(result) <> 0 or exists (select 1 from public.jobs
              where source = 'USAJOBS' and external_id = current_setting('candid_ci.external_id')) then
            raise exception 'Expired USAJOBS content was inserted by concurrent persistence';
          end if;
          raise notice 'CI_USAJOBS_EXPIRED=blocked';
        end;
        $$;
        """
        expired_outputs = run_pair(expired_persistence_sql, {
            "owner_id": OWNER_ID, "external_id": USAJOBS_EXPIRED_EXTERNAL_ID,
        }, USAJOBS_EXPIRY_BARRIER_ID)
        if marker_count(expired_outputs, "CI_USAJOBS_EXPIRED=blocked") != 2:
            print("Simultaneous persistence did not fail closed for an already expired USAJOBS announcement.")
            for result in expired_outputs:
                print(result[-2000:])
            return 1

        himalayas_redaction_sql = """
        set role service_role;
        insert into public.ci_concurrency_barrier (barrier_id, worker)
        values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        select set_config('candid_ci.external_id', :'himalayas_external_id', false);
        select set_config('candid_ci.worker', :'worker', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then
              raise exception 'Concurrent Himalayas redaction barrier timed out';
            end if;
            perform pg_sleep(0.02);
          end loop;
          if current_setting('candid_ci.worker') = '1' then
            perform public.record_job_search(
              current_setting('candid_ci.owner_id')::uuid,
              current_setting('candid_ci.resume_id')::uuid,
              jsonb_build_array(jsonb_build_object(
                'provider', 'himalayas', 'providerJobId', current_setting('candid_ci.external_id'),
                'source', 'Himalayas', 'externalId', current_setting('candid_ci.external_id'),
                'title', 'Synthetic delayed role', 'company', 'Synthetic Employer',
                'location', 'Remote', 'description', 'Synthetic description to redact',
                'url', 'https://jobs.example.test/application', 'applicationUrl', 'https://jobs.example.test/application',
                'sourceUrl', 'https://himalayas.app/companies/example/jobs/synthetic',
                'workplace', 'remote', 'sourceAttribution', 'Himalayas', 'descriptionCompleteness', 'full',
                'expiresAt', clock_timestamp() + interval '1 day',
                'postedDate', null, 'salaryMin', null, 'salaryMax', null, 'salaryCurrency', null,
                'salaryPeriod', null, 'category', 'Engineering', 'seniority', 'Entry level',
                'employmentType', 'Full-time', 'geographicEligibility', 'Worldwide',
                'locationRestrictions', '[]'::jsonb, 'geographicEligibilityStatus', 'eligible',
                'availabilityCheckedAt', clock_timestamp(),
                'fitScore', 70, 'recommendation', 'maybe', 'reasons', jsonb_build_array('synthetic'),
                'gaps', '[]'::jsonb, 'requiredSkills', '[]'::jsonb, 'preferredSkills', '[]'::jsonb,
                'uncertainties', '[]'::jsonb
              ))
            );
          else
            perform public.redact_himalayas_listing_content(
              array[current_setting('candid_ci.external_id')], clock_timestamp()
            );
          end if;
        end;
        $$;
        """
        himalayas_outputs = run_pair(himalayas_redaction_sql, {
            "owner_id": OWNER_ID,
            "resume_id": RESUME_ID,
            "himalayas_external_id": HIMALAYAS_EXTERNAL_ID,
        }, HIMALAYAS_REDACTION_BARRIER_ID)
        code, output = psql(
            """
            select (select count(*) from public.jobs where source = 'Himalayas'
              and external_id = :'himalayas_external_id' and description <> '') as active_content,
              (select count(*) from public.himalayas_listing_tombstones
              where external_id_hash = encode(pg_catalog.sha256(convert_to(:'himalayas_external_id', 'UTF8')), 'hex')) as tombstone;
            """,
            {"himalayas_external_id": HIMALAYAS_EXTERNAL_ID},
        )
        if code or output.strip() != "0|1":
            print("Concurrent Himalayas persistence and redaction left active listing content.")
            for result in himalayas_outputs:
                print(result[-2000:])
            print(output[-2000:])
            return code or 1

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
        print("PASS: simultaneous persistence sessions both rejected expired USAJOBS content at the database boundary.")
        print("PASS: simultaneous Jobicy refresh claims produced one lease and one cache-reuse response.")
        print("PASS: concurrent Himalayas persistence and closure redaction cannot leave or restore active listing content.")
        print("PASS: simultaneous version creation and default selection preserved sequence and single-default invariants.")
        print("PASS: simultaneous archival and deletion serialized without unsafe file or history removal.")
        print("PASS: persistent rows confirm exactly one run, one application, and one final monthly provider reservation.")
        return 0
    finally:
        psql(
            "delete from public.himalayas_listing_tombstones where external_id_hash = encode(pg_catalog.sha256(convert_to(:'himalayas_external_id', 'UTF8')), 'hex'); delete from public.job_provider_query_cache where provider = 'usajobs' and cache_key = :'usajobs_cache_key'; delete from auth.users where id = :'owner_id'; delete from public.jobs where id in (:'job_id', :'himalayas_job_id') or external_id = :'himalayas_external_id'; delete from public.job_provider_request_budget where provider in ('adzuna','usajobs'); update public.job_provider_controls set enabled = false, permission_status = 'legacy_active', requests_per_minute = 6, requests_per_day = 40, requests_per_month = 1200, cooldown_until = null where provider = 'adzuna'; update public.job_provider_controls set enabled = false, permission_status = 'review_required', requests_per_minute = 1, requests_per_day = 24, requests_per_month = 744, minimum_refresh_interval_seconds = 3600, cooldown_until = null where provider = 'jobicy'; update public.job_provider_controls set enabled = false, permission_status = 'review_required', requests_per_minute = 6, requests_per_day = 200, requests_per_month = 3000, minimum_refresh_interval_seconds = 900, cooldown_until = null where provider = 'usajobs'; update public.job_provider_feed_cache set records = '[]'::jsonb, refreshed_at = null, refresh_lease_until = null, refresh_lease_id = null, next_refresh_at = null where provider = 'jobicy'; drop table if exists public.ci_concurrency_barrier;",
            {"owner_id": OWNER_ID, "job_id": JOB_ID, "himalayas_job_id": HIMALAYAS_JOB_ID, "himalayas_external_id": HIMALAYAS_EXTERNAL_ID, "usajobs_cache_key": USAJOBS_CACHE_KEY},
        )


if __name__ == "__main__":
    raise SystemExit(main())
