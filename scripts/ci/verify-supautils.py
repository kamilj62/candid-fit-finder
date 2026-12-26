#!/usr/bin/env python3
"""Verify the pinned Supabase PostgreSQL runtime and its permission-error path."""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import PurePosixPath


EXPECTED_SUPAUTILS_VERSION = "3.4.0"
PROBE_FUNCTION = "ci_supautils_permission_probe"
PROBE_TABLE = "ci_supautils_permission_probe_table"
SURVIVED_MARKER = "CI_BACKEND_SURVIVED_AFTER_PERMISSION_DENIED"


def run(command: list[str], *, input_text: str | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command,
        input=input_text,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        check=False,
    )


def docker_psql(
    container: str,
    role: str,
    sql: str,
    *,
    stop_on_error: bool = True,
    tuples_only: bool = False,
    tcp_password: bool = False,
) -> subprocess.CompletedProcess[str]:
    psql_args = [
        "psql",
        "-X",
        "-U",
        role,
        "-d",
        "postgres",
    ]
    if tcp_password:
        psql_args.extend(["-w", "-h", '"$db_host"'])
    if tuples_only:
        psql_args.extend(["-A", "-t"])
    psql_args.extend(["-v", f"ON_ERROR_STOP={'1' if stop_on_error else '0'}"])

    if tcp_password:
        # Use the container's isolated local DB password without returning it
        # to the runner or putting it in command-line arguments/logs. A
        # non-loopback container address selects the existing host SCRAM rule.
        shell_sql = " ".join(
            [
                "set -eu;",
                ': "${POSTGRES_PASSWORD:?isolated database password is unavailable}";',
                "db_host=$(hostname -i | awk '{print $1}');",
                'export PGPASSWORD="$POSTGRES_PASSWORD";',
                "export PGCONNECT_TIMEOUT=5;",
                "unset POSTGRES_PASSWORD;",
                'case "$db_host" in 127.*|::1) echo "Refusing loopback authentication path" >&2; exit 1;; esac;',
                "exec " + " ".join(psql_args),
            ]
        )
        command = ["docker", "exec", "-i", "--user", "postgres", container, "sh", "-ec", shell_sql]
        return run(command, input_text=sql)

    command = [
        "docker",
        "exec",
        "-i",
        "--user",
        "postgres",
        container,
        "psql",
        *psql_args[1:],
    ]
    return run(command, input_text=sql)


def fail(message: str, detail: str | None = None) -> int:
    print(f"ERROR: {message}", file=sys.stderr)
    if detail:
        print(detail[-4000:], file=sys.stderr)
    return 1


def is_supautils_library_path(path: str) -> bool:
    """Accept the installed library independent of its Nix store directory name."""
    candidate = PurePosixPath(path.strip())
    return candidate.is_absolute() and candidate.name == "supautils.so"


