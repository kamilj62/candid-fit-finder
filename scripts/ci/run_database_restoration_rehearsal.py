#!/usr/bin/env python3
"""Synthetic-only, local-PostgreSQL restoration rehearsal for GitHub Actions."""

from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile


BASELINE_MIGRATION_COUNT = 16
EXPECTED_MIGRATION_COUNT = 20
POSTGRES_IMAGE_VERSION = "17.6.1.155"
EXPECTED_POST_BASELINE_MIGRATIONS = (
    "20261227000400_usajobs_deadline_lifecycle.sql",
    "20261229000100_himalayas_provider_metadata_retention.sql",
    "20261229000200_account_data_lifecycle.sql",
    "20261230000100_jsearch_provider.sql",
)
EXCLUDED_SERVICES = (
    "gotrue,realtime,storage-api,imgproxy,kong,mailpit,postgrest,"
    "postgres-meta,studio,edge-runtime,logflare,vector,supavisor"
)
FORBIDDEN_CONNECTION_ENV = (
    "SUPABASE_ACCESS_TOKEN",
    "SUPABASE_PROJECT_REF",
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_DB_URL",
    "SUPABASE_DB_PASSWORD",
    "DATABASE_URL",
    "POSTGRES_URL",
    "PGHOST",
    "PGPASSWORD",
    "PGSERVICE",
)


class RehearsalError(RuntimeError):
    pass


def assert_local_only_environment(env: dict[str, str]) -> None:
    configured = [key for key in FORBIDDEN_CONNECTION_ENV if env.get(key)]
    if configured:
        raise RehearsalError("Refusing restoration rehearsal: hosted/database credential environment is present")


def migration_files(repository: Path) -> list[Path]:
    files = sorted((repository / "supabase" / "migrations").glob("*.sql"))
    if len(files) != EXPECTED_MIGRATION_COUNT:
        raise RehearsalError(
            f"Expected exactly {EXPECTED_MIGRATION_COUNT} application migrations; found {len(files)}"
        )
    versions = [path.name[:14] for path in files]
    if any(not re.fullmatch(r"\d{14}", version) for version in versions):
        raise RehearsalError("Migration filenames do not have the expected timestamp prefix")
    if len(set(versions)) != len(versions):
        raise RehearsalError("Migration version prefixes are not unique")
    return files


