"""Regression tests for the Supautils runtime verifier."""

from __future__ import annotations

import importlib.util
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch


VERIFIER_PATH = Path(__file__).with_name("verify-supautils.py")
SPEC = importlib.util.spec_from_file_location("verify_supautils", VERIFIER_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("Could not load the Supautils verifier module.")
verify_supautils = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = verify_supautils
SPEC.loader.exec_module(verify_supautils)


OBSERVED_CI_LIBRARY_PATH = (
    "/nix/store/3pfk5yi75mjz1qjc899ydfdhda9ipvaj-postgresql-and-plugins-17.6/"
    "lib/supautils.so"
)


def successful_probe_output() -> str:
    return "\n".join(
        [
            "9876",
            "SET",
            "authenticated",
            "ERROR:  42501: permission denied for table " + verify_supautils.PROBE_TABLE,
            "HINT:  Grant the required privileges to the current role with: GRANT SELECT ON public." + verify_supautils.PROBE_TABLE + " TO authenticated;",
            "ERROR:  42501: permission denied for function " + verify_supautils.PROBE_FUNCTION,
            "9876",
            verify_supautils.SURVIVED_MARKER,
        ]
    )


class SupautilsVerifierTests(unittest.TestCase):
    def test_accepts_library_path_observed_in_ci(self) -> None:
        self.assertTrue(verify_supautils.is_supautils_library_path(OBSERVED_CI_LIBRARY_PATH))

    def test_rejects_non_library_paths(self) -> None:
        for path in ("", "supautils.so", "/nix/store/supautils.so.old", "/tmp/other.so"):
            with self.subTest(path=path):
                self.assertFalse(verify_supautils.is_supautils_library_path(path))

    def test_accepts_permission_errors_and_same_session_survival(self) -> None:
        pids = verify_supautils.verify_permission_probe_output(successful_probe_output())
        self.assertEqual(pids, ("9876", "9876"))

    def test_authenticator_uses_container_tcp_password_without_passing_it_to_runner(self) -> None:
        with patch.object(verify_supautils, "run") as run_mock:
            verify_supautils.docker_psql(
                "isolated-db",
                "authenticator",
                "SELECT 1;",
                tcp_password=True,
            )

        command = run_mock.call_args.args[0]
        shell_script = command[-1]
        self.assertEqual(command[0:5], ["docker", "exec", "-i", "--user", "postgres"])
        self.assertIn('export PGPASSWORD="$POSTGRES_PASSWORD";', shell_script)
        self.assertIn("export PGCONNECT_TIMEOUT=5;", shell_script)
        self.assertIn('case "$db_host" in 127.*|::1)', shell_script)
        self.assertIn('-h "$db_host"', shell_script)
        self.assertIn("-w", shell_script)
        self.assertNotIn("example-secret", shell_script)
        self.assertEqual(subprocess.run(["sh", "-n", "-c", shell_script], check=False).returncode, 0)

    def test_rejects_wrong_sqlstate(self) -> None:
        output = successful_probe_output().replace("42501", "XX000")
        with self.assertRaisesRegex(ValueError, "SQLSTATE 42501"):
            verify_supautils.verify_permission_probe_output(output)

    def test_rejects_probe_running_as_the_wrong_role(self) -> None:
        output = successful_probe_output().replace("\nauthenticated\n", "\nservice_role\n")
        with self.assertRaisesRegex(ValueError, "current_user=authenticated"):
            verify_supautils.verify_permission_probe_output(output)

    def test_rejects_missing_supautils_hint(self) -> None:
        output = "\n".join(
            line for line in successful_probe_output().splitlines() if not line.startswith("HINT:")
        )
        with self.assertRaisesRegex(ValueError, "enhanced hint"):
            verify_supautils.verify_permission_probe_output(output)

    def test_rejects_backend_change_after_denial(self) -> None:
        output = successful_probe_output().replace("\n9876\nCI_BACKEND", "\n9877\nCI_BACKEND")
        with self.assertRaisesRegex(ValueError, "same PostgreSQL backend"):
            verify_supautils.verify_permission_probe_output(output)

    def test_rejects_missing_same_session_marker(self) -> None:
        output = successful_probe_output().replace(verify_supautils.SURVIVED_MARKER, "")
        with self.assertRaisesRegex(ValueError, "did not continue"):
            verify_supautils.verify_permission_probe_output(output)


if __name__ == "__main__":
    unittest.main()
