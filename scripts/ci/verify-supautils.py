#!/usr/bin/env python3
"""Verify the pinned Supabase PostgreSQL runtime and its permission-error path."""

from __future__ import annotations

import argparse
import re
import subprocess
import sys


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
) -> subprocess.CompletedProcess[str]:
    command = [
        "docker",
        "exec",
        "-i",
        "--user",
        "postgres",
        container,
        "psql",
        "-X",
        "-U",
        role,
        "-d",
        "postgres",
    ]
    if tuples_only:
        command.extend(["-A", "-t"])
    command.extend(["-v", f"ON_ERROR_STOP={'1' if stop_on_error else '0'}"])
    return run(command, input_text=sql)


def fail(message: str, detail: str | None = None) -> int:
    print(f"ERROR: {message}", file=sys.stderr)
    if detail:
        print(detail[-4000:], file=sys.stderr)
    return 1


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

    # v3.4.0 does not expose supautils.version (upstream added that GUC in
    # v4.0.0). The Nix store path is tied to the pinned image build; a
    # Supautils-only enhanced permission hint below proves the module is loaded.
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
            'test -n "$path" && test -r "$path" && printf "%s" "$path"',
        ]
    )
    library_path = library.stdout.strip()
    if library.returncode != 0 or not library_path:
        return fail("The pinned image does not contain a readable supautils shared library.", library.stdout)
    if not re.search(r"supautils-3\.4\.0(?:/|$)", library_path) or not library_path.endswith("/supautils.so"):
        return fail("The installed supautils library path does not identify version 3.4.0.", library_path)
    print("Library installation: the image contains the supautils 3.4.0 shared library.")

    loaded = docker_psql(
        args.container,
        "authenticator",
        "SELECT current_setting('supautils.hint_roles', true);\n",
        tuples_only=True,
    )
    if loaded.returncode != 0:
        return fail(
            "Could not inspect a Supautils runtime setting in the authenticator session.",
            loaded.stdout,
        )
    loaded_setting = loaded.stdout.strip().splitlines()[-1] if loaded.stdout.strip() else ""
    if not loaded_setting or loaded_setting.lower() == "null":
        return fail(
            "Supautils did not load for the authenticator session (runtime setting unavailable).",
            loaded.stdout,
        )
    print("Authenticator session has the expected Supautils hook configuration.")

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
SELECT * FROM public.{PROBE_TABLE};
SELECT public.{PROBE_FUNCTION}();
SELECT pg_backend_pid() AS ci_backend_pid_after;
SELECT '{SURVIVED_MARKER}' AS result;
""",
        stop_on_error=False,
    )
    if probe.returncode != 0:
        return fail("The unprivileged permission-denied probe process failed.", probe.stdout)

    state = re.search(r"ERROR:\s+42501:\s+permission denied for function " + PROBE_FUNCTION, probe.stdout)
    if not state:
        return fail("The denied call did not return the expected SQLSTATE 42501.", probe.stdout)
    table_denial = re.search(
        r"ERROR:\s+42501:\s+permission denied for table " + PROBE_TABLE,
        probe.stdout,
    )
    hint = re.search(
        r"HINT:\s+Grant the required privileges to the current role with:",
        probe.stdout,
    )
    if not table_denial or not hint:
        return fail(
            "The unprivileged table denial did not produce Supautils' enhanced permission hint; "
            "the library may not be loaded for authenticator.",
            probe.stdout,
        )
    if SURVIVED_MARKER not in probe.stdout:
        return fail("The probe did not continue in the same psql session after permission denial.", probe.stdout)

    before = re.search(r"ci_backend_pid_before\s*\n[-\s]*\n(\d+)", probe.stdout)
    after = re.search(r"ci_backend_pid_after\s*\n[-\s]*\n(\d+)", probe.stdout)
    if not before or not after or before.group(1) != after.group(1):
        return fail("The PostgreSQL backend did not survive the denied call in the same session.", probe.stdout)
    print("Behavior: unprivileged call returned SQLSTATE 42501 and the same backend session continued.")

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
    final_query = docker_psql(args.container, "postgres", "SELECT 1;\n")
    if final_query.returncode != 0 or not re.search(r"(?m)^1\s*$", final_query.stdout):
        return fail("A fresh PostgreSQL session failed after the permission-denied test.", final_query.stdout)
    print("Health: pg_isready and a fresh SQL query both passed after the probe.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
