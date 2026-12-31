from __future__ import annotations

import os
import runpy
import io
import subprocess
import unittest
from unittest.mock import patch


_previous_project_id = os.environ.get("SUPABASE_CI_PROJECT_ID")
os.environ["SUPABASE_CI_PROJECT_ID"] = "ci123a456"
_harness = runpy.run_path(
    os.path.join(os.path.dirname(__file__), "test-db-concurrency.py"),
    run_name="db_concurrency_harness",
)
if _previous_project_id is None:
    os.environ.pop("SUPABASE_CI_PROJECT_ID", None)
else:
    os.environ["SUPABASE_CI_PROJECT_ID"] = _previous_project_id

parse_uuid_text = _harness["parse_uuid_text"]
psql = _harness["psql"]
run_pair = _harness["run_pair"]
run_account_deletion_race = _harness["run_account_deletion_race"]
expected_usajobs_deadline_commit_rejection = _harness["expected_usajobs_deadline_commit_rejection"]
usajobs_application_count_is_zero = _harness["usajobs_application_count_is_zero"]
owner_id = _harness["OWNER_ID"]
quota_owner_id = _harness["QUOTA_OWNER_ID"]

CI_52876007682_OUTPUT = """NOTICE:  00000: CI_USAJOBS_PROVIDER_LOCK=observed-held
NOTICE:  00000: CI_USAJOBS_APPLICATION_CALL=started
NOTICE:  00000: CI_USAJOBS_RPC=returned
NOTICE:  00000: CI_USAJOBS_COMMIT=attempted
CI_USAJOBS_PRECOMMIT_ERROR=false
CI_USAJOBS_PRECOMMIT_SQLSTATE=00000
ERROR:  23514: Closed or unverifiable USAJOBS announcements cannot start or update application preparation
CONTEXT:  PL/pgSQL function public.protect_closed_usajobs_preparation() line 22 at RAISE
LOCATION:  exec_stmt_raise, pl_exec.c:3911
CI_USAJOBS_COMMIT_ERROR=true
CI_USAJOBS_COMMIT_SQLSTATE=23514
"""