def verify_permission_probe_output(output: str) -> tuple[str, str]:
    function_denial = re.search(
        r"ERROR:\s+42501:\s+permission denied for function " + PROBE_FUNCTION,
        output,
    )
    table_denial = re.search(
        r"ERROR:\s+42501:\s+permission denied for table " + PROBE_TABLE,
        output,
    )
    hint = re.search(
        r"HINT:\s+Grant the required privileges to the current role with:",
        output,
    )
    if not function_denial:
        raise ValueError("Function denial did not return SQLSTATE 42501.")
    if not table_denial or not hint:
        raise ValueError("Table denial did not return SQLSTATE 42501 with Supautils' enhanced hint.")
    if SURVIVED_MARKER not in output:
        raise ValueError("The psql session did not continue after permission denial.")
    if not re.search(r"(?m)^authenticated$", output):
        raise ValueError("The permission checks did not execute with current_user=authenticated.")

    # The probe runs psql with unaligned, tuples-only output, so backend PIDs
    # are standalone numeric rows without depending on psql's table borders.
    backend_pids = [line.strip() for line in output.splitlines() if line.strip().isdigit()]
    if len(backend_pids) != 2 or backend_pids[0] != backend_pids[1]:
        raise ValueError("The same PostgreSQL backend did not survive the denied calls.")
    return backend_pids[0], backend_pids[1]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--container", required=True)
    parser.add_argument("--expected-image-id", required=True)
    args = parser.parse_args()

    image = run(["docker", "inspect", "--format", "{{.Image}}", args.container])
    if image.returncode != 0:
        return fail("Could not inspect the running PostgreSQL container image.", image.stdout)
    if image.stdout.strip() != args.expected_image_id.strip():
        return fail("Running PostgreSQL container does not match the digest-pinned image ID.")
    print("Runtime provenance: container image ID matches the previously pulled immutable digest.")

    # Upstream's pinned image build source selects supautils 3.4.0. That
    # release has no supautils.version GUC, and its bundled Nix store path does
    # not include the extension version. The immutable image digest establishes
    # the build; a Supautils-only permission hint below proves the module loads.
    library = run(
        [
            "docker",
            "exec",
            "--user",
            "postgres",
            args.container,
            "sh",
            "-ec",
            'path="$(find /nix/store -name supautils.so -print -quit)"; '
            'test -f "$path" && test -r "$path" && printf "%s" "$path"',
        ]
    )
    library_path = library.stdout.strip()
    if library.returncode != 0 or not library_path:
        return fail("The pinned image does not contain a readable supautils shared library.", library.stdout)
    if not is_supautils_library_path(library_path):
        return fail("The image does not contain a readable path ending in supautils.so.", library_path)
    print(
        "Library installation: supautils "
        f"{EXPECTED_SUPAUTILS_VERSION} is pinned by the upstream image build source; "
        "readable supautils.so is present in the digest-pinned image."
    )

    setup = docker_psql(
        args.container,
        "postgres",
        f"""CREATE OR REPLACE FUNCTION public.{PROBE_FUNCTION}()
RETURNS integer
LANGUAGE sql
AS 'SELECT 1';
REVOKE ALL ON FUNCTION public.{PROBE_FUNCTION}() FROM PUBLIC, anon, authenticated;
CREATE TABLE public.{PROBE_TABLE} (id integer);
REVOKE ALL ON TABLE public.{PROBE_TABLE} FROM PUBLIC, anon, authenticated;
""",
    )
    if setup.returncode != 0:
        return fail("Could not create the isolated permission-denied regression probe.", setup.stdout)

    # authenticator is an unprivileged login role. The Supabase stack preloads
    # supautils for this role; SET ROLE authenticated reproduces the denied
    # SECURITY DEFINER/RPC privilege path without granting any extra access.
    probe = docker_psql(
        args.container,
        "authenticator",
        f"""\\set VERBOSITY verbose
SELECT pg_backend_pid() AS ci_backend_pid_before;
SET ROLE authenticated;
SELECT current_user;
SELECT * FROM public.{PROBE_TABLE};
SELECT public.{PROBE_FUNCTION}();
SELECT pg_backend_pid() AS ci_backend_pid_after;
SELECT '{SURVIVED_MARKER}' AS result;
""",
        stop_on_error=False,
        tuples_only=True,
        tcp_password=True,
    )
    if probe.returncode != 0:
        return fail("The unprivileged permission-denied probe process failed.", probe.stdout)

    try:
        verify_permission_probe_output(probe.stdout)
    except ValueError as error:
        return fail(str(error), probe.stdout)
    print(
        "Behavior: authenticated role received Supautils' permission hint and SQLSTATE 42501; "
        "the same backend session continued."
    )

    cleanup = docker_psql(
        args.container,
        "postgres",
        f"DROP FUNCTION public.{PROBE_FUNCTION}();\nDROP TABLE public.{PROBE_TABLE};\n",
    )
    if cleanup.returncode != 0:
        return fail("Could not remove the temporary permission-denied probe function.", cleanup.stdout)

    healthy = run(["docker", "exec", args.container, "pg_isready", "-U", "postgres", "-d", "postgres"])
    if healthy.returncode != 0:
        return fail("PostgreSQL did not remain healthy after the permission-denied test.", healthy.stdout)
    final_query = docker_psql(args.container, "postgres", "SELECT 1;\n", tuples_only=True)
    if final_query.returncode != 0 or final_query.stdout.strip() != "1":
        return fail("A fresh PostgreSQL session failed after the permission-denied test.", final_query.stdout)
    print("Health: pg_isready and a fresh SQL query both passed after the probe.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