def normalize_schema_dump(contents: bytes) -> bytes:
    """Remove only pg_dump headers/guard tokens; retain schema and body comments."""
    lines: list[str] = []
    for line in contents.decode("utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped == "--" or stripped == "-- PostgreSQL database dump":
            continue
        if stripped.startswith("-- Dumped from database version ") or stripped.startswith("-- Dumped by pg_dump version "):
            continue
        if stripped.startswith("\\restrict ") or stripped.startswith("\\unrestrict "):
            continue
        lines.append(stripped)
    return ("\n".join(lines) + "\n").encode("utf-8")


def run(args: list[str], cwd: Path, *, stdin: bytes | None = None) -> bytes:
    completed = subprocess.run(
        args,
        cwd=cwd,
        input=stdin,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if completed.returncode != 0:
        executable = Path(args[0]).name
        raise RehearsalError(f"Local rehearsal command failed ({executable}, exit {completed.returncode}); output withheld")
    return completed.stdout


def prepare_project(source_root: Path, destination: Path, project_id: str, migrations: list[Path]) -> Path:
    supabase_dir = destination / "supabase"
    (supabase_dir / "migrations").mkdir(parents=True)
    config = (source_root / "supabase" / "config.toml").read_text(encoding="utf-8")
    config, replacements = re.subn(
        r'(?m)^project_id\s*=\s*"[^"]+"\s*$',
        f'project_id = "{project_id}"',
        config,
        count=1,
    )
    if replacements != 1:
        raise RehearsalError("Could not create an isolated local Supabase project configuration")
    (supabase_dir / "config.toml").write_text(config, encoding="utf-8")
    (supabase_dir / ".temp").mkdir()
    (supabase_dir / ".temp" / "postgres-version").write_text(POSTGRES_IMAGE_VERSION, encoding="ascii")
    for migration in migrations:
        shutil.copyfile(migration, supabase_dir / "migrations" / migration.name)
    return destination


def project_command(project: Path, *args: str, stdin: bytes | None = None) -> bytes:
    return run(["supabase", *args], project, stdin=stdin)


def container_command(project_id: str, *args: str, stdin: bytes | None = None) -> bytes:
    return run(
        ["docker", "exec", "-i", "--user", "postgres", f"supabase_db_{project_id}", *args],
        Path.cwd(),
        stdin=stdin,
    )


def query(project_id: str, sql: str) -> str:
    result = container_command(
        project_id,
        "psql",
        "-X",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "-Atqc",
        sql,
    )
    return result.decode("utf-8").strip()


def dump(project_id: str, *args: str) -> bytes:
    return container_command(
        project_id,
        "pg_dump",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "--no-owner",
        "--no-privileges",
        *args,
    )


def stop_project(project: Path, project_id: str, *, discard_synthetic_volume: bool) -> None:
    args = ["supabase", "stop", "--project-id", project_id]
    if discard_synthetic_volume:
        args.append("--no-backup")
    completed = subprocess.run(
        args,
        cwd=project,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    if completed.returncode != 0:
        raise RehearsalError(f"Could not stop isolated local Supabase project {project_id}")


def main() -> int:
    repository = Path(__file__).resolve().parents[2]
    env = dict(os.environ)
    assert_local_only_environment(env)
    original_project_id = env.get("SUPABASE_CI_PROJECT_ID", "")
    run_id = env.get("GITHUB_RUN_ID", "")
    run_attempt = env.get("GITHUB_RUN_ATTEMPT", "1")
    if not re.fullmatch(r"\d{1,12}", run_id) or not re.fullmatch(r"\d{1,3}", run_attempt):
        raise RehearsalError("A valid GitHub Actions run identifier is required")
    if not re.fullmatch(r"[a-z0-9]{1,20}", original_project_id):
        raise RehearsalError("The workflow's isolated CI project identifier is invalid")

    files = migration_files(repository)
    baseline_files = files[:BASELINE_MIGRATION_COUNT]
    pending_files = files[BASELINE_MIGRATION_COUNT:]
    if len(pending_files) != EXPECTED_MIGRATION_COUNT - BASELINE_MIGRATION_COUNT:
        raise RehearsalError("Expected exactly four post-baseline migrations")
    if tuple(path.name for path in pending_files) != EXPECTED_POST_BASELINE_MIGRATIONS:
        raise RehearsalError("The post-baseline migration sequence differs from the reviewed 017–020 chain")

    source_id = f"rs{run_id}a{run_attempt}"
    target_id = f"rt{run_id}a{run_attempt}"
    if max(map(len, (source_id, target_id))) > 20:
        raise RehearsalError("Generated local project ID exceeds Supabase's supported length")

    original_project = repository
    source_project: Path | None = None
    target_project: Path | None = None
    active_temp_projects: list[tuple[Path, str]] = []
    with tempfile.TemporaryDirectory(prefix="cff-restoration-") as temp_name:
        temp_root = Path(temp_name)
        try:
            source_project = prepare_project(repository, temp_root / "source", source_id, baseline_files)
            target_project = prepare_project(repository, temp_root / "target", target_id, baseline_files)

            print("Stopping the primary CI-only database before starting isolated rehearsal projects.")
            run(["supabase", "stop", "--project-id", original_project_id], repository)
            print("Starting synthetic source database at migration 016.")
            active_temp_projects.append((source_project, source_id))
            project_command(source_project, "start", "--exclude", EXCLUDED_SERVICES)
            project_command(source_project, "db", "reset", "--no-seed")
            source_count = query(
                source_id,
                "select count(*) from supabase_migrations.schema_migrations",
            )
            if source_count != str(BASELINE_MIGRATION_COUNT):
                raise RehearsalError("Synthetic source did not establish exactly sixteen migrations")

            seed_sql = (repository / "scripts/ci/fixtures/database-restoration-seed.sql").read_bytes()
            container_command(
                source_id,
                "psql",
                "-X",
                "-U",
                "postgres",
                "-d",
                "postgres",
                "-v",
                "ON_ERROR_STOP=1",
                "-q",
                "-f",
                "-",
                stdin=seed_sql,
            )
            print("Seeded only synthetic Auth, profile, résumé, job, match, application, and Storage metadata records.")

            schema_export = dump(source_id, "--schema-only", "--schema=public", "--schema=supabase_migrations")
            data_export = dump(
                source_id,
                "--data-only",
                "--table=auth.users",
                "--table=auth.identities",
                "--table=public.candidate_profiles",
                "--table=public.resumes",
                "--table=public.jobs",
                "--table=public.job_matches",
                "--table=public.applications",
                "--table=public.application_events",
                "--table=storage.objects",
            )
            if not schema_export or not data_export:
                raise RehearsalError("Synthetic schema or data export was unexpectedly empty")

            stop_project(source_project, source_id, discard_synthetic_volume=True)
            active_temp_projects.remove((source_project, source_id))
            print("Starting second isolated database and reconstructing the same migration-016 schema.")
            active_temp_projects.append((target_project, target_id))
            project_command(target_project, "start", "--exclude", EXCLUDED_SERVICES)
            project_command(target_project, "db", "reset", "--no-seed")
            target_count = query(
                target_id,
                "select count(*) from supabase_migrations.schema_migrations",
            )
            if target_count != str(BASELINE_MIGRATION_COUNT):
                raise RehearsalError("Synthetic target did not establish exactly sixteen migrations")

            target_schema = dump(target_id, "--schema-only", "--schema=public", "--schema=supabase_migrations")
            if normalize_schema_dump(schema_export) != normalize_schema_dump(target_schema):
                raise RehearsalError("Exported migration-016 schema did not match the independently built target schema")

            container_command(
                target_id,
                "psql",
                "-X",
                "-U",
                "postgres",
                "-d",
                "postgres",
                "-v",
                "ON_ERROR_STOP=1",
                "--single-transaction",
                "-f",
                "-",
                stdin=data_export,
            )
            print("Restored the synthetic data export into the second database; migration history remains at 016.")

            for migration in pending_files:
                shutil.copyfile(migration, target_project / "supabase" / "migrations" / migration.name)
            project_command(target_project, "migration", "up")
            verify_sql = (repository / "scripts/ci/fixtures/database-restoration-verify.sql").read_bytes()
            container_command(
                target_id,
                "psql",
                "-X",
                "-U",
                "postgres",
                "-d",
                "postgres",
                "-v",
                "ON_ERROR_STOP=1",
                "-q",
                "-f",
                "-",
                stdin=verify_sql,
            )
            print("PASS: restored synthetic relationships, ownership, RLS, migration ledger, USAJOBS deadline, Himalayas redaction, and account deletion barrier.")
            print("LIMITATION: Storage API is excluded from this PostgreSQL-only CI service; actual object-byte restore and hash verification were not exercised.")
            return 0
        finally:
            cleanup_errors: list[str] = []
            for project, project_id in reversed(active_temp_projects):
                try:
                    stop_project(project, project_id, discard_synthetic_volume=True)
                except RehearsalError:
                    cleanup_errors.append(project_id)
            if cleanup_errors:
                raise RehearsalError(
                    "Could not remove isolated synthetic project(s): " + ", ".join(cleanup_errors)
                )


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except RehearsalError as error:
        print(f"Restoration rehearsal failed: {error}", file=sys.stderr)
        raise SystemExit(1)