class ConcurrencyUuidParsingTests(unittest.TestCase):
    def test_agent_quota_race_has_an_isolated_synthetic_owner(self) -> None:
        self.assertNotEqual(owner_id, quota_owner_id)
        self.assertEqual(parse_uuid_text(quota_owner_id, "quota owner id"), quota_owner_id)

    def test_accepts_valid_psql_variable_names_with_digits(self) -> None:
        completed = subprocess.CompletedProcess([], 0, "", "")
        with patch("subprocess.run", return_value=completed) as run:
            psql("select :compare_resume_v2_id", {
                "compare_resume_v2_id": "2b73798c-3ef1-4e39-83e1-4b2b35e44abe",
            })
        command = run.call_args.args[0]
        self.assertIn("compare_resume_v2_id=2b73798c-3ef1-4e39-83e1-4b2b35e44abe", command)

    def test_rejects_missing_himalayas_job_id_before_postgres(self) -> None:
        sql = "select set_config('candid_ci.himalayas_job_id', :'himalayas_job_id', false);"
        with patch("subprocess.run") as run:
            with self.assertRaisesRegex(ValueError, "himalayas_job_id"):
                psql(sql, {"owner_id": owner_id})
            run.assert_not_called()

    def test_substitutes_himalayas_job_id_when_supplied(self) -> None:
        value = "2b73798c-3ef1-4e39-83e1-4b2b35e44abe"
        completed = subprocess.CompletedProcess([], 0, "", None)
        with patch("subprocess.run", return_value=completed) as run:
            psql("select set_config('candid_ci.himalayas_job_id', :'himalayas_job_id', false);", {
                "himalayas_job_id": value,
            })
        command = run.call_args.args[0]
        self.assertIn(f"himalayas_job_id={value}", command)

    def test_accepts_single_uuid_from_postgres_single_column_output(self) -> None:
        value = "2b73798c-3ef1-4e39-83e1-4b2b35e44abe"
        self.assertEqual(parse_uuid_text(f"\n{value}\n", "resume id"), value)

    def test_rejects_multiline_uuid_budget_and_provider_output_as_one_uuid(self) -> None:
        value = "2b73798c-3ef1-4e39-83e1-4b2b35e44abe"
        representative_psql_output = f"{value}\nminute\nusajobs\n"
        with self.assertRaisesRegex(ValueError, "not exactly one valid UUID"):
            parse_uuid_text(representative_psql_output, "barrier id")
        with self.assertRaisesRegex(ValueError, "not exactly one valid UUID"):
            parse_uuid_text(value + "minute", "barrier id")

    def test_rejects_malformed_uuid_before_building_psql_command(self) -> None:
        value = "2b73798c-3ef1-4e39-83e1-4b2b35e44abe"
        with patch("subprocess.run") as run:
            with self.assertRaisesRegex(ValueError, "not exactly one valid UUID"):
                psql("select 1", {"barrier_id": value + "minute"})
            run.assert_not_called()

    def test_keeps_barrier_uuid_separate_from_budget_and_provider_labels(self) -> None:
        value = "2b73798c-3ef1-4e39-83e1-4b2b35e44abe"
        completed = subprocess.CompletedProcess([], 0, "", "")
        with patch("subprocess.run", return_value=completed) as run:
            psql("select 1", {
                "barrier_id": value,
                "budget_window": "minute",
                "provider": "usajobs",
            })
        command = run.call_args.args[0]
        self.assertIn(f"barrier_id={value}", command)
        self.assertIn("budget_window=minute", command)
        self.assertIn("provider=usajobs", command)

    def test_concurrent_sessions_can_receive_distinct_role_scoped_sql(self) -> None:
        observed: list[tuple[str, str]] = []

        def fake_psql(sql: str, variables: dict[str, str]) -> tuple[int, str]:
            observed.append((variables["worker"], sql))
            return 0, sql

        globals_dict = run_pair.__globals__
        previous_psql = globals_dict["psql"]
        globals_dict["psql"] = fake_psql
        try:
            results = run_pair({1: "set role service_role;", 2: "set role authenticated;"}, {},
                               "2b73798c-3ef1-4e39-83e1-4b2b35e44abe")
        finally:
            globals_dict["psql"] = previous_psql

        self.assertCountEqual(observed, [
            ("1", "set role service_role;"),
            ("2", "set role authenticated;"),
        ])
        self.assertCountEqual(results, ["set role service_role;", "set role authenticated;"])

    def test_psql_captures_stdout_and_stderr_together(self) -> None:
        completed = subprocess.CompletedProcess([], 0, "ordered psql output", None)
        with patch("subprocess.run", return_value=completed) as run:
            code, output = psql("select 1")
        self.assertEqual((code, output), (0, "ordered psql output"))
        self.assertIs(run.call_args.kwargs["stderr"], subprocess.STDOUT)
        self.assertNotIn("capture_output", run.call_args.kwargs)
        self.assertEqual(run.call_args.kwargs["input"], "select 1")
        self.assertNotIn("-c", run.call_args.args[0])


