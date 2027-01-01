#!/usr/bin/env python3
"""Prove quota and duplicate-application safety with overlapping DB sessions."""

from __future__ import annotations

import concurrent.futures
import os
import re
import select
import subprocess
import time
import uuid


PROJECT_ID = os.environ.get("SUPABASE_CI_PROJECT_ID", "")
if not re.fullmatch(r"ci[0-9]+a[0-9]+", PROJECT_ID):
    raise SystemExit("SUPABASE_CI_PROJECT_ID must be an isolated per-run ID.")

CONTAINER = f"supabase_db_{PROJECT_ID}"
OWNER_ID = str(uuid.uuid4())
QUOTA_OWNER_ID = str(uuid.uuid4())
RESUME_ID = str(uuid.uuid4())
SERIES_ID = str(uuid.uuid4())
LIBRARY_RESUME_ID = str(uuid.uuid4())
LIBRARY_SERIES_ID = str(uuid.uuid4())
REFERENCE_RESUME_ID = str(uuid.uuid4())
REFERENCE_SERIES_ID = str(uuid.uuid4())
REFERENCE_JOB_ID = str(uuid.uuid4())
SEARCH_RESUME_ID = str(uuid.uuid4())
SEARCH_SERIES_ID = str(uuid.uuid4())
SEARCH_BARRIER_ID = str(uuid.uuid4())
SEARCH_EXTERNAL_ID = f"ci-resume-search-{uuid.uuid4()}"
COMPARE_RESUME_ID = str(uuid.uuid4())
COMPARE_RESUME_V2_ID = str(uuid.uuid4())
COMPARE_SERIES_ID = str(uuid.uuid4())
RESUME_COMPARE_BARRIER_ID = str(uuid.uuid4())
RESUME_COMPARE_EXTERNAL_ID = f"ci-resume-compare-{uuid.uuid4()}"
RESUME_REPLACE_BARRIER_ID = str(uuid.uuid4())
RESUME_REPLACE_EXTERNAL_ID = f"ci-resume-replace-{uuid.uuid4()}"
RESUME_DEFAULT_SEARCH_BARRIER_ID = str(uuid.uuid4())
RESUME_DEFAULT_SEARCH_EXTERNAL_ID = f"ci-resume-default-search-{uuid.uuid4()}"
JOB_ID = str(uuid.uuid4())
EXTERNAL_ID = f"ci-concurrency-{uuid.uuid4()}"
QUOTA_BARRIER_ID = str(uuid.uuid4())
APPLICATION_BARRIER_ID = str(uuid.uuid4())
APPLICATION_REVISION_BARRIER_ID = str(uuid.uuid4())
JOBICY_BARRIER_ID = str(uuid.uuid4())
USAJOBS_EXPIRY_BARRIER_ID = str(uuid.uuid4())
USAJOBS_EXPIRED_EXTERNAL_ID = f"ci-usajobs-expired-{uuid.uuid4()}"
USAJOBS_CACHE_KEY = uuid.uuid4().hex + uuid.uuid4().hex
USAJOBS_LIFECYCLE_JOB_ID = str(uuid.uuid4())
USAJOBS_LIFECYCLE_EXTERNAL_ID = f"ci-usajobs-lifecycle-{uuid.uuid4()}"
USAJOBS_LIFECYCLE_BARRIER_ID = str(uuid.uuid4())
RESUME_VERSION_BARRIER_ID = str(uuid.uuid4())
DEFAULT_RESUME_BARRIER_ID = str(uuid.uuid4())
ARCHIVE_DELETE_BARRIER_ID = str(uuid.uuid4())
REFERENCE_DELETE_BARRIER_ID = str(uuid.uuid4())
HIMALAYAS_REDACTION_BARRIER_ID = str(uuid.uuid4())
HIMALAYAS_EXTERNAL_ID = f"ci-himalayas-{uuid.uuid4()}"
HIMALAYAS_JOB_ID = str(uuid.uuid4())
HIMALAYAS_AGENT_BARRIER_ID = str(uuid.uuid4())
HIMALAYAS_AGENT_EXTERNAL_ID = f"ci-himalayas-agent-{uuid.uuid4()}"
HIMALAYAS_AGENT_JOB_ID = str(uuid.uuid4())
HIMALAYAS_AGENT_RUN_ID = str(uuid.uuid4())
UUID_PSQL_VARIABLES = frozenset({
    "owner_id", "quota_owner_id", "resume_id", "series_id", "library_resume_id", "library_series_id",
    "reference_resume_id", "reference_series_id", "reference_job_id", "search_resume_id",
    "search_series_id", "compare_resume_id", "compare_resume_v2_id", "compare_series_id", "job_id",
    "himalayas_job_id", "himalayas_agent_job_id", "himalayas_agent_run_id", "usajobs_lifecycle_job_id",
    "other_resume_id", "application_id", "barrier_id",
})
PSQL_VARIABLE_REFERENCE = re.compile(r":'([a-z_][a-z0-9_]*)'")


def parse_uuid_text(value: str, label: str) -> str:
    """Accept exactly one UUID, never adjacent psql labels or output columns."""
    if not isinstance(value, str):
        raise ValueError(f"{label} must be a UUID string.")
    try:
        return str(uuid.UUID(value.strip()))
    except (ValueError, AttributeError, TypeError) as error:
        raise ValueError(f"{label} is not exactly one valid UUID.") from error


def psql(sql: str, variables: dict[str, str] | None = None) -> tuple[int, str]:
    variables = variables or {}
    missing = sorted(set(PSQL_VARIABLE_REFERENCE.findall(sql)) - set(variables))
    if missing:
        raise ValueError(f"SQL references psql variables without values: {', '.join(missing)}")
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
    for name, value in variables.items():
        if not re.fullmatch(r"[a-z_][a-z0-9_]*", name) or not re.fullmatch(r"[A-Za-z0-9_-]+", value):
            raise ValueError("Unsafe psql variable rejected.")
        if name in UUID_PSQL_VARIABLES:
            value = parse_uuid_text(value, f"psql variable {name}")
        command.extend(["-v", f"{name}={value}"])
    # Capture diagnostics and query output together for complete failure
    # context. psql may buffer these streams independently, so callers must
    # use explicit status markers instead of inferring SQL order from output.
    result = subprocess.run(
        command,
        input=sql,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        check=False,
        timeout=20,
    )
    return result.returncode, result.stdout or ""


def run_pair(sql: str | dict[int, str], variables: dict[str, str], barrier_id: str) -> list[str]:
    barrier_id = parse_uuid_text(barrier_id, "concurrency barrier id")
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(
                psql,
                sql[worker] if isinstance(sql, dict) else sql,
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


def run_account_deletion_race(owner_id: str, resume_id: str) -> tuple[int, str, str]:
    """Establish an Auth-row write lock before the deletion barrier races."""
    owner_id = parse_uuid_text(owner_id, "account owner id")
    resume_id = parse_uuid_text(resume_id, "account résumé id")
    variables = {"owner_id": owner_id, "resume_id": resume_id}
    command = [
        "docker", "exec", "-i", "--user", "postgres", "--env",
        "PGOPTIONS=-c statement_timeout=15000", CONTAINER, "psql", "-X", "-q",
        "-A", "-t", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres",
    ]
    for name, value in variables.items():
        command.extend(["-v", f"{name}={value}"])

    first_sql = """
    begin;
    select 1 from auth.users where id = :'owner_id'::uuid for key share;
    select 'CI_ACCOUNT_DELETE_LOCK_HELD';
    select pg_sleep(0.3);
    update public.resumes set resume_text = resume_text || ' completed-before-barrier'
      where id = :'resume_id'::uuid;
    commit;
    """
    process = subprocess.Popen(
        command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT, text=True, bufsize=1,
    )
    if process.stdin is None or process.stdout is None:
        process.kill()
        raise RuntimeError("Could not open synthetic PostgreSQL concurrency session")
    process.stdin.write(first_sql)
    process.stdin.close()
    first_output: list[str] = []
    deadline = time.monotonic() + 8
    locked = False
    while time.monotonic() < deadline:
        ready, _, _ = select.select([process.stdout], [], [], max(0, deadline - time.monotonic()))
        if not ready:
            break
        line = process.stdout.readline()
        if not line:
            break
        first_output.append(line)
        if "CI_ACCOUNT_DELETE_LOCK_HELD" in line:
            locked = True
            break
    if not locked:
        if process.poll() is None:
            process.kill()
        process.wait(timeout=5)
        raise RuntimeError("First synthetic database session did not confirm its Auth row lock")

    second_sql = """
    select set_config('candid_ci.owner_id', :'owner_id', false);
    select set_config('candid_ci.resume_id', :'resume_id', false);
    begin;
    set local role service_role;
    do $$
    declare rejected boolean := false;
    begin
      perform public.begin_account_deletion(current_setting('candid_ci.owner_id')::uuid);
      begin
        update public.resumes set resume_text = 'late unauthorized write'
          where id = current_setting('candid_ci.resume_id')::uuid;
      exception when sqlstate '55000' then rejected := true;
      end;
      if not rejected then raise exception 'Account write passed the deletion barrier'; end if;
      raise notice 'CI_ACCOUNT_DELETE_WRITE=rejected-after-barrier';
    end;
    $$;
    commit;
    """
    second_code, second_output = psql(second_sql, variables)
    try:
        process.wait(timeout=10)
        remaining = process.stdout.read()
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)
        remaining = process.stdout.read()
        return 1, "".join(first_output) + remaining, second_output
    first_code = process.returncode if process.returncode is not None else 1
    return (first_code if second_code == 0 else second_code), "".join(first_output) + remaining, second_output


