# Private-beta release reconciliation plan

This is a local planning document. It does not authorize or perform hosted changes.

## Verified local anchors and current limits

| Item | Evidence | Release meaning |
|---|---|---|
| Hosted baseline supplied by owner | `2f6e751` | Use as the isolated release base; a remote branch is not proof of current hosted code. |
| USAJOBS isolated branch | `release/usajobs-hardening` at `13528ebb7b476c2b9ae3b9538a9f0713152838dd` | This is the known CI-verified local release tip. It was based on `2f6e751`; its latest local GitHub workflow was reported successful. Verify remote status and full run again before release. |
| Main development branch | `feature/job-application-agent` at `2f23e23bce6f07449fab4b79c913d5d5f447a9a1` | Contains ongoing private-beta changes and unrelated local work. Do not merge it wholesale into the release. |
| Hosted migrations | Owner-provided audit: 001–016 applied, 017 pending | Reconcile exact SQL and hosted migration ledger before applying anything. |
| Local migration 017 bodies | SHA-256 main `bc0c6680b43d476f91534aa8271251c9855b74d4ca5693479c2114268cb90c7c`; release `aac5e381824a3d8824bc52f048624446356ddf6784b680ed84a54447d2f11d13` | They are not interchangeable. Release 017 validates the final canonical row **after** `INSERT ... ON CONFLICT` and has the CI fixes. Main 017 is a `BEFORE` trigger and rejects valid legacy-compatible upserts before metadata preservation. Retain the release trigger semantics and its tests; never choose by filename alone. |
| New development migrations | `20261229000100_himalayas_provider_metadata_retention.sql` (018), `20261229000200_account_data_lifecycle.sql` (019) | Both remain local/unapplied. 018 hardens Himalayas metadata retention. 019 adds account deletion barriers and guards. |

The clean release worktree was at the specified commit when inspected. No worktree switch, merge, cherry-pick, remote fetch, or hosted query was performed during this task.

## Migration 017 comparison and resolution

The release copy changes the USAJOBS deadline trigger from `BEFORE INSERT/UPDATE` to `AFTER INSERT/UPDATE` and returns `NULL`, so it validates the canonical persisted row after conflict resolution. This preserves valid existing authoritative metadata when a legacy caller omits `providerMetadata`, while rejecting new unverifiable records and bad final rows. Its SQL fixture retains the legacy-compatible upsert assertion. Release concurrency history also includes the corrections for agent quota fixture isolation, psql substitution, transaction-commit deadline checking, and the Himalayas agent `job_matches` fixture. The current development migration body predates these verified corrections; copying it into the release would reintroduce the reported `synthetic-announcement-13` failure.

Release-only SQL/CI evidence includes `supabase/tests/usajobs_provider.sql`, both concurrency harness modules, `.github/workflows/database-verification.yml`, and the final 13528 harness fixture fix. The main worktree has unrelated 339D edits to its Himalayas SQL/concurrency coverage; preserve these as their own 018 work and do not overwrite release tests wholesale. Reconcile by starting from the exact release 017 and release test/harness state, then add 018/019 tests as independent changes and resolve only their explicitly reviewed hunks.

## Release scope matrix

| Scope | Files or change family | Handling |
|---|---|---|
| USAJOBS hardening already isolated/verified | `supabase/migrations/20261227000400_usajobs_deadline_lifecycle.sql`, USAJOBS provider adapter and search gates, provider provenance, USAJOBS SQL/Edge tests, concurrency harness, database workflow, provider docs | Preserve release tip 13528; re-run CI on the proposed final branch. Keep provider disabled unless separately authorized. |
| Himalayas retention correction (018) | `supabase/migrations/20261229000100_himalayas_provider_metadata_retention.sql`, modified Himalayas SQL regression, `docs/himalayas-provider.md`, direct retention race coverage | Add after reconciled 017 in a separate reviewed release change. Existing aggregate audit showed zero populated metadata rows; do not claim hosted historical data cleanup without new aggregate verification. |
| Account lifecycle (019) | `supabase/migrations/20261229000200_account_data_lifecycle.sql`, `export-account-data` and `delete-account` Edge functions, `_shared/account-endpoint.ts`, `account-data-controls.tsx`, Settings wiring, `supabase/config.toml` function entries, SQL/Edge/concurrency tests, lifecycle docs | Requires 018 then 019 after 017. The local CLI `project_id` is not production. Deploy only from an explicitly verified release checkout and pin CORS to verified HTTPS origins. |
| Private-beta auth/invitation | Existing auth, password recovery, route gating, invite-completion changes and docs | Needed for invite-only beta. Configure production Site URL, redirect allowlist and SMTP first; hosted SMTP is currently absent and Site URL remains localhost per owner audit. |
| Zero-cost assisted mode | `CFF_ZERO_COST_MODE` and shared inference gates across parse/assess/tailor/agent functions and docs/tests | Needed if beta promises no paid LLM use. Set the server-only flag in a separately approved deployment. Frontend cannot override it. Recheck every inference entry point in release CI. |
| Existing matching and provider behavior | Previously committed Steps 338A–338F and existing Jobicy/Himalayas behavior | Preserve. No experimental M17 extractor/NLI/ledger. No provider activation or quota change. |
| Research and generated/local state | `scripts/research/`, `deno.lock` if generated by local checks, `supabase/.branches/`, `supabase/.temp/`, local config/CLI artifacts, local AI research | Exclude from production bundle unless an exact reviewed release dependency is demonstrated. Preserve locally. |
| Unrelated product/content work | README and unrelated UI/test changes | Exclude unless separately reviewed and explicitly selected for beta. Do not stage from this worktree. |