class UsajobsDeadlineCommitHarnessTests(unittest.TestCase):
    def test_exact_ci_52876007682_output_passes(self) -> None:
        self.assertTrue(expected_usajobs_deadline_commit_rejection(CI_52876007682_OUTPUT))

    def test_accepts_single_double_and_tab_whitespace_around_sqlstate(self) -> None:
        expected_error = (
            "ERROR:  23514: Closed or unverifiable USAJOBS announcements cannot start or update application preparation"
        )
        variants = (
            "ERROR: 23514: Closed or unverifiable USAJOBS announcements cannot start or update application preparation",
            "ERROR:  23514: Closed or unverifiable USAJOBS announcements cannot start or update application preparation",
            "ERROR:\t23514:\tClosed or unverifiable USAJOBS announcements cannot start or update application preparation",
        )
        for variant in variants:
            with self.subTest(variant=variant):
                output = CI_52876007682_OUTPUT.replace(expected_error, variant)
                self.assertTrue(expected_usajobs_deadline_commit_rejection(output))

    def test_accepts_error_before_commit_status_marker(self) -> None:
        output = """NOTICE: CI_USAJOBS_APPLICATION_CALL=started deadline=2026-12-29 07:33:44.383+00 wall=2026-12-29 07:33:36.457401+00 transaction=2026-12-29 07:33:36.442+00 statement=2026-12-29 07:33:36.455+00
NOTICE: CI_USAJOBS_RPC=returned wall=2026-12-29 07:33:44.439466+00 deadline=2026-12-29 07:33:44.383+00 wait_seconds=7.982065
NOTICE: CI_USAJOBS_COMMIT=attempted
CI_USAJOBS_PRECOMMIT_ERROR=false
CI_USAJOBS_PRECOMMIT_SQLSTATE=00000
ERROR: 23514: Closed or unverifiable USAJOBS announcements cannot start or update application preparation
CONTEXT: PL/pgSQL function public.protect_closed_usajobs_preparation() line 22 at RAISE
LOCATION: exec_stmt_raise, pl_exec.c:3891
CI_USAJOBS_COMMIT_ERROR=true
CI_USAJOBS_COMMIT_SQLSTATE=23514
"""
        self.assertTrue(expected_usajobs_deadline_commit_rejection(output))

    def test_accepts_ci_observed_status_and_count_before_error(self) -> None:
        output = """NOTICE: CI_USAJOBS_APPLICATION_CALL=started deadline=2026-12-29 07:33:44.383+00 wall=2026-12-29 07:33:36.457401+00
NOTICE: CI_USAJOBS_RPC=returned wall=2026-12-29 07:33:44.439466+00
NOTICE: CI_USAJOBS_COMMIT=attempted
CI_USAJOBS_PRECOMMIT_ERROR=false
CI_USAJOBS_PRECOMMIT_SQLSTATE=00000
CI_USAJOBS_COMMIT_ERROR=true
CI_USAJOBS_COMMIT_SQLSTATE=23514
CI_USAJOBS_APPLICATION_COUNT=0
ERROR: 23514: Closed or unverifiable USAJOBS announcements cannot start or update application preparation
"""
        self.assertTrue(expected_usajobs_deadline_commit_rejection(output))
        self.assertTrue(usajobs_application_count_is_zero(0, "0\n"))

    def test_persisted_count_is_checked_independently(self) -> None:
        self.assertTrue(usajobs_application_count_is_zero(0, "0\n"))
        self.assertFalse(usajobs_application_count_is_zero(1, "0\n"))
        self.assertFalse(usajobs_application_count_is_zero(0, "1\n"))
        self.assertFalse(usajobs_application_count_is_zero(0, "0\nERROR: count query failed\n"))

    def test_rejects_wrong_statement_failure_before_rpc_returns(self) -> None:
        output = """NOTICE: CI_USAJOBS_APPLICATION_CALL=started
ERROR: 23514: Closed or unverifiable USAJOBS announcements cannot start or update application preparation
CI_USAJOBS_PRECOMMIT_ERROR=true
CI_USAJOBS_PRECOMMIT_SQLSTATE=23514
CI_USAJOBS_COMMIT=attempted
CI_USAJOBS_COMMIT_ERROR=true
CI_USAJOBS_COMMIT_SQLSTATE=25P02
"""
        self.assertFalse(expected_usajobs_deadline_commit_rejection(output))

    def test_rejects_precommit_failure_even_if_error_text_matches(self) -> None:
        output = """NOTICE: CI_USAJOBS_APPLICATION_CALL=started
NOTICE: CI_USAJOBS_RPC=returned
NOTICE: CI_USAJOBS_COMMIT=attempted
CI_USAJOBS_PRECOMMIT_ERROR=true
CI_USAJOBS_PRECOMMIT_SQLSTATE=23514
ERROR: 23514: Closed or unverifiable USAJOBS announcements cannot start or update application preparation
CI_USAJOBS_COMMIT_ERROR=false
CI_USAJOBS_COMMIT_SQLSTATE=00000
"""
        self.assertFalse(expected_usajobs_deadline_commit_rejection(output))

    def test_rejects_successful_commit(self) -> None:
        output = """NOTICE: CI_USAJOBS_APPLICATION_CALL=started
NOTICE: CI_USAJOBS_RPC=returned wall=2026-12-29 07:33:44.439466+00
NOTICE: CI_USAJOBS_COMMIT=attempted
CI_USAJOBS_PRECOMMIT_ERROR=false
CI_USAJOBS_PRECOMMIT_SQLSTATE=00000
CI_USAJOBS_COMMIT_ERROR=false
CI_USAJOBS_COMMIT_SQLSTATE=00000
"""
        self.assertFalse(expected_usajobs_deadline_commit_rejection(output))

    def test_rejects_unexpected_sqlstate(self) -> None:
        output = """NOTICE: CI_USAJOBS_APPLICATION_CALL=started
NOTICE: CI_USAJOBS_RPC=returned
CI_USAJOBS_COMMIT=attempted
CI_USAJOBS_PRECOMMIT_ERROR=false
CI_USAJOBS_PRECOMMIT_SQLSTATE=00000
ERROR: 23505: unrelated constraint failure
CI_USAJOBS_COMMIT_ERROR=true
CI_USAJOBS_COMMIT_SQLSTATE=23505
"""
        self.assertFalse(expected_usajobs_deadline_commit_rejection(output))

    def test_rejects_incorrect_error_message_with_expected_sqlstate(self) -> None:
        output = CI_52876007682_OUTPUT.replace(
            "Closed or unverifiable USAJOBS announcements cannot start or update application preparation",
            "Unrelated application constraint failed",
        )
        self.assertFalse(expected_usajobs_deadline_commit_rejection(output))

    def test_rejects_additional_unexpected_sql_error(self) -> None:
        output = """NOTICE: CI_USAJOBS_APPLICATION_CALL=started
NOTICE: CI_USAJOBS_RPC=returned
CI_USAJOBS_COMMIT=attempted
CI_USAJOBS_PRECOMMIT_ERROR=false
CI_USAJOBS_PRECOMMIT_SQLSTATE=00000
ERROR: 23514: Closed or unverifiable USAJOBS announcements cannot start or update application preparation
ERROR: 42601: unrelated syntax error
CI_USAJOBS_COMMIT_ERROR=true
CI_USAJOBS_COMMIT_SQLSTATE=23514
"""
        self.assertFalse(expected_usajobs_deadline_commit_rejection(output))

    def test_rejects_missing_commit_status(self) -> None:
        output = """NOTICE: CI_USAJOBS_APPLICATION_CALL=started
NOTICE: CI_USAJOBS_RPC=returned
NOTICE: CI_USAJOBS_COMMIT=attempted
CI_USAJOBS_PRECOMMIT_ERROR=false
CI_USAJOBS_PRECOMMIT_SQLSTATE=00000
ERROR: 23514: Closed or unverifiable USAJOBS announcements cannot start or update application preparation
"""
        self.assertFalse(expected_usajobs_deadline_commit_rejection(output))

    def test_rejects_missing_rpc_return(self) -> None:
        output = """NOTICE: CI_USAJOBS_APPLICATION_CALL=started
NOTICE: CI_USAJOBS_COMMIT=attempted
CI_USAJOBS_PRECOMMIT_ERROR=false
CI_USAJOBS_PRECOMMIT_SQLSTATE=00000
ERROR: 23514: Closed or unverifiable USAJOBS announcements cannot start or update application preparation
CI_USAJOBS_COMMIT_ERROR=true
CI_USAJOBS_COMMIT_SQLSTATE=23514
"""
        self.assertFalse(expected_usajobs_deadline_commit_rejection(output))