def scenario_start(name: str) -> None:
    print(f"START: {name}", flush=True)


def scenario_pass(name: str) -> None:
    print(f"PASS: {name}", flush=True)


def expected_usajobs_deadline_commit_rejection(
    output: str,
) -> bool:
    """Require a successful RPC followed by the expected failed COMMIT.

    Output order is deliberately ignored: psql can buffer stdout and server
    diagnostics separately. The SQLSTATE and ERROR markers are emitted by
    psql immediately after the statements they describe.
    """
    precommit_errors = re.findall(r"(?m)^CI_USAJOBS_PRECOMMIT_ERROR=(\w+)\s*$", output)
    precommit_sqlstates = re.findall(r"(?m)^CI_USAJOBS_PRECOMMIT_SQLSTATE=([A-Z0-9]{5})\s*$", output)
    commit_errors = re.findall(r"(?m)^CI_USAJOBS_COMMIT_ERROR=(\w+)\s*$", output)
    commit_sqlstates = re.findall(r"(?m)^CI_USAJOBS_COMMIT_SQLSTATE=([A-Z0-9]{5})\s*$", output)
    errors = re.findall(r"(?m)^ERROR:.*$", output)
    return (
        output.count("CI_USAJOBS_APPLICATION_CALL=started") == 1
        and output.count("CI_USAJOBS_RPC=returned") == 1
        and output.count("CI_USAJOBS_COMMIT=attempted") == 1
        and precommit_errors == ["false"]
        and precommit_sqlstates == ["00000"]
        and commit_errors == ["true"]
        and commit_sqlstates == ["23514"]
        and len(errors) == 1
        and re.fullmatch(
            r"ERROR:[ \t]+23514:[ \t]+Closed or unverifiable USAJOBS announcements cannot start or update application preparation\r?",
            errors[0],
        ) is not None
        and "FATAL:" not in output
    )


def usajobs_application_count_is_zero(returncode: int, output: str) -> bool:
    """Validate a separately queried persisted count without accepting noise."""
    return returncode == 0 and output.strip() == "0"


