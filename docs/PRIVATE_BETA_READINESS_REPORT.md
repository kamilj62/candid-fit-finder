# Private Beta Readiness Report

## Scope and starting state

- Repository: `candid-fit-finder-private-beta-release`
- Branch: `release/private-beta`
- JSearch integration started from release commit `4601e58`, three commits ahead of origin. The implementation came from the ten uncommitted files in `feature/jsearch-provider` at `acc5910`.
- The previous readiness review started from `9efa2e1d32273e0b7324ec465b03c9e3bce18f45`.
- Database verification commit `4990eca` on `release/private-beta`, checked on 2026-12-31 using Supabase CLI 3.8.0 and the isolated local project `cff-local-verify`.
- The worktree already contained applicant-name, cover-letter print, compensation, agent, endpoint, and TypeScript changes. They were reviewed and preserved. `wrangler.jsonc` was present as an untracked release configuration and was not edited.
- No development worktree, hosted database, paid API, job application, deployment, or remote Git operation was used.

## Summary

The release worktree passes its local frontend, TypeScript, lint, Edge Function, build, and Python CI unit checks. The applicant-name and compensation safeguards remain in place. A confirmed flow defect was fixed: valid draft and agent requests with an invalid profile name now stop before reserving a per-account operation quota slot.

JSearch is integrated and disabled. The prior ARM64 baseline covered 19 migrations. The integration verification below covers the added provider, the 20-migration chain, and the release regressions. The AMD64 CI workflow, printed PDF output, and end-to-end candidate journey remain open.

## Preserved and reviewed work

- Cover-letter signatures use the authenticated owner’s validated `candidate_profiles.full_name`. Names are not inferred from résumé or email text, and client-supplied identity fields do not establish ownership.
- Manual drafting, application redrafting, and agent drafting share server-side name validation. Missing or invalid names return an actionable profile update prompt. Valid requests are checked before quota reservation.
- Cover-letter printing uses an isolated browser print view, preserves the selected draft text, and sets per-line automatic writing direction. Print controls are hidden in print output. Résumé PDF export remains on its existing path.
- Description-derived pay now requires explicit pay evidence and amount/cadence linkage. ShopBack’s “US$5.5 billion in annual sales” business metric no longer becomes a salary. Saved older extraction metadata is re-evaluated against retained listing data. Provider ranges and source attribution remain intact.
- The TypeScript fixes for dashboard recommendation inputs and the Deno `HeadersInit` declaration remain in place.
- Agent budgets are configured for one search, 20 jobs, four assessments, three drafts, eight tool calls, and a 90-second runtime. Tool adapters pass cancellation signals; search partial results, duplicate removal, malformed responses, assessment failure, and approval boundaries have regression coverage.
- Zero-cost mode fails closed unless the server explicitly sets `CFF_ZERO_COST_MODE=false`. Agent orchestration has no model client; inference and tailoring endpoints also enforce this setting.
- `wrangler.jsonc` was preserved byte-for-byte (SHA-256 `f6c872197e37a00d7ada3fd33f0ac3c794a30d8fb8c3fdc124813c081aeaf3e4`). Its Cloudflare account binding and deployment behavior were not validated.

## Defect fixed during this sprint

`protectedEndpoint` reserved an operation quota slot before the endpoint validated the applicant profile. A candidate with a missing name could consume an agent-run or drafting allowance, then need to retry after updating the profile. A shared owner-scoped preflight now checks profile names for syntactically valid run and draft requests before reserving quota. Endpoint regression tests verify no reservation is made for these name failures.

The README verification instructions also described an obsolete eight-migration workflow. They now match the current nineteen-migration CI workflow and all seven Edge Function entry points.

## Workflow and safety audit