Exact functions expected to deploy for the integrated beta depend on the final scope review. At minimum this includes the changed auth/application frontend bundle, existing inference/search functions changed by 339C, and the two account lifecycle functions. Deploy only functions whose source is present and tested in the isolated release checkout; do not deploy all local source by default.

The development branch also has committed production matching work that is absent from the known 2f6e751 release base: `c70b8a2` degree eligibility, `9aa5503` professional/research experience, `e632da7` technical capability matching, `0b047c1` score transparency, `ba8fc4b` compensation, `7f66f1f` evidence presentation, and `6e85174` alternative degree/experience pathways. These commits should be reviewed as separate, ordered product patches for beta parity, not merged as one branch. Their evaluator/fixture artifacts are not runtime requirements. The `2f23e23` integrated synthetic evaluator commit is evaluation-only and should not enter a production bundle.

The provider search entrypoint is a concrete shared-file conflict: the development version contains compensation normalization and evidence sanitization changes, while the isolated release version contains USAJOBS integration hunks. Build the final file from both reviewed sets of hunks and retain both behaviors; do not copy either whole file. The same rule applies to auth/agent entrypoints changed by zero-cost mode, and to the SQL test and concurrency harness modified by 018/019 work. Provider adapters and provenance helpers should start from release 13528, then receive only independently reviewed retention/privacy changes.

## Compatibility and safe sequencing

1. Freeze a release manifest based on 13528 and compare it against the owner-verified hosted code/version report. A local/remote ref alone cannot establish hosted deployment.
2. Reconcile 017 using the release's `AFTER` trigger and preserve all release SQL/concurrency fixes. Confirm `001–016` ledger hashes/order on the actual project using approved read-only commands.
3. Build a clean release worktree from the verified deployed base plus only selected release commits/patches. Do not merge the feature branch as a whole. Port the auth/zero-cost UI and Edge changes and the account features by file/hunk with tests; retain matching safety code but omit research files.
4. Run migrations 001–019 in a fresh isolated PostgreSQL environment. The tests must cover 017's upsert/deadline race, 018 delayed metadata redaction, and 019 ownership/write-barrier/agent drain/deletion behavior. Run the complete concurrency harness. Require remote CI success before any hosted migration.
5. Before a future production migration, obtain a database backup and verify restore access. Apply reconciled 017, then 018, then 019 only after reviewing the exact SQL and migration ledger. 017 must be applied before newer functions expect its canonical schema. No migration is applied in this work.
6. Deploy schema-compatible Edge Functions first only if they tolerate old schema, otherwise apply the reviewed migration batch before deploying those functions. In either ordering, avoid a window where UI invokes a function against a missing schema. Deploy the application bundle after its functions are available. Keep USAJOBS DB gate and environment flag disabled.
7. Set the verified site URL, HTTPS redirect allowlist, SMTP, `ALLOWED_ORIGINS`, zero-cost server flag, and required server-side secrets under a separately approved change. Never print secret values. Validate sign-up stays closed, anon auth stays off, and invitations only go to the intended tester.
8. Run synthetic smoke tests and aggregate post-deployment checks. Do not use real candidate data for acceptance probes.

Rollback is not symmetric with deployment. A frontend/function rollback is possible only if the old code tolerates the migrated additive schema. Do not roll back by dropping 018/019 after account deletion has begun or after 018 redaction; data removal cannot be reversed. If 017 has been applied, retain its invariant and roll forward with a corrected function rather than restoring a `BEFORE` trigger. Keep USAJOBS disabled while resolving any issue.

## Remaining blockers before private beta

- No production change was made. Confirm exact hosted code/deployment state; verify migrations and Edge Function versions read-only.
- Reconcile and validate migration 017 against the successful isolated release and confirm CI run provenance.
- Run migration 018/019 and account deletion concurrency SQL in isolated CI. Local Docker/hosted PostgreSQL was not used here.
- Verify function secrets by name/presence only and establish inference cost controls without revealing values.
- Configure production HTTPS Site URL, redirect allowlist, SMTP delivery, and CORS after explicit authorization.
- Review backup retention and restore procedures, including account-deletion backup semantics.
- Keep USAJOBS/Adzuna disabled and preserve provider authorization, budgets, and Himalayas retention.
