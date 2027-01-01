from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from scripts.ci import run_database_restoration_rehearsal as rehearsal


REPOSITORY = Path(__file__).resolve().parents[2]


class RestorationRehearsalUnitTests(unittest.TestCase):
    def test_current_release_has_exact_baseline_and_pending_migration_counts(self):
        files = rehearsal.migration_files(REPOSITORY)
        self.assertEqual(len(files[: rehearsal.BASELINE_MIGRATION_COUNT]), 16)
        self.assertEqual(len(files[rehearsal.BASELINE_MIGRATION_COUNT :]), 4)
        self.assertEqual(
            tuple(path.name for path in files[rehearsal.BASELINE_MIGRATION_COUNT :]),
            rehearsal.EXPECTED_POST_BASELINE_MIGRATIONS,
        )

    def test_rehearsal_refuses_hosted_or_ambiguous_database_credentials(self):
        for key in rehearsal.FORBIDDEN_CONNECTION_ENV:
            with self.subTest(key=key), self.assertRaises(rehearsal.RehearsalError):
                rehearsal.assert_local_only_environment({key: "configured"})
        rehearsal.assert_local_only_environment({})

    def test_schema_normalizer_removes_dump_noise_and_keeps_ddl(self):
        first = (
            b"-- PostgreSQL database dump\n-- Dumped by pg_dump version 17\n"
            b"\\restrict token-one\nCREATE TABLE sample (id integer);\n"
            b"-- preserved source comment\n\\unrestrict token-one\n"
        )
        second = (
            b"-- PostgreSQL database dump\n-- Dumped by pg_dump version 17\n"
            b"\\restrict token-two\nCREATE TABLE sample (id integer);\n"
            b"-- preserved source comment\n\\unrestrict token-two\n"
        )
        self.assertEqual(rehearsal.normalize_schema_dump(first), rehearsal.normalize_schema_dump(second))
        self.assertNotEqual(
            rehearsal.normalize_schema_dump(first),
            rehearsal.normalize_schema_dump(second.replace(b"id integer", b"id text")),
        )
        self.assertNotEqual(
            rehearsal.normalize_schema_dump(first),
            rehearsal.normalize_schema_dump(second.replace(b"preserved source comment", b"different source comment")),
        )

    def test_project_workspace_contains_only_requested_migration_baseline(self):
        files = rehearsal.migration_files(REPOSITORY)[: rehearsal.BASELINE_MIGRATION_COUNT]
        with tempfile.TemporaryDirectory() as temp:
            project = rehearsal.prepare_project(REPOSITORY, Path(temp) / "isolated", "restoretest", files)
            copied = sorted((project / "supabase" / "migrations").glob("*.sql"))
            self.assertEqual(len(copied), rehearsal.BASELINE_MIGRATION_COUNT)
            self.assertIn("project_id = \"restoretest\"", (project / "supabase" / "config.toml").read_text())
            self.assertTrue((project / "supabase" / ".temp" / "postgres-version").is_file())

    def test_workflow_requires_explicit_manual_opt_in(self):
        workflow = (REPOSITORY / ".github/workflows/database-verification.yml").read_text()
        self.assertIn("run_restoration_rehearsal:", workflow)
        self.assertIn("default: false", workflow)
        self.assertIn("github.event_name == 'workflow_dispatch' && inputs.run_restoration_rehearsal", workflow)

    def test_harness_has_no_remote_database_command_path(self):
        source = (REPOSITORY / "scripts/ci/run_database_restoration_rehearsal.py").read_text()
        self.assertNotIn('"--remote"', source)
        self.assertIn('"docker", "exec"', source)
        self.assertIn('"SUPABASE_ACCESS_TOKEN"', source)
        self.assertNotIn("candid-fit-finder-backups", source)
        self.assertIn("storage-api", source)

    @patch("scripts.ci.run_database_restoration_rehearsal.subprocess.run")
    def test_temporary_projects_are_stopped_and_their_data_volumes_discarded(self, mock_run):
        mock_run.return_value = Mock(returncode=0)
        rehearsal.stop_project(Path("/tmp/temporary-project"), "restoretest", discard_synthetic_volume=True)
        args = mock_run.call_args.args[0]
        self.assertEqual(args[:4], ["supabase", "stop", "--project-id", "restoretest"])
        self.assertIn("--no-backup", args)

    @patch("scripts.ci.run_database_restoration_rehearsal.subprocess.run")
    def test_cleanup_failure_is_not_silently_accepted(self, mock_run):
        mock_run.return_value = Mock(returncode=1)
        with self.assertRaises(rehearsal.RehearsalError):
            rehearsal.stop_project(Path("/tmp/temporary-project"), "restoretest", discard_synthetic_volume=True)


if __name__ == "__main__":
    unittest.main()