| Area | Evidence and result | Limits |
| --- | --- | --- |
| Registration, sign-in, recovery | Existing auth and recovery unit tests pass, including recovery callback handling. | No email delivery or live Supabase auth flow was exercised. |
| Profile and applicant name | Profile UI supports a full name; shared validation handles Unicode letters and rejects blank, placeholder, email-like, multiline, overlong, and wrong-owner data. | Manual browser entry and assistive-technology review remain. |
| Résumé upload and versions | Extraction, ownership, active-version, immutable-original, and résumé-selection tests pass. Isolated PostgreSQL verified migration compatibility, ownership, version selection, and concurrent writes. | Actual Storage API uploads and object bytes are outside the PostgreSQL-only run. |
| Discovery, relevance, compensation | Mocked provider, ranking, and compensation tests pass. ShopBack regression and legitimate structured/description ranges are covered. | No external provider request was made. |
| Saving, skipping, agent | Existing mocks cover per-run budgets, cancellation propagation, deduplication, skipped candidates, partial results, response validation, and failed assessments. Live PostgreSQL sessions verified quota reservations and duplicate prevention. | The manual browser journey remains pending. |
| Drafting and approval | Server uses the owner profile and original résumé; drafts remain reviewable and do not auto-approve or submit. Existing save and approval behavior is preserved. | No real application was submitted. |
| Applications and interviews | Unit tests cover list, editing, status transitions, approval, and history. Local PostgreSQL tests covered application state, approval isolation, and concurrent duplicate creation. | The manual browser journey remains pending. |
| Unicode PDF | Unit tests cover exact accented, CJK, Arabic, and Devanagari strings, per-line direction, escaping as text, print control visibility rules, and preserving draft state. | Actual rendered PDF could not be verified. No standalone browser executable was installed, and the in-app browser runtime failed to initialize because its referenced browser service module was unavailable. |

## Security and privacy findings

- Edge Functions validate Supabase Auth identity before protected operations and use that identity for résumé/profile queries and RPC ownership arguments. Agent adapters forward the user token and cancellation signal. Client-supplied user IDs, profile names, and budget settings are not authoritative.
- The live SQL suite passed checks for owner access, service-only RPCs, résumé ownership, application approval, and account lifecycle.
- Secret scanning patterns found no private-key, AWS-key, or common paid-provider-key matches in the changed and untracked files. Test credentials are synthetic.
- Edge Function errors are bounded/sanitized in the protected endpoint. Existing resume parsing logs report counts rather than résumé text in the test-observed paths.
- The default Edge Function CORS allowlist is localhost. A beta deployment needs an explicit `ALLOWED_ORIGINS` value for the intended application origin. This was not set or tested here.
- Upload size/type validation and private storage behavior have unit and source coverage. PostgreSQL exercised RLS and the account-deletion Storage write guard. Actual object storage remains outside the database-only run.

## Agent reliability

The production budget is explicit and enforced by the orchestrator. Tool calls are reserved before execution, execution is deadline-bounded, and signals are passed into function calls. Duplicate external job IDs are removed, skipped recommendations are excluded, incomplete provider results remain marked partial, invalid tool responses fail safely, and assessment failures do not automatically authorize drafts. A draft remains `awaiting_approval`; transfer to Applications is a separate explicit action.

The simultaneous PostgreSQL sessions verified quota enforcement, duplicate application rejection, and preserved data under concurrent writes on ARM64. The equivalent AMD64 CI check remains pending for this commit.

## JSearch readiness

The existing JSearch adapter, endpoint wiring, migration, tests, and documentation were transferred into the private beta release. The shared Edge Function merge retained the applicant-name preflight and owner-scoped profile lookup. Migration 020 retains the USAJOBS deadline fence and Himalayas retention behavior. The database workflow and restoration rehearsal now include migration 020 and preserve the account lifecycle migration at position 019.

The supplied OpenWeb Ninja account record confirms `CUSTOM-FREE-2K` is active with 2,000 complimentary requests per month for 90 days, a 1,000-per-hour provider limit, and a hard cap with no automatic upgrades or charges. The account showed 1,999 requests remaining when last checked and lists January 30, 2027 as its next quota reset date. Exact subscription expiration, reset timing and time zone, and the current balance remain unverified.