class AccountDeletionConcurrencyHarnessTests(unittest.TestCase):
    def test_second_session_starts_after_first_confirms_row_lock(self) -> None:
        class FakeProcess:
            def __init__(self) -> None:
                self.stdin = io.StringIO()
                self.stdout = io.StringIO("CI_ACCOUNT_DELETE_LOCK_HELD\nfirst committed\n")
                self.returncode = 0

            def wait(self, timeout: float | None = None) -> int:
                return 0

        process = FakeProcess()
        with patch("subprocess.Popen", return_value=process), \
                patch("select.select", return_value=([process.stdout], [], [])), \
                patch("time.monotonic", return_value=0), \
                patch("subprocess.run", return_value=subprocess.CompletedProcess(
                    [], 0, "NOTICE: CI_ACCOUNT_DELETE_WRITE=rejected-after-barrier", ""
                )) as run:
            code, first, second = run_account_deletion_race(
                "2b73798c-3ef1-4e39-83e1-4b2b35e44abe",
                "2b73798c-3ef1-4e39-83e1-4b2b35e44abf",
            )
        self.assertEqual(code, 0)
        self.assertIn("CI_ACCOUNT_DELETE_LOCK_HELD", first)
        self.assertIn("rejected-after-barrier", second)
        self.assertIn("public.begin_account_deletion", run.call_args.kwargs["input"])

    def test_missing_lock_marker_fails_closed(self) -> None:
        class FakeProcess:
            def __init__(self) -> None:
                self.stdin = io.StringIO()
                self.stdout = io.StringIO("synthetic psql error\n")
                self.returncode = 3

            def kill(self) -> None:
                raise AssertionError("Exited process should not be killed")

            def poll(self) -> int | None:
                return self.returncode

            def wait(self, timeout: float | None = None) -> int:
                return self.returncode

        process = FakeProcess()
        with patch("subprocess.Popen", return_value=process), \
                patch("select.select", return_value=([process.stdout], [], [])), \
                patch("time.monotonic", return_value=0):
            with self.assertRaisesRegex(RuntimeError, "did not confirm"):
                run_account_deletion_race(
                    "2b73798c-3ef1-4e39-83e1-4b2b35e44abe",
                    "2b73798c-3ef1-4e39-83e1-4b2b35e44abf",
                )

if __name__ == "__main__":
    unittest.main()