def main() -> int:
    fixture_sql = """
    insert into auth.users (id, email)
    values (:'owner_id', 'ci-concurrency@example.test');

    insert into auth.users (id, email)
    values (:'quota_owner_id', 'ci-quota-concurrency@example.test');

    insert into public.resumes (id, user_id, series_id, version, label, category, resume_text)
    values (:'resume_id', :'owner_id', :'series_id', 1, 'CI original', 'Custom', 'Synthetic test résumé');

    insert into public.resumes (id, user_id, series_id, version, label, category, resume_text)
    values (:'library_resume_id', :'owner_id', :'library_series_id', 1, 'CI library original', 'Custom', 'Synthetic library résumé');

    insert into public.resumes (id, user_id, series_id, version, label, category, resume_text)
    values (:'reference_resume_id', :'owner_id', :'reference_series_id', 1, 'CI reference race original', 'Custom', 'Synthetic reference race résumé');

    insert into public.resumes (id, user_id, series_id, version, label, category, resume_text)
    values (:'search_resume_id', :'owner_id', :'search_series_id', 1, 'CI search race original', 'Custom', 'Synthetic search race résumé');

    insert into public.resumes (id, user_id, series_id, version, label, category, resume_text)
    values
      (:'compare_resume_id', :'owner_id', :'compare_series_id', 1, 'CI comparison v1', 'Custom', 'Synthetic comparison résumé v1'),
      (:'compare_resume_v2_id', :'owner_id', :'compare_series_id', 2, 'CI comparison v2', 'Custom', 'Synthetic comparison résumé v2');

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

    with usa_deadline as (
      select to_char((clock_timestamp() + interval '1 day') at time zone 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as close_at
    )
    insert into public.jobs (
      id, source, external_id, title, company, location, description, url, workplace,
      source_attribution, application_url, source_url, provider_expires_at, provider_metadata
    ) select
      :'usajobs_lifecycle_job_id', 'USAJOBS', :'usajobs_lifecycle_external_id', 'Synthetic deadline race',
      'Synthetic Federal Agency', 'Remote', 'Synthetic race description', 'https://apply.example.test/lifecycle', 'remote',
      'USAJOBS', 'https://apply.example.test/lifecycle', 'https://www.usajobs.gov/job/999999999',
      close_at::timestamptz, jsonb_build_object('applicationCloseDate', close_at)
    from usa_deadline;

    insert into public.job_matches (
      user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps
    ) values (
      :'owner_id', :'job_id', :'resume_id', 70, 'maybe', array['synthetic match'], array[]::text[]
    );
    insert into public.job_matches (
      user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps
    ) values (
      :'owner_id', :'usajobs_lifecycle_job_id', :'resume_id', 70, 'maybe', array['synthetic deadline race'], array[]::text[]
    );

    insert into public.job_matches (user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps)
    values (:'owner_id', :'himalayas_job_id', :'resume_id', 70, 'maybe', array['synthetic'], array[]::text[]);

    insert into public.jobs (
      id, source, external_id, title, company, location, description, url, workplace,
      source_attribution, application_url, source_url, provider_expires_at
    ) values (
      :'himalayas_agent_job_id', 'Himalayas', :'himalayas_agent_external_id', 'Synthetic agent race role',
      'Synthetic Agent Employer', 'Remote', 'Synthetic agent description to redact',
      'https://jobs.example.test/agent-application', 'remote', 'Himalayas',
      'https://jobs.example.test/agent-application', 'https://himalayas.app/companies/example/jobs/agent-race',
      clock_timestamp() + interval '1 day'
    );

    -- Agent result persistence references the user's existing match row.
    -- Seed the same prerequisite that search-jobs establishes in production.
    insert into public.job_matches (
      user_id, job_id, resume_id, fit_score, recommendation, reasons, gaps
    ) values (
      :'owner_id', :'himalayas_agent_job_id', :'resume_id', 72, 'maybe',
      array['synthetic agent concurrency fixture'], array[]::text[]
    );

    insert into public.agent_runs (id, user_id, operation, status)
    values (:'himalayas_agent_run_id', :'owner_id', 'run-agent', 'running');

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
        "quota_owner_id": QUOTA_OWNER_ID,
        "resume_id": RESUME_ID,
        "series_id": SERIES_ID,
        "library_resume_id": LIBRARY_RESUME_ID,
        "library_series_id": LIBRARY_SERIES_ID,
        "reference_resume_id": REFERENCE_RESUME_ID,
        "reference_series_id": REFERENCE_SERIES_ID,
        "reference_job_id": REFERENCE_JOB_ID,
        "search_resume_id": SEARCH_RESUME_ID,
        "search_series_id": SEARCH_SERIES_ID,
        "compare_resume_id": COMPARE_RESUME_ID,
        "compare_resume_v2_id": COMPARE_RESUME_V2_ID,
        "compare_series_id": COMPARE_SERIES_ID,
        "search_external_id": SEARCH_EXTERNAL_ID,
        "resume_compare_external_id": RESUME_COMPARE_EXTERNAL_ID,
        "reference_external_id": f"ci-reference-{uuid.uuid4()}",
        "job_id": JOB_ID,
        "external_id": EXTERNAL_ID,
        "himalayas_job_id": HIMALAYAS_JOB_ID,
        "himalayas_external_id": HIMALAYAS_EXTERNAL_ID,
        "himalayas_agent_external_id": HIMALAYAS_AGENT_EXTERNAL_ID,
        "himalayas_agent_job_id": HIMALAYAS_AGENT_JOB_ID,
        "himalayas_agent_run_id": HIMALAYAS_AGENT_RUN_ID,
        "usajobs_lifecycle_job_id": USAJOBS_LIFECYCLE_JOB_ID,
        "usajobs_lifecycle_external_id": USAJOBS_LIFECYCLE_EXTERNAL_ID,
    }
    code, output = psql(fixture_sql, variables)
    if code:
        print("Could not create synthetic concurrency fixtures:")
        print(output[-4000:])
        return code

    jsearch_fixture_ready = False
    try:
        resume_compare_sql = """
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.resume_id', case when :'worker' = '1' then :'compare_resume_id' else :'compare_resume_v2_id' end, false);
        select set_config('candid_ci.other_resume_id', case when :'worker' = '1' then :'compare_resume_v2_id' else :'compare_resume_id' end, false);
        select set_config('candid_ci.external_id', :'resume_compare_external_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker) values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.worker', :'worker', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Concurrent résumé comparison barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          perform pg_sleep(0.05);
          perform public.record_job_search_with_resume_selection(
            current_setting('candid_ci.owner_id')::uuid, current_setting('candid_ci.resume_id')::uuid,
            jsonb_build_array(jsonb_build_object(
              'source','CI','externalId',current_setting('candid_ci.external_id'),
              'title','Synthetic Résumé Comparison Race','company','CI','location','Remote',
              'description','Synthetic concurrent automatic-comparison persistence','url','https://example.test/compare-race',
              'workplace','remote','fitScore',75,'originalFitScore',75,'eligibilityPenalty',0,
              'eligibilityPenalties','[]'::jsonb,'eligibilityAssessment','{}'::jsonb,'recommendation','maybe',
              'reasons',jsonb_build_array('synthetic'),'gaps','[]'::jsonb,'requiredSkills','[]'::jsonb,
              'preferredSkills','[]'::jsonb,'uncertainties','[]'::jsonb,
              'resumeId',current_setting('candid_ci.resume_id'),
              'recommendedResumeId',current_setting('candid_ci.resume_id'),
              'resumeScores',jsonb_build_array(
            jsonb_build_object('resumeId',current_setting('candid_ci.resume_id'),'originalFitScore',75,'fitScore',75,
                  'eligibilityPenalty',0,'recommendation','maybe','eligibilityAssessment','{}'::jsonb,
                  'reasons',jsonb_build_array('synthetic'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb),
                jsonb_build_object('resumeId',current_setting('candid_ci.other_resume_id'),
                  'originalFitScore',70,'fitScore',70,'eligibilityPenalty',0,'recommendation','maybe',
                  'eligibilityAssessment','{}'::jsonb,'reasons',jsonb_build_array('synthetic'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb))
            )), 'automatic'
          );
          raise notice 'CI_RESUME_COMPARE=done';
        end;
        $$;
        """
        scenario_start("résumé comparison, replacement, and default-selection races")
        compare_outputs = run_pair(
            resume_compare_sql,
            {"owner_id": OWNER_ID, "compare_resume_id": COMPARE_RESUME_ID, "compare_resume_v2_id": COMPARE_RESUME_V2_ID,
             "resume_compare_external_id": RESUME_COMPARE_EXTERNAL_ID},
            RESUME_COMPARE_BARRIER_ID,
        )
        if marker_count(compare_outputs, "CI_RESUME_COMPARE=done") != 2:
            print("Concurrent automatic searches seeded by different résumé versions did not both finish.")
            for output in compare_outputs:
                print(output[-2500:])
            return 1

        # Replacement and automatic search both lock résumé-family rows in
        # version order. They must finish without deadlock and preserve the
        # exact compared versions even when a newer version is added at once.
        resume_replace_sql = """
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.resume_id', :'compare_resume_v2_id', false);
        select set_config('candid_ci.other_resume_id', :'compare_resume_id', false);
        select set_config('candid_ci.external_id', :'resume_replace_external_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker) values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.worker', :'worker', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Concurrent replacement/search barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          if current_setting('candid_ci.worker')::integer = 1 then
            perform public.record_job_search_with_resume_selection(
              current_setting('candid_ci.owner_id')::uuid,
              current_setting('candid_ci.resume_id')::uuid,
              jsonb_build_array(jsonb_build_object(
                'source','CI','externalId',current_setting('candid_ci.external_id'),
                'title','Synthetic Replacement Race','company','CI','location','Remote',
                'description','Synthetic concurrent replacement and search','url','https://example.test/replace-race',
                'workplace','remote','fitScore',76,'originalFitScore',76,'eligibilityPenalty',0,
                'eligibilityPenalties','[]'::jsonb,'eligibilityAssessment','{}'::jsonb,'recommendation','maybe',
                'reasons',jsonb_build_array('synthetic'),'gaps','[]'::jsonb,'requiredSkills','[]'::jsonb,
                'preferredSkills','[]'::jsonb,'uncertainties','[]'::jsonb,
                'resumeId',current_setting('candid_ci.resume_id'),
                'recommendedResumeId',current_setting('candid_ci.resume_id'),
                'resumeScores',jsonb_build_array(
                  jsonb_build_object('resumeId',current_setting('candid_ci.resume_id'),'originalFitScore',76,'fitScore',76,
                    'eligibilityPenalty',0,'recommendation','maybe','eligibilityAssessment','{}'::jsonb,
                    'reasons',jsonb_build_array('synthetic'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb),
                  jsonb_build_object('resumeId',current_setting('candid_ci.other_resume_id'),'originalFitScore',70,'fitScore',70,
                    'eligibilityPenalty',0,'recommendation','maybe','eligibilityAssessment','{}'::jsonb,
                    'reasons',jsonb_build_array('synthetic'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb))
              )), 'automatic'
            );
            raise notice 'CI_RESUME_REPLACE=search';
          else
            perform set_config('request.jwt.claim.sub', current_setting('candid_ci.owner_id'), false);
            perform public.create_resume_version('CI comparison replacement', 'Custom', 'Synthetic replacement résumé',
              current_setting('candid_ci.resume_id')::uuid);
            raise notice 'CI_RESUME_REPLACE=created';
          end if;
        end;
        $$;
        """
        replacement_outputs = run_pair(
            resume_replace_sql,
            {"owner_id": OWNER_ID, "compare_resume_id": COMPARE_RESUME_ID,
             "compare_resume_v2_id": COMPARE_RESUME_V2_ID, "resume_replace_external_id": RESUME_REPLACE_EXTERNAL_ID},
            RESUME_REPLACE_BARRIER_ID,
        )
        if marker_count(replacement_outputs, "CI_RESUME_REPLACE=search") != 1 or marker_count(
            replacement_outputs, "CI_RESUME_REPLACE=created"
        ) != 1:
            print("Concurrent automatic search and immutable résumé replacement did not both finish.")
            for output in replacement_outputs:
                print(output[-2500:])
            return 1
        code, output = psql(
            "select count(*), max(version), count(*) filter (where id in (:'compare_resume_id', :'compare_resume_v2_id')) "
            "from public.resumes where user_id = :'owner_id' and series_id = :'compare_series_id';",
            {"owner_id": OWNER_ID, "compare_series_id": COMPARE_SERIES_ID,
             "compare_resume_id": COMPARE_RESUME_ID, "compare_resume_v2_id": COMPARE_RESUME_V2_ID},
        )
        if code or output.strip() != "3|3|2":
            print("Concurrent comparison and replacement did not preserve both historical résumé versions.")
            print(output[-2500:])
            return code or 1

        resume_default_search_sql = """
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.resume_id', :'compare_resume_id', false);
        select set_config('candid_ci.other_resume_id', :'compare_resume_v2_id', false);
        select set_config('candid_ci.external_id', :'resume_default_search_external_id', false);
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker) values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.worker', :'worker', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Concurrent default/search barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          if current_setting('candid_ci.worker')::integer = 1 then
            perform public.record_job_search_with_resume_selection(
              current_setting('candid_ci.owner_id')::uuid,
              current_setting('candid_ci.resume_id')::uuid,
              jsonb_build_array(jsonb_build_object(
                'source','CI','externalId',current_setting('candid_ci.external_id'),
                'title','Synthetic Default Race','company','CI','location','Remote',
                'description','Synthetic concurrent default selection and search','url','https://example.test/default-race',
                'workplace','remote','fitScore',76,'originalFitScore',76,'eligibilityPenalty',0,
                'eligibilityPenalties','[]'::jsonb,'eligibilityAssessment','{}'::jsonb,'recommendation','maybe',
                'reasons',jsonb_build_array('synthetic'),'gaps','[]'::jsonb,'requiredSkills','[]'::jsonb,
                'preferredSkills','[]'::jsonb,'uncertainties','[]'::jsonb,
                'resumeId',current_setting('candid_ci.resume_id'),
                'recommendedResumeId',current_setting('candid_ci.resume_id'),
                'resumeScores',jsonb_build_array(
                  jsonb_build_object('resumeId',current_setting('candid_ci.resume_id'),'originalFitScore',76,'fitScore',76,
                    'eligibilityPenalty',0,'recommendation','maybe','eligibilityAssessment','{}'::jsonb,
                    'reasons',jsonb_build_array('synthetic'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb),
                  jsonb_build_object('resumeId',current_setting('candid_ci.other_resume_id'),'originalFitScore',70,'fitScore',70,
                    'eligibilityPenalty',0,'recommendation','maybe','eligibilityAssessment','{}'::jsonb,
                    'reasons',jsonb_build_array('synthetic'),'gaps','[]'::jsonb,'uncertainties','[]'::jsonb))
              )), 'automatic'
            );
            raise notice 'CI_RESUME_DEFAULT_SEARCH=search';
          else
            perform public.set_default_resume(current_setting('candid_ci.other_resume_id')::uuid);
            raise notice 'CI_RESUME_DEFAULT_SEARCH=default';
          end if;
        end;
        $$;
        """
        default_search_outputs = run_pair(
            resume_default_search_sql,
            {"owner_id": OWNER_ID, "compare_resume_id": COMPARE_RESUME_ID,
             "compare_resume_v2_id": COMPARE_RESUME_V2_ID,
             "resume_default_search_external_id": RESUME_DEFAULT_SEARCH_EXTERNAL_ID},
            RESUME_DEFAULT_SEARCH_BARRIER_ID,
        )
        if marker_count(default_search_outputs, "CI_RESUME_DEFAULT_SEARCH=search") != 1 or marker_count(
            default_search_outputs, "CI_RESUME_DEFAULT_SEARCH=default"
        ) != 1:
            print("Concurrent search persistence and default résumé selection did not both finish.")
            for output in default_search_outputs:
                print(output[-2500:])
            return 1
        code, output = psql(
            "select count(*) from public.resumes where user_id = :'owner_id' and is_default;",
            {"owner_id": OWNER_ID},
        )
        if code or output.strip() != "1":
            print("Concurrent search persistence and default selection did not preserve one default résumé.")
            print(output[-2500:])
            return code or 1
        scenario_pass("résumé comparison, replacement, and default-selection races")

        scenario_start("agent quota reservation race")
        quota_sql = """
        set role service_role;
        select set_config('candid_ci.owner_id', :'quota_owner_id', false);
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
            raise notice 'CI_QUOTA=blocked retry_after=%', reservation->>'retry_after';
          else
            raise exception 'Unexpected quota response: %', reservation;
          end if;
        end;
        $$;
        """
        code, output = psql(
            "select count(*) filter (where status = 'running' and created_at > clock_timestamp() - interval '5 minutes'), "
            "count(*) filter (where created_at > clock_timestamp() - interval '1 minute'), "
            "count(*) from public.agent_runs where user_id = :'quota_owner_id' and operation = 'run-agent';",
            {"quota_owner_id": QUOTA_OWNER_ID},
        )
        if code or output.strip() != "0|0|0":
            print("Agent quota fixture did not start isolated: expected no active, minute, or daily reservations.")
            print(f"Fixture: role=service_role per_minute=1 per_day=10 initial_active/minute/day={output.strip()!r}")
            return code or 1
        print("Agent quota fixture: role=service_role limits=1/minute,10/day initial_active/minute/day=0/0/0.")
        quota_outputs = run_pair(quota_sql, {"quota_owner_id": QUOTA_OWNER_ID}, QUOTA_BARRIER_ID)
        if marker_count(quota_outputs, "CI_QUOTA=reserved") != 1 or marker_count(
            quota_outputs, "CI_QUOTA=blocked"
        ) != 1:
            print("Concurrent quota calls did not yield exactly one reservation and one rejection.")
            print("Expected response: one run_id and one retry_after; rejection is not treated as success twice.")
            for output in quota_outputs:
                print(output[-2000:])
            return 1
        code, output = psql(
            "select count(*) filter (where status = 'running' and created_at > clock_timestamp() - interval '5 minutes'), "
            "count(*) filter (where created_at > clock_timestamp() - interval '1 minute'), "
            "count(*) from public.agent_runs where user_id = :'quota_owner_id' and operation = 'run-agent';",
            {"quota_owner_id": QUOTA_OWNER_ID},
        )
        if code or output.strip() != "1|1|1":
            print("Agent quota counters did not finish at the expected one reservation.")
            print(f"Final active/minute/day={output.strip()!r}")
            return code or 1
        print("Agent quota final counters: active/minute/day=1/1/1; one reservation and one retry_after rejection.")
        scenario_pass("agent quota reservation race")

        scenario_start("duplicate authenticated application creation race")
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
        scenario_pass("duplicate authenticated application creation race")

        scenario_start("concurrent application approval and edit revision race")
        prepare_revision_sql = """
        set role authenticated;
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        select set_config('candid_ci.job_id', :'job_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        do $$
        declare app public.applications;
        begin
          select * into app from public.applications
            where user_id = current_setting('request.jwt.claim.sub')::uuid
              and job_id = current_setting('candid_ci.job_id')::uuid;
          app := public.transition_application(app.id, app.revision, 'preparing');
          app := public.save_application_draft(app.id, app.revision, current_setting('candid_ci.resume_id')::uuid,
            'Race approved draft', 'Race approved cover letter');
          app := public.transition_application(app.id, app.revision, 'ready_for_review');
        end;
        $$;
        select id::text || '|' || revision::text from public.applications
          where user_id = current_setting('request.jwt.claim.sub')::uuid
            and job_id = current_setting('candid_ci.job_id')::uuid;
        """
        code, output = psql(prepare_revision_sql, {"owner_id": OWNER_ID, "job_id": JOB_ID, "resume_id": RESUME_ID})
        if code:
            print("Could not prepare the synthetic approval/edit race:")
            print(output[-3000:])
            return code
        revision_fixture = output.strip().splitlines()[-1].split("|")
        if len(revision_fixture) != 2 or not re.fullmatch(r"[0-9a-f-]{36}", revision_fixture[0]) or not revision_fixture[1].isdigit():
            print("Could not read the isolated application ID and revision for the approval/edit race.")
            print(output[-3000:])
            return 1
        application_revision_sql = """
        set role authenticated;
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker)
        values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.application_id', :'application_id', false);
        select set_config('candid_ci.application_revision', :'application_revision', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        select set_config('candid_ci.worker', :'worker', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
          application_id uuid := current_setting('candid_ci.application_id')::uuid;
          application_revision integer := current_setting('candid_ci.application_revision')::integer;
          worker integer := current_setting('candid_ci.worker')::integer;
          changed public.applications;
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Application revision barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          perform pg_sleep(0.05);
          begin
            if worker = 1 then
              changed := public.transition_application(application_id, application_revision, 'approved');
              raise notice 'CI_REVISION_APPROVAL=accepted';
            else
              changed := public.save_application_draft(application_id, application_revision,
                current_setting('candid_ci.resume_id')::uuid, 'Concurrent edited draft', 'Concurrent edited letter');
              raise notice 'CI_REVISION_EDIT=accepted';
            end if;
          exception when serialization_failure then
            if worker = 1 then raise notice 'CI_REVISION_APPROVAL=stale';
            else raise notice 'CI_REVISION_EDIT=stale'; end if;
          end;
        end;
        $$;
        """
        revision_outputs = run_pair(application_revision_sql, {
            "owner_id": OWNER_ID, "resume_id": RESUME_ID,
            "application_id": revision_fixture[0], "application_revision": revision_fixture[1],
        }, APPLICATION_REVISION_BARRIER_ID)
        accepted_revision_calls = marker_count(revision_outputs, "=accepted")
        stale_revision_calls = marker_count(revision_outputs, "=stale")
        if accepted_revision_calls != 1 or stale_revision_calls != 1:
            print("Concurrent approval and draft-edit RPCs did not serialize to one accepted and one stale revision.")
            for output in revision_outputs:
                print(output[-2000:])
            return 1
        code, output = psql(
            "select status::text || '|' || draft_version::text || '|' || coalesce(approved_draft_version::text, 'none') || '|' || draft_resume "
            "from public.applications where id = :'application_id';",
            {"application_id": revision_fixture[0]},
        )
        if code or output.strip() not in {
            "approved|1|1|Race approved draft",
            "preparing|2|none|Concurrent edited draft",
        }:
            print("Concurrent approval/edit left a mismatched approval and draft version.")
            print(output[-2000:])
            return code or 1
        scenario_pass("concurrent approval and draft edit serialized to one revision; stale write rejected")

        persist_edit_sql = """
        set role authenticated;
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        select set_config('candid_ci.application_id', :'application_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        do $$
        declare
          application_id uuid := current_setting('candid_ci.application_id')::uuid;
          original_resume_id uuid := current_setting('candid_ci.resume_id')::uuid;
          app public.applications;
        begin
          select * into app from public.applications where id = application_id;
          if app.status = 'preparing' then
            app := public.transition_application(app.id, app.revision, 'ready_for_review');
            app := public.transition_application(app.id, app.revision, 'approved');
          elsif app.status <> 'approved' then
            raise exception 'Unexpected application state before persisted edit: %', app.status;
          end if;
          app := public.save_application_draft(app.id, app.revision, original_resume_id,
            'Reload-visible edited draft', 'Reload-visible edited letter');
        end;
        $$;
        """
        code, output = psql(persist_edit_sql, {
            "owner_id": OWNER_ID, "application_id": revision_fixture[0], "resume_id": RESUME_ID,
        })
        if code:
            print("Could not save the post-approval persistence fixture:")
            print(output[-2500:])
            return code
        code, output = psql(
            "select status::text || '|' || draft_version::text || '|' || coalesce(approved_draft_version::text, 'none') "
            "|| '|' || draft_resume from public.applications where id = :'application_id';",
            {"application_id": revision_fixture[0]},
        )
        persisted_edit = re.fullmatch(r"preparing\|[2-3]\|none\|Reload-visible edited draft", output.strip())
        if code or persisted_edit is None:
            print("A fresh database read did not observe the edited, unapproved draft revision.")
            print(output[-2000:])
            return code or 1
        scenario_pass("post-approval edit persisted as a new unapproved revision on a fresh database connection")

        code, output = psql(
            "set role authenticated; select set_config('request.jwt.claim.sub', :'owner_id', false); select public.set_default_resume(:'library_resume_id'::uuid);",
            {"owner_id": OWNER_ID, "library_resume_id": LIBRARY_RESUME_ID},
        )
        if code:
            print("Could not prepare résumé-library concurrency fixtures:")
            print(output[-3000:])
            return code

        scenario_start("résumé version, reference, search, archival, and deletion races")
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

        # The persistence RPC holds an active résumé row share-lock through the
        # job-match write. A concurrent family deletion must either observe the
        # new reference and archive the family, or win first and make persistence
        # reject the now-inactive version. It must never leave a new match bound
        # to a deleting version.
        resume_search_sql = """
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.resume_id', :'search_resume_id', false);
        select set_config('candid_ci.external_id', :'search_external_id', false);
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker) values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.worker', :'worker', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Concurrent search/delete barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          if current_setting('candid_ci.worker')::integer = 1 then
            begin
              perform public.record_job_search_with_resume_selection(
                current_setting('candid_ci.owner_id')::uuid,
                current_setting('candid_ci.resume_id')::uuid,
                jsonb_build_array(jsonb_build_object(
                  'source','CI','externalId',current_setting('candid_ci.external_id'),
                  'title','Synthetic Search Race','company','CI','location','Remote',
                  'description','Synthetic concurrent résumé persistence fixture','url','https://example.test/search-race',
                  'workplace','remote','fitScore',70,'originalFitScore',70,'eligibilityPenalty',0,
                  'eligibilityPenalties','[]'::jsonb,'eligibilityAssessment','{}'::jsonb,
                  'recommendation','maybe','reasons',jsonb_build_array('synthetic'),'gaps','[]'::jsonb,
                  'requiredSkills','[]'::jsonb,'preferredSkills','[]'::jsonb,'uncertainties','[]'::jsonb
                )), 'manual'
              );
              raise notice 'CI_RESUME_SEARCH=persisted';
            exception when sqlstate '42501' then raise notice 'CI_RESUME_SEARCH=blocked'; end;
          else
            if public.begin_resume_family_delete(current_setting('candid_ci.resume_id')::uuid)->>'action' = 'archived' then
              raise notice 'CI_RESUME_SEARCH=delete-archived';
            else
              raise notice 'CI_RESUME_SEARCH=delete-pending';
            end if;
          end if;
        end;
        $$;
        """
        resume_search_outputs = run_pair(
            resume_search_sql,
            {"owner_id": OWNER_ID, "search_resume_id": SEARCH_RESUME_ID, "search_external_id": SEARCH_EXTERNAL_ID},
            SEARCH_BARRIER_ID,
        )
        search_persisted = marker_count(resume_search_outputs, "CI_RESUME_SEARCH=persisted")
        search_blocked = marker_count(resume_search_outputs, "CI_RESUME_SEARCH=blocked")
        search_archived = marker_count(resume_search_outputs, "CI_RESUME_SEARCH=delete-archived")
        search_pending = marker_count(resume_search_outputs, "CI_RESUME_SEARCH=delete-pending")
        if not ((search_persisted == 1 and search_archived == 1) or (search_blocked == 1 and search_pending == 1)):
            print("Concurrent résumé search persistence and family deletion did not serialize safely.")
            for output in resume_search_outputs:
                print(output[-2500:])
            return 1
        if search_persisted:
            code, output = psql(
                "select count(*) from public.job_matches jm join public.resumes r on r.id = jm.resume_id where jm.user_id = :'owner_id' and r.id = :'search_resume_id' and r.archived_at is not null and r.deletion_pending_at is null;",
                {"owner_id": OWNER_ID, "search_resume_id": SEARCH_RESUME_ID},
            )
            if code or output.strip() != "1":
                print("Résumé search/deletion race did not preserve and archive the persisted match reference.")
                print(output[-2500:])
                return code or 1
        else:
            code, output = psql(
                "set role authenticated; select set_config('request.jwt.claim.sub', :'owner_id', false); select public.finalize_resume_family_delete(:'search_resume_id'::uuid);",
                {"owner_id": OWNER_ID, "search_resume_id": SEARCH_RESUME_ID},
            )
            if code:
                print("Could not finalize the résumé whose concurrent search was rejected:")
                print(output[-2500:])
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
        scenario_pass("résumé version, reference, search, archival, and deletion races")

        scenario_start("shared provider request-budget races")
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
            begin;
            do $$
            begin
              if exists (select 1 from public.jsearch_quota_windows)
                or exists (select 1 from public.job_provider_source_controls where provider = 'jsearch')
                or not exists (select 1 from public.job_provider_controls where provider = 'jsearch'
                  and not enabled and permission_status = 'review_required' and subscription_expires_at is null) then
                raise exception 'JSearch concurrency requires a fresh isolated database';
              end if;
            end;
            $$;
            update public.job_provider_controls
            set enabled = true, permission_status = 'verified',
              subscription_expires_at = clock_timestamp() + interval '10 days'
            where provider = 'jsearch';
            insert into public.job_provider_source_controls (
              provider, source_key, display_name, permission_status, permission_basis, permission_expires_at, reviewed_at
            ) values ('jsearch', 'synthetic race publisher', 'Synthetic Race Publisher', 'verified',
              'synthetic test fixture', clock_timestamp() + interval '5 days', clock_timestamp());
            insert into public.jsearch_quota_windows (quota_window, request_limit)
            values (tstzrange(clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 hour', '[)'), 1);
            commit;
            """
        )
        if code:
            print("Could not prepare the synthetic JSearch quota cycle:")
            print(output[-3000:])
            return code
        jsearch_fixture_ready = True
        outputs = run_pair(provider_sql,
            {"owner_id": OWNER_ID, "budget_window": "provider_cycle", "provider": "jsearch"}, str(uuid.uuid4()))
        if marker_count(outputs, "CI_PROVIDER=reserved:provider_cycle") != 1 or marker_count(
            outputs, "CI_PROVIDER=blocked:provider_cycle"
        ) != 1:
            print("Concurrent JSearch reservations did not enforce the provider cycle budget.")
            for result in outputs:
                print(result[-2000:])
            return 1

        scenario_pass("shared provider request-budget races")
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

        scenario_start("Jobicy shared refresh-lease race")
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
        scenario_pass("Jobicy shared refresh-lease race")

        scenario_start("USAJOBS and JSearch shared refresh-lease races")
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

        provider_lease_sql = """
        set role service_role;
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.provider', :'provider', false);
        select set_config('candid_ci.cache_key', :'cache_key', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker)
        values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        do $$
        declare claim jsonb; deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then raise exception 'Concurrent provider lease barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          perform pg_sleep(0.05);
          claim := public.claim_job_provider_snapshot(
            current_setting('candid_ci.owner_id')::uuid, current_setting('candid_ci.provider'), current_setting('candid_ci.cache_key'));
          if claim->>'action' = 'refresh' and claim->>'lease_id' is not null then
            raise notice 'CI_PROVIDER_LEASE=refresh';
          elsif claim->>'action' = 'refreshing' then
            raise notice 'CI_PROVIDER_LEASE=refreshing';
          else
            raise exception 'Unexpected concurrent provider snapshot claim: %', claim->>'action';
          end if;
        end;
        $$;
        """
        for provider in ("usajobs", "jsearch"):
            outputs = run_pair(provider_lease_sql,
                {"owner_id": OWNER_ID, "cache_key": USAJOBS_CACHE_KEY, "provider": provider}, str(uuid.uuid4()))
            if marker_count(outputs, "CI_PROVIDER_LEASE=refresh\n") != 1 or marker_count(
                outputs, "CI_PROVIDER_LEASE=refreshing"
            ) != 1:
                print(f"Concurrent {provider} snapshot claims did not produce exactly one refresh lease.")
                for result in outputs:
                    print(result[-2000:])
                return 1

        scenario_pass("USAJOBS and JSearch shared refresh-lease races")
        scenario_start("USAJOBS deadline and deferred-commit races")
        code, output = psql(
            """
            with deadline as (
              select to_char((clock_timestamp() + interval '8 seconds') at time zone 'UTC',
                'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') as close_at
            )
            update public.jobs j set provider_expires_at = deadline.close_at::timestamptz,
              provider_metadata = jsonb_build_object('applicationCloseDate', deadline.close_at)
            from deadline where j.id = :'usajobs_lifecycle_job_id';
            """,
            {"usajobs_lifecycle_job_id": USAJOBS_LIFECYCLE_JOB_ID},
        )
        if code:
            print("Could not prepare the USAJOBS application deadline race:")
            print(output[-2500:])
            return code
        deadline_race_sql = {
        1: """
        set role service_role;
        insert into public.ci_concurrency_barrier (barrier_id, worker) values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.usajobs_job_id', :'usajobs_lifecycle_job_id', false);
        do $$
        declare deadline timestamptz; wait_until timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= wait_until then raise exception 'USAJOBS deadline race barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          select provider_expires_at into deadline from public.jobs
            where id = current_setting('candid_ci.usajobs_job_id')::uuid for update;
          -- The session-level advisory lock is a barrier proving that the
          -- provider owns the canonical row lock before the application RPC
          -- starts. It is explicitly released after the DO statement commits.
          perform pg_catalog.pg_advisory_lock(pg_catalog.hashtextextended(
            current_setting('candid_ci.barrier_id'), 0));
          raise notice 'CI_USAJOBS_PROVIDER_LOCK=acquired deadline=% wall=% transaction=% statement=%',
            deadline, clock_timestamp(), transaction_timestamp(), statement_timestamp();
          perform pg_sleep(greatest(0, extract(epoch from (deadline + interval '0.05 seconds' - clock_timestamp()))));
          begin
            update public.jobs set provider_expires_at = clock_timestamp() - interval '1 millisecond'
              where id = current_setting('candid_ci.usajobs_job_id')::uuid;
            raise exception 'USAJOBS invalid provider deadline update unexpectedly succeeded';
          exception when check_violation then
            raise notice 'CI_USAJOBS_UPDATE=blocked';
          end;
          raise notice 'CI_USAJOBS_PROVIDER_TRANSACTION=committing wall=% deadline=%', clock_timestamp(), deadline;
        end;
        $$;
        select 'CI_USAJOBS_PROVIDER_LOCK=released=' || pg_catalog.pg_advisory_unlock(
          pg_catalog.hashtextextended(current_setting('candid_ci.barrier_id'), 0))::text
          || ' wall=' || clock_timestamp()::text;
        """,
        2: """
        \\set VERBOSITY verbose
        \\set ON_ERROR_STOP off
        set role authenticated;
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        insert into public.ci_concurrency_barrier (barrier_id, worker) values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.usajobs_job_id', :'usajobs_lifecycle_job_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        begin;
        do $$
        declare wait_until timestamptz := clock_timestamp() + interval '10 seconds';
          deadline timestamptz; call_started timestamptz; call_returned timestamptz;
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= wait_until then raise exception 'USAJOBS deadline race barrier timed out'; end if;
            perform pg_sleep(0.02);
          end loop;
          -- A failed try-lock proves the other session has already locked the
          -- canonical job row and published its session-level barrier.
          loop
            exit when not pg_catalog.pg_try_advisory_lock(pg_catalog.hashtextextended(
              current_setting('candid_ci.barrier_id'), 0));
            perform pg_catalog.pg_advisory_unlock(pg_catalog.hashtextextended(
              current_setting('candid_ci.barrier_id'), 0));
            if clock_timestamp() >= wait_until then raise exception 'USAJOBS provider-lock barrier timed out'; end if;
            perform pg_sleep(0.01);
          end loop;
          raise notice 'CI_USAJOBS_PROVIDER_LOCK=observed-held wall=% transaction=% statement=%',
            clock_timestamp(), transaction_timestamp(), statement_timestamp();
          select provider_expires_at into deadline from public.jobs
            where id = current_setting('candid_ci.usajobs_job_id')::uuid;
          call_started := clock_timestamp();
          raise notice 'CI_USAJOBS_APPLICATION_CALL=started deadline=% wall=% transaction=% statement=%',
            deadline, call_started, transaction_timestamp(), statement_timestamp();
          perform public.create_application(current_setting('candid_ci.usajobs_job_id')::uuid,
            current_setting('candid_ci.resume_id')::uuid);
          call_returned := clock_timestamp();
          raise notice 'CI_USAJOBS_RPC=returned wall=% deadline=% wait_seconds=%', call_returned, deadline,
            extract(epoch from (call_returned - call_started));
          if call_started >= deadline or call_returned <= deadline then
            raise exception 'USAJOBS application did not wait across its authoritative close deadline';
          end if;
          -- Emit the attempt marker through PostgreSQL's NOTICE stream before
          -- COMMIT. A client-side stdout echo can be buffered and appear out of
          -- order relative to PostgreSQL's stderr diagnostics in CI logs.
          raise notice 'CI_USAJOBS_COMMIT=attempted';
        end;
        $$;
        \\echo CI_USAJOBS_PRECOMMIT_ERROR=:ERROR
        \\echo CI_USAJOBS_PRECOMMIT_SQLSTATE=:SQLSTATE
        commit;
        \\echo CI_USAJOBS_COMMIT_ERROR=:ERROR
        \\echo CI_USAJOBS_COMMIT_SQLSTATE=:SQLSTATE
        """,
        }
        deadline_race_outputs = run_pair(deadline_race_sql, {
            "owner_id": OWNER_ID, "resume_id": RESUME_ID,
            "usajobs_lifecycle_job_id": USAJOBS_LIFECYCLE_JOB_ID,
        }, USAJOBS_LIFECYCLE_BARRIER_ID)
        if marker_count(deadline_race_outputs, "CI_USAJOBS_PROVIDER_LOCK=acquired") != 1 or marker_count(
            deadline_race_outputs, "CI_USAJOBS_PROVIDER_LOCK=observed-held"
        ) != 1 or marker_count(
            deadline_race_outputs, "CI_USAJOBS_UPDATE=blocked"
        ) != 1 or marker_count(deadline_race_outputs, "CI_USAJOBS_PROVIDER_LOCK=released") != 1:
            print("Concurrent USAJOBS provider update did not hold and release the canonical row lock as expected.")
            for result in deadline_race_outputs:
                print(result[-2500:])
            return 1
        application_output = deadline_race_outputs[1]
        if not expected_usajobs_deadline_commit_rejection(application_output):
            print("USAJOBS application transaction did not fail through the deferred deadline check at commit.")
            print("Expected create_application to return, then SQLSTATE 23514 at transaction commit.")
            print(application_output[-4000:])
            return 1
        code, output = psql(
            "select count(*) from public.applications where user_id = :'owner_id' and job_id = :'usajobs_lifecycle_job_id';",
            {"owner_id": OWNER_ID, "usajobs_lifecycle_job_id": USAJOBS_LIFECYCLE_JOB_ID},
        )
        if not usajobs_application_count_is_zero(code, output):
            print("Concurrent USAJOBS deadline race persisted an application after expiry.")
            print(output[-2000:])
            return code or 1
        scenario_pass("USAJOBS deadline wait: COMMIT rejected with SQLSTATE 23514; independent application count=0")

        # Exercise the separate boundary where preparation succeeds before
        # close, but the transaction remains open until after the deadline.
        code, output = psql(
            """
            with deadline as (
              select to_char((clock_timestamp() + interval '5 seconds') at time zone 'UTC',
                'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') as close_at
            )
            update public.jobs j set provider_expires_at = deadline.close_at::timestamptz,
              provider_metadata = jsonb_build_object('applicationCloseDate', deadline.close_at)
            from deadline where j.id = :'usajobs_lifecycle_job_id';
            """,
            {"usajobs_lifecycle_job_id": USAJOBS_LIFECYCLE_JOB_ID},
        )
        if code:
            print("Could not prepare the USAJOBS prepare-before-close transaction case:")
            print(output[-2500:])
            return code
        prepare_then_expire_sql = """
        \\set VERBOSITY verbose
        \\set ON_ERROR_STOP off
        set role authenticated;
        select set_config('request.jwt.claim.sub', :'owner_id', false);
        select set_config('candid_ci.usajobs_job_id', :'usajobs_lifecycle_job_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        begin;
        do $$
        declare deadline timestamptz; app public.applications; call_started timestamptz; prepared_at timestamptz;
        begin
          select provider_expires_at into deadline from public.jobs
            where id = current_setting('candid_ci.usajobs_job_id')::uuid;
          call_started := clock_timestamp();
          if call_started >= deadline then raise exception 'USAJOBS fixture expired before preparation'; end if;
          raise notice 'CI_USAJOBS_APPLICATION_CALL=started deadline=% wall=% transaction=% statement=%',
            deadline, call_started, transaction_timestamp(), statement_timestamp();
          app := public.create_application(current_setting('candid_ci.usajobs_job_id')::uuid,
            current_setting('candid_ci.resume_id')::uuid);
          app := public.save_application_draft(app.id, app.revision,
            current_setting('candid_ci.resume_id')::uuid, 'Synthetic pending résumé draft',
            'Synthetic pending cover letter');
          prepared_at := clock_timestamp();
          if prepared_at >= deadline then raise exception 'USAJOBS preparation did not complete before close'; end if;
          raise notice 'CI_USAJOBS_RPC=returned wall=% deadline=%', prepared_at, deadline;
          raise notice 'CI_USAJOBS_PREPARED=before-close deadline=% wall=% transaction=% statement=%',
            deadline, prepared_at, transaction_timestamp(), statement_timestamp();
          perform pg_sleep(greatest(0, extract(epoch from (deadline + interval '0.05 seconds' - clock_timestamp()))));
          raise notice 'CI_USAJOBS_PREPARED=after-close wall=%', clock_timestamp();
          raise notice 'CI_USAJOBS_COMMIT=attempted';
        end;
        $$;
        \\echo CI_USAJOBS_PRECOMMIT_ERROR=:ERROR
        \\echo CI_USAJOBS_PRECOMMIT_SQLSTATE=:SQLSTATE
        commit;
        \\echo CI_USAJOBS_COMMIT_ERROR=:ERROR
        \\echo CI_USAJOBS_COMMIT_SQLSTATE=:SQLSTATE
        """
        code, output = psql(prepare_then_expire_sql, {
            "owner_id": OWNER_ID, "resume_id": RESUME_ID,
            "usajobs_lifecycle_job_id": USAJOBS_LIFECYCLE_JOB_ID,
        })
        if (
            code
            or not expected_usajobs_deadline_commit_rejection(
                output
            )
            or "CI_USAJOBS_PREPARED=before-close" not in output
            or "CI_USAJOBS_PREPARED=after-close" not in output
        ):
            print("USAJOBS preparation created before close was not rejected when its transaction committed after close.")
            print(output[-4000:])
            return code or 1
        code, output = psql(
            "select count(*) from public.applications where user_id = :'owner_id' and job_id = :'usajobs_lifecycle_job_id';",
            {"owner_id": OWNER_ID, "usajobs_lifecycle_job_id": USAJOBS_LIFECYCLE_JOB_ID},
        )
        if not usajobs_application_count_is_zero(code, output):
            print("USAJOBS prepare-before-close race persisted an application after expiry.")
            print(output[-2000:])
            return code or 1
        scenario_pass("USAJOBS prepare-before-close: COMMIT rejected with SQLSTATE 23514; independent application count=0")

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

        scenario_pass("USAJOBS deadline and deferred-commit races")
        scenario_start("Himalayas search persistence and retention redaction race")
        himalayas_redaction_sql = """
        set role service_role;
        insert into public.ci_concurrency_barrier (barrier_id, worker)
        values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        select set_config('candid_ci.external_id', :'himalayas_external_id', false);
        select set_config('candid_ci.himalayas_job_id', :'himalayas_job_id', false);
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
            begin
              insert into public.applications (user_id, job_id, resume_id)
              values (current_setting('candid_ci.owner_id')::uuid,
                current_setting('candid_ci.himalayas_job_id')::uuid,
                current_setting('candid_ci.resume_id')::uuid);
              raise notice 'CI_HIMA_APPLICATION=created';
            exception when check_violation then
              raise notice 'CI_HIMA_APPLICATION=rejected';
            end;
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
            "himalayas_job_id": HIMALAYAS_JOB_ID,
            "himalayas_external_id": HIMALAYAS_EXTERNAL_ID,
            "himalayas_agent_external_id": HIMALAYAS_AGENT_EXTERNAL_ID,
            "himalayas_agent_job_id": HIMALAYAS_AGENT_JOB_ID,
            "himalayas_agent_run_id": HIMALAYAS_AGENT_RUN_ID,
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
        if marker_count(himalayas_outputs, "CI_HIMA_APPLICATION=") != 1:
            print("Concurrent application creation did not produce exactly one created-or-rejected result.")
            for result in himalayas_outputs:
                print(result[-2000:])
            return 1
        code, output = psql(
            """
            select count(*) || '|' || case when coalesce(bool_and(
              job_title_snapshot = 'Synthetic delayed role'
              and company_snapshot = 'Synthetic Employer'
              and source_attribution_snapshot = 'Himalayas'
              and application_url_snapshot = 'https://jobs.example.test/application'
            ), true) then '1' else '0' end
            from public.applications where job_id = :'himalayas_job_id';
            """,
            {"himalayas_job_id": HIMALAYAS_JOB_ID},
        )
        if code or output.strip() not in {"0|1", "1|1"}:
            print("Concurrent creation/redaction did not preserve an exact private application snapshot.")
            print(output[-2000:])
            return code or 1

        scenario_pass("Himalayas search persistence and retention redaction race")
        scenario_start("Himalayas agent persistence and retention redaction race")
        code, output = psql(
            "select count(*) from public.job_matches where user_id = :'owner_id' and job_id = :'himalayas_agent_job_id';",
            {"owner_id": OWNER_ID, "himalayas_agent_job_id": HIMALAYAS_AGENT_JOB_ID},
        )
        if code or output.strip() != "1":
            print("Synthetic Himalayas agent fixture is missing its owner-bound job match prerequisite.")
            print(output[-2000:])
            return code or 1

        himalayas_agent_sql = """
        set role service_role;
        insert into public.ci_concurrency_barrier (barrier_id, worker)
        values (:'barrier_id', :'worker');
        select set_config('candid_ci.barrier_id', :'barrier_id', false);
        select set_config('candid_ci.owner_id', :'owner_id', false);
        select set_config('candid_ci.resume_id', :'resume_id', false);
        select set_config('candid_ci.external_id', :'himalayas_agent_external_id', false);
        select set_config('candid_ci.himalayas_agent_job_id', :'himalayas_agent_job_id', false);
        select set_config('candid_ci.himalayas_agent_run_id', :'himalayas_agent_run_id', false);
        select set_config('candid_ci.worker', :'worker', false);
        do $$
        declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
        begin
          while (select count(*) from public.ci_concurrency_barrier
            where barrier_id = current_setting('candid_ci.barrier_id')::uuid) < 2 loop
            if clock_timestamp() >= deadline then
              raise exception 'Concurrent Himalayas agent-draft barrier timed out';
            end if;
            perform pg_sleep(0.02);
          end loop;
          if current_setting('candid_ci.worker') = '1' then
            perform public.persist_agent_result(
              current_setting('candid_ci.owner_id')::uuid,
              current_setting('candid_ci.himalayas_agent_run_id')::uuid,
              current_setting('candid_ci.resume_id')::uuid,
              'completed', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb,
              jsonb_build_array(jsonb_build_object(
                'job', jsonb_build_object(
                  'id', current_setting('candid_ci.himalayas_agent_job_id')::uuid,
                  'fitScore', 72, 'recommendation', 'apply',
                  'reasons', jsonb_build_array('Synthetic candidate fit'),
                  'gaps', '[]'::jsonb, 'uncertainties', '[]'::jsonb
                ),
                'assessment', jsonb_build_object('assessment', 'Synthetic assessment', 'verdict', 'proceed'),
                'draft', jsonb_build_object('resume', 'Synthetic private agent draft', 'cover_letter', 'Synthetic private letter')
              ))
            );
            raise notice 'CI_HIMA_AGENT=persisted';
          else
            perform public.redact_himalayas_listing_content(
              array[current_setting('candid_ci.external_id')], clock_timestamp()
            );
            raise notice 'CI_HIMA_AGENT=redacted';
          end if;
        end;
        $$;
        """
        himalayas_agent_outputs = run_pair(himalayas_agent_sql, {
            "owner_id": OWNER_ID,
            "resume_id": RESUME_ID,
            "himalayas_agent_external_id": HIMALAYAS_AGENT_EXTERNAL_ID,
            "himalayas_agent_job_id": HIMALAYAS_AGENT_JOB_ID,
            "himalayas_agent_run_id": HIMALAYAS_AGENT_RUN_ID,
        }, HIMALAYAS_AGENT_BARRIER_ID)
        if marker_count(himalayas_agent_outputs, "CI_HIMA_AGENT=") != 2:
            print("Concurrent Himalayas agent persistence and redaction did not both complete.")
            for result in himalayas_agent_outputs:
                print(result[-2000:])
            return 1
        code, output = psql(
            """
            select (select count(*) from public.jobs where source = 'Himalayas'
              and external_id = :'himalayas_agent_external_id' and description <> '') as active_content,
              (select count(*) from public.himalayas_listing_tombstones
              where external_id_hash = encode(pg_catalog.sha256(convert_to(:'himalayas_agent_external_id', 'UTF8')), 'hex')) as tombstone,
              (select count(*) from public.agent_run_jobs where run_id = :'himalayas_agent_run_id'
                and job_id = :'himalayas_agent_job_id' and provider_listing_redacted_at is not null
                and fit_score = 0 and original_fit_score = 0 and eligibility_penalty = 0
                and eligibility_penalties = '[]'::jsonb and eligibility_assessment = '{}'::jsonb
                and recommendation = 'maybe' and reasons = '{}' and gaps = '{}' and uncertainties = '{}'
                and assessment = 'Listing details removed after provider retention review.' and verdict = 'review'
                and draft_resume = 'Synthetic private agent draft' and draft_cover_letter = 'Synthetic private letter'
                and num_nonnulls(job_title_snapshot, company_snapshot, source_attribution_snapshot, application_url_snapshot) in (0, 4)
                and (job_title_snapshot is null or job_title_snapshot = 'Synthetic agent race role')
                and (company_snapshot is null or company_snapshot = 'Synthetic Agent Employer')
                and (source_attribution_snapshot is null or source_attribution_snapshot = 'Himalayas')
                and (application_url_snapshot is null or application_url_snapshot = 'https://jobs.example.test/agent-application')) as sanitized_drafts;
            """,
            {"himalayas_agent_external_id": HIMALAYAS_AGENT_EXTERNAL_ID,
             "himalayas_agent_run_id": HIMALAYAS_AGENT_RUN_ID,
             "himalayas_agent_job_id": HIMALAYAS_AGENT_JOB_ID},
        )
        if code or output.strip() != "0|1|1":
            print("Concurrent Himalayas agent persistence and redaction left active content or an actionable draft.")
            for result in himalayas_agent_outputs:
                print(result[-2000:])
            print(output[-2000:])
            return code or 1
        scenario_pass("Himalayas agent persistence and retention redaction race")

        scenario_start("account deletion barrier waits for an in-flight user write")
        account_code, account_first, account_second = run_account_deletion_race(OWNER_ID, RESUME_ID)
        if (
            account_code
            or "CI_ACCOUNT_DELETE_LOCK_HELD" not in account_first
            or "CI_ACCOUNT_DELETE_WRITE=rejected-after-barrier" not in account_second
            or "ERROR:" in account_first + account_second
        ):
            print("Account deletion did not serialize with an in-flight user write.")
            print(account_first[-2500:])
            print(account_second[-2500:])
            return account_code or 1
        code, output = psql(
            "select count(*) from public.account_deletion_locks where user_id = :'owner_id';",
            {"owner_id": OWNER_ID},
        )
        if code or output.strip() != "1":
            print("Account deletion barrier was not persisted after the in-flight write completed.")
            print(output[-2000:])
            return code or 1
        scenario_pass("account deletion barrier waits for an in-flight user write")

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
        print("PASS: concurrent Himalayas search persistence and closure redaction cannot restore active listing content.")
        print("PASS: concurrent Himalayas agent-draft persistence and closure redaction leave only sanitized history.")
        print("PASS: simultaneous version creation and default selection preserved sequence and single-default invariants.")
        print("PASS: simultaneous archival and deletion serialized without unsafe file or history removal.")
        print("PASS: persistent rows confirm exactly one run, one application, and one final monthly provider reservation.")
        return 0
    finally:
        if jsearch_fixture_ready:
            code, output = psql(
                """
                begin;
                delete from public.job_provider_query_cache where provider = 'jsearch' and cache_key = :'cache_key';
                delete from public.job_provider_request_budget where provider = 'jsearch';
                delete from public.jsearch_quota_windows;
                delete from public.job_provider_source_controls
                where provider = 'jsearch' and source_key = 'synthetic race publisher';
                update public.job_provider_controls
                set enabled = false, permission_status = 'review_required', subscription_expires_at = null
                where provider = 'jsearch';
                commit;
                """, {"cache_key": USAJOBS_CACHE_KEY},
            )
            if code:
                raise RuntimeError(f"Could not remove the isolated JSearch fixtures: {output[-3000:]}")
        psql(
            "delete from public.himalayas_listing_tombstones where external_id_hash in (encode(pg_catalog.sha256(convert_to(:'himalayas_external_id', 'UTF8')), 'hex'), encode(pg_catalog.sha256(convert_to(:'himalayas_agent_external_id', 'UTF8')), 'hex')); delete from public.job_provider_query_cache where provider = 'usajobs' and cache_key = :'usajobs_cache_key'; delete from auth.users where id in (:'owner_id', :'quota_owner_id'); delete from public.jobs where id in (:'job_id', :'himalayas_job_id', :'himalayas_agent_job_id') or external_id in (:'himalayas_external_id', :'himalayas_agent_external_id'); delete from public.job_provider_request_budget where provider in ('adzuna','usajobs'); update public.job_provider_controls set enabled = false, permission_status = 'legacy_active', requests_per_minute = 6, requests_per_day = 40, requests_per_month = 1200, cooldown_until = null where provider = 'adzuna'; update public.job_provider_controls set enabled = false, permission_status = 'review_required', requests_per_minute = 1, requests_per_day = 24, requests_per_month = 744, minimum_refresh_interval_seconds = 3600, cooldown_until = null where provider = 'jobicy'; update public.job_provider_controls set enabled = false, permission_status = 'review_required', requests_per_minute = 6, requests_per_day = 200, requests_per_month = 3000, minimum_refresh_interval_seconds = 900, cooldown_until = null where provider = 'usajobs'; update public.job_provider_feed_cache set records = '[]'::jsonb, refreshed_at = null, refresh_lease_until = null, refresh_lease_id = null, next_refresh_at = null where provider = 'jobicy'; drop table if exists public.ci_concurrency_barrier;",
            {"owner_id": OWNER_ID, "quota_owner_id": QUOTA_OWNER_ID, "job_id": JOB_ID, "himalayas_job_id": HIMALAYAS_JOB_ID, "himalayas_external_id": HIMALAYAS_EXTERNAL_ID, "himalayas_agent_job_id": HIMALAYAS_AGENT_JOB_ID, "himalayas_agent_external_id": HIMALAYAS_AGENT_EXTERNAL_ID, "usajobs_cache_key": USAJOBS_CACHE_KEY},
        )


if __name__ == "__main__":
    raise SystemExit(main())