Each JSearch request charges both the existing UTC limits of 5 per minute, 50 per day and 1,500 per month and a separately verified provider quota window. The provider window is capped at 1,500 and can be set lower for previous account usage. Its reservations survive a UTC rollover. The migration creates neither a quota window nor publisher authorizations. It leaves subscription expiration unset and both activation gates closed. Account capacity must be allocated to this deployment before activation so another consumer cannot independently spend the same balance. See the [JSearch provider guide](jsearch-provider.md).

Only explicit search titles and locations travel to JSearch, and credentials stay server-side. Publisher authorization and current subscription status gate ingestion, cache reads, owner RLS, and saved-job preparation. The three-page limit, bounded timeout, cooldowns, and no-retry behavior remain in effect. Snapshot expiry caps content availability at 24 hours or a shorter authorized TTL. Empty and expired snapshots retain the six-hour refresh fence. The five-minute cleanup removes expired content and match explanations while retaining private drafts. Owner-visible derived explanations can persist until cleanup runs.

### JSearch integration verification

| Check | Result |
| --- | --- |
| Mocked JSearch provider and Edge Function tests | 153 passed across 2 files. |
| Complete Vitest regression suite | 813 passed across 52 files, using synthetic Supabase configuration. |
| TypeScript, ESLint, and Deno | Both TypeScript projects, ESLint, all 7 Deno entry points, and lint across 38 Deno files passed. |
| Production Vite build | Passed. The 571 kB application chunk, 501 kB PDF chunk, and 1.27 MB PDF worker exceed the 500 kB warning threshold. |
| Python CI unit tests | 42 passed, including the updated restoration migration sequence. |
| Local ARM64 database | The running image matched the workflow digest for PostgreSQL 17.6.1.155. Supautils provenance and permission checks passed. All 20 migration versions matched the exact ledger. Résumé and eligibility compatibility checks and all 12 SQL suites passed. |
| Simultaneous PostgreSQL sessions | All 11 scenario groups passed, including the JSearch provider-cycle cap and shared refresh lease, plus USAJOBS commit-time guards, Himalayas retention, and the account deletion barrier. Post-test SQL confirmed JSearch was disabled again with zero quota windows and zero publisher rows, and verified the five-minute retention schedule. |
| Synthetic ARM64 restoration rehearsal | Restored the migration-016 fixture and applied migrations 017–020. Verified the exact ledger, JSearch’s disabled defaults, and the existing ownership, security and lifecycle checks. This PostgreSQL-only run covered Storage metadata. |

The existing dependency link was stale. Application verification temporarily used a writable copy of the adjacent checkout’s installed dependencies after comparing their installed versions with the identical lockfile. The local database ran in an isolated project on its own port using the cached ARM64 image. The restoration rehearsal reached a monitored low of 14.38 GiB, above its 11 GiB cutoff. LiftCheck containers were untouched. The runs used synthetic credentials and fixtures, with no JSearch API key, live JSearch request, hosted database access, or hosting changes.

### Integration files

- Edge Functions and provider code: `supabase/functions/_shared/protected-endpoint.ts`, `supabase/functions/search-jobs/index.ts`, `supabase/functions/search-jobs/providers/types.ts`, `supabase/functions/search-jobs/providers/jsearch.ts`.
- Database and regression tests: `supabase/migrations/20261230000100_jsearch_provider.sql`, `supabase/tests/jsearch_provider.sql`, `tests/jsearch-provider.test.ts`, `tests/edge-functions.test.ts`, `scripts/ci/test-db-concurrency.py`.
- Database CI and restoration: `.github/workflows/database-verification.yml`, `scripts/ci/run_database_restoration_rehearsal.py`, `scripts/ci/test_database_restoration_rehearsal.py`, `scripts/ci/fixtures/database-restoration-verify.sql`.
- Documentation: `README.md`, `docs/jsearch-provider.md`, `docs/PRIVATE_BETA_READINESS_REPORT.md`, `docs/database-restoration-rehearsal.md`.

## Prior release baseline verification results

The earlier readiness review recorded the application check results below using synthetic Supabase values and mocked external services. The ARM64 continuation reran the three Python helper suites and used real, isolated local PostgreSQL for the database checks.

| Command | Result |
| --- | --- |
| `VITE_SUPABASE_URL=https://db.example.test VITE_SUPABASE_PUBLISHABLE_KEY=fixture-publishable-key npm test -- --reporter=dot` | Pass: 51 files, 794 tests |
| `node_modules/.bin/tsc --noEmit -p tsconfig.app.json` | Pass |
| `node_modules/.bin/tsc --noEmit -p tsconfig.node.json` | Pass |
| `npm run lint` | Pass |
| `DENO_DIR=/tmp/cff-beta-deno-cache deno check --no-lock supabase/functions/*/index.ts` | Pass: all seven Edge Function entry points |
| `DENO_DIR=/tmp/cff-beta-deno-cache deno lint supabase/functions` | Pass: 37 files |
| `VITE_SUPABASE_URL=https://db.example.test VITE_SUPABASE_PUBLISHABLE_KEY=fixture-publishable-key npm run build -- --outDir /tmp/cff-private-beta-build-final` | Pass. Vite reports a 571 kB application chunk and a 1.27 MB PDF worker, both above its 500 kB warning threshold. |
| `git diff --check` | Pass |
| `python3 -m unittest discover -s scripts/ci -p 'test_verify_supautils.py'` | Pass: 9 tests |
| `python3 -m unittest discover -s scripts/ci -p 'test_db_concurrency.py'` | Pass: 25 tests |
| `python3 -m unittest discover -s scripts/ci -p 'test_database_restoration_rehearsal.py'` | Pass: 8 tests |

### Local database verification

| Check | Result |
| --- | --- |
| Immutable image provenance and Supautils | Passed in the preceding local setup using Supautils 3.4.0. This continuation confirmed PostgreSQL 17.6 and matched the running Linux ARM64 image for `ghcr.io/supabase/postgres:17.6.1.155` to the locally cached immutable digest specified by the workflow. |
| Migration ledger | All 19 migrations applied in the preceding setup. This continuation matched all 19 live migration timestamps to the workflow's exact list. |
| Résumé and candidate eligibility migration compatibility | Both compatibility scripts passed in the preceding local setup. |
| CI helper unit tests | 42 passed in this continuation, consisting of 9 for Supautils verification, 25 for concurrency helpers, and 8 for restoration planning and safety. |
| Sequential pgTAP run | 11 files and 11 TAP results passed using the workflow's exact file list and `--jobs 1`. Each file reports one TAP result after its SQL assertions complete. |
| Simultaneous-connection harness | All 11 scenario groups passed. Both USAJOBS deadline races rejected the commit with SQLSTATE `23514` and left zero applications. The harness also checked quota races, duplicate applications, résumé concurrency, provider budgets and refresh leases, Himalayas redaction, and the account deletion barrier. |
| Synthetic restoration rehearsal | Passed one complete rehearsal across two temporary local projects. Both started at migration 016. The target schema matched the source export, synthetic data restored, and migrations 017–019 applied. The verification SQL passed the 19-entry ledger, synthetic relationships, ownership and RLS, USAJOBS deadlines, Himalayas metadata clearing, and account-deletion barrier checks. |

The sandbox initially denied access to the Docker socket. Approved Docker access resolved that execution limitation. No application defect was observed in the completed database checks. The concurrency harness was adapted in memory to accept the exact local project ID because its CI entry point requires an ID such as `ci123a1`. The restoration harness used a temporary wrapper and a separate database port to keep the primary local project running. The same rehearsal SQL and pinned image were used, and both temporary projects were cleaned up.

The local run exercised the Linux ARM64 image on an ARM64 Mac. The workflow selects Linux AMD64 on GitHub Actions `ubuntu-24.04` using the pinned multi-architecture index. AMD64 image selection, runner startup, and the workflow result for commit `4990eca` remain to be verified in GitHub Actions. The restoration step is opt-in on manual dispatch. Its PostgreSQL-only checks cover Storage metadata and write barriers. Recovery of actual object bytes and hash verification remain unverified.

Available disk space started at about 18 GiB and reached a monitored low of 16.70 GiB during the rehearsal. The 11 GiB cutoff was never triggered. The primary local container and the original repository configuration were preserved. The run used no hosted database and performed no Docker prune, image deletion, remote Git operation, or deployment.

## Environment configuration

Names identified in source include `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_PRIVATE_BETA`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY` or the legacy `SUPABASE_SERVICE_ROLE_KEY`, `ALLOWED_ORIGINS`, and `CFF_ZERO_COST_MODE`. Provider integrations use server-only keys and activation flags, including Adzuna, USAJOBS, and Himalayas. Keep zero-cost mode enabled for the beta unless external AI use is explicitly approved. No values are included in this report.

## Manual verification checklist

- Register a synthetic beta account, sign in, request password recovery, and complete a reset using the configured local/approved test email flow.
- Add a Unicode full name to the candidate profile. Confirm manual draft, saved application redraft, and agent-generated letter signatures use that exact name. Clear or invalidate it and verify the profile prompt appears without consuming an operation quota.
- Upload two synthetic résumés, confirm the original versions remain unchanged, switch the selected version, and check draft provenance.
- Inspect mocked/local job discovery and verify structured ranges, legitimate description pay, unavailable pay, source links, and skipped jobs.
- Run an agent with synthetic fixtures. Check visible progress, partial search recovery, failure states, cancellation, duplicates, and that no tool continues after the run deadline.
- Save a draft, print it in the supported beta browsers, verify Latin, CJK, Arabic, and Devanagari text and right-to-left paragraphs in the resulting PDF, and confirm print controls are absent. Check the résumé PDF path separately.
- Save and edit a draft, approve a specific revision, verify later edits invalidate approval as intended, and record submission only after the candidate confirms they submitted it. Check interview tracking if enabled in the UI.
- Test keyboard navigation, screen reader labels, responsive layouts, empty/loading/error states, and duplicate-action prevention.

## Deployment and rollback checklist

1. Keep the provider gates and zero-cost setting closed as intended. Confirm CORS origins and required environment variable names with the operator; do not include secrets in client configuration.
2. Keep JSearch disabled until there are reviewed publisher permissions, the exact subscription expiry, a verified reset boundary and current balance, and an allocated provider window. Configure the server key only as part of an approved activation.
3. Confirm the complete Linux AMD64 database workflow and the opt-in restoration rehearsal in GitHub Actions, with the exact release commit and pinned image recorded before a future hosted change.
4. Review backup/PITR and migration sequencing with the database owner before a hosted migration.
5. Verify actual printed PDF output in supported browsers and complete the manual checklist with synthetic accounts before beta activation.
6. Deploy only after an explicit release decision. Roll back application bundles and Edge Function versions using the approved release process. Treat database changes as forward-only unless a separately reviewed restore plan is approved; do not reverse migrations casually.

## Local commits and remaining blockers

The baseline database tests ran at `4990eca`. JSearch verification ran in the uncommitted release worktree based on `4601e58`. Its checkout remains three commits ahead of origin. `wrangler.jsonc` remains untracked and byte-for-byte unchanged.

Remaining release blockers include the Linux AMD64 GitHub Actions run and opt-in restoration rehearsal, real-browser PDF rendering, manual end-to-end browser checks, and a confirmed CORS deployment origin. JSearch requires publisher-specific authorization, the exact subscription expiration and quota reset instant, a current balance and quota allocation, and activation approval. A live provider smoke test and hosted configuration verification remain pending. The build still reports chunk-size warnings.

## Verdict

**External beta activation remains pending.** Local code and ARM64 database checks passed. The AMD64 CI, browser, deployment configuration, and manual workflow checks remain open.
