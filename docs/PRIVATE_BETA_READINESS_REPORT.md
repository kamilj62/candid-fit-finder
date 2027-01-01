# Private Beta Readiness Report

## Release-readiness sprint from `c096d38`

The following checks were completed after the earlier JSearch and ARM64 database verification. They use production components with isolated local services and synthetic candidate/listing data where a provider would otherwise be required. They do not represent external beta acceptance or hosted configuration verification.

### UI and candidate workflow

- Audited all five workspace sections (Overview, AI Agent, Discover Jobs, Applications, and Profile & Résumés) at 1440, 768, 393, and 320 CSS pixels in the synthetic preview, across populated, empty, loading, and error states. The 80 combinations had no state mismatch or horizontal overflow. Keyboard activation opened recommendations at each width, and expanded recommendation cards stayed within the viewport.
- Audited the authenticated production workspace at all six routes and all four widths (24 route/width combinations). No horizontal overflow was found. Fixed a mobile drawer that could receive focus while closed and could remain modal with body scrolling locked after resizing to desktop. The navigation now becomes inert while closed, restores focus accessibly, and closes on resize or brand navigation. Added regression coverage.
- Checked loading and injected backend-error states in the real app. External Google Fonts could not resolve in the isolated browser, so the existing local/system fallback rendered; the only 400 auth console entry came from the intentional invalid-password recovery check.
- Completed a local browser workflow using Supabase Auth, PostgREST, Storage, and deterministic local Edge Function fixtures. It covered sign-in, profile persistence, two résumé versions, upload rejection, job discovery and duplicate removal, fit comparison, agent persistence, draft preparation, application creation and deduplication, approval, explicit confirmation before recording a synthetic submission, and persistence after reload. Original résumé bytes were unchanged; attempts to overwrite the stored object and extracted text were rejected (HTTP 400 and 403). No external application was submitted.
- Application approvals bind to both the selected immutable résumé ID and `draft_version`. Saving changed materials calls the owner-scoped, revision-checked RPC under a row lock; it increments the draft and application revisions, clears approval metadata, and records an `approval_invalidated` event without deleting prior draft history. Direct authenticated table updates are denied, and submitting with either a stale revision or the current unapproved revision is rejected.
- Added application UI regression coverage: editing draft text immediately clears the candidate's previous submission confirmation; saving an approved draft explains that the changed version needs fresh approval and a new submission confirmation; stale revision errors refresh workspace state. Added SQL checks for read-after-edit invalidation, exact new-version approval, required confirmation, stale and duplicate submissions, authenticated write denial, and preserved history. A two-session local PostgreSQL race between approval and editing produced exactly one accepted write and one `40001` stale-revision rejection, leaving either the approved original revision or the edited unapproved revision. A subsequent edit-after-approval was read on a fresh database connection and remained in `preparing` with approval metadata cleared.
- Fixed the agent history presentation so review-only results no longer claim a draft exists. Fixed the owner profile projection so search eligibility can use the saved location without transmitting that location to a provider query. Regression tests cover both changes.

### Printed documents

- Generated résumé and cover-letter PDFs from the production browser UI using a long synthetic fixture with an unusual Unicode identity, multiple pages, a long unbroken token, mixed writing systems, and a portfolio URL. Both rendered as three-page US Letter PDFs. Inspected page images and extracted text: margins and page breaks remained in bounds, long content and the exact Latin/CJK applicant name remained present, the final signature was present, and the portfolio link remained clickable. The unbroken token wrapped without clipping.
- The browser rendering visibly retained Arabic, Devanagari, and Japanese glyphs, but PDF text extraction did not preserve those strings byte-for-byte. Cross-browser font rendering and assistive-technology reading order remain unverified. Résumé PDF export now uses the browser print view over the rendered résumé structure; Word download and cover-letter print remain available. Print links are URL-scheme checked and raw HTML/remote images are excluded from résumé rendering.

### Regression checks

| Check | Result |
| --- | --- |
| Complete Vitest suite | 820 tests across 52 files passed, including edited-approval feedback, confirmation reset, duplicate UI actions, and stale-revision refresh regressions. |
| TypeScript application and Node projects | Both `tsconfig.app.json` and `tsconfig.node.json` passed after the final fixes. |
| ESLint | Passed. |
| Deno check and lint | All 7 Edge Function entry points checked; 38 files linted. |
| Python CI unit suite | 42 passed. |
| Production build | Passed. Existing chunk-size warning remains for the 571 kB app chunk and 501 kB PDF chunk; the PDF worker is 1.27 MB. |
| Local database | Fresh isolated project: all 20 migrations, both résumé/eligibility compatibility checks, and all 12 SQL suites passed. The full 12-scenario concurrency harness passed, including synthetic JSearch quota-window contention. The migration-016 restoration rehearsal passed with the documented Storage-byte limitation. Local execution was ARM64; AMD64 CI remains unrun. |

The preview, authenticated UI, and local workflow results are separate kinds of evidence. The first is a synthetic UI preview; the second uses production routes with an isolated local account; the third uses local Auth/Storage/database services and mocked Edge Function provider responses. No live job provider, JSearch, paid inference, hosted database, or external submission was used. Local JSearch remained disabled.

## Fresh isolated database and restoration verification

- Investigation confirmed that `supabase_db_cff-local-verify` was stale local state: its ledger contained 19 migrations through `20261229000200`; the repository contains the twentieth migration `20261230000100_jsearch_provider.sql`. The older container was only started for a read-only ledger query, then stopped. No schema was applied to it.
- Created a separate temporary Supabase project `ci202612310001a1` from copies of the current config, all 20 migrations, and all 12 SQL suites. The cached image ID matched the workflow's pinned digest `sha256:3866d94d8426927e8db3f1c5d790752292bfbe27b5f1f46e199ae1b7d3c1710b`; this host ran its Linux ARM64 image.
- `supabase db reset --no-seed` applied all 20 migrations in order. The ledger contained exactly 20 versions through `20261230000100`. Résumé and candidate-eligibility legacy-profile compatibility checks passed. The Supautils verifier confirmed the pinned image, Supautils 3.4.0 provenance, denial behavior, and subsequent database health.
- All 12 workflow SQL suites passed sequentially, including `jsearch_provider.sql` and the application approval regressions. The complete database concurrency harness passed all 12 scenario groups. This included the two-session approval/edit race, provider budget/refresh races, JSearch quota-window contention, USAJOBS deadline guards, retention races, and account deletion barrier.
- After concurrency cleanup, the JSearch row remained disabled with `permission_status = review_required` and no subscription expiry. There were zero JSearch quota windows, publisher authorization rows, and request-budget rows. Synthetic provider fixtures were removed; no provider HTTP requests were made.
- The isolated migration-016 restoration rehearsal passed. It exported synthetic schema and selected Auth/profile/résumé/job/application/Storage metadata with `pg_dump`, reconstructed the target at migration 016, restored the synthetic data, and applied migrations 017–020. Relationship, ownership/RLS, lifecycle, and final ledger assertions passed. The rehearsal does not restore or hash Storage object bytes because the local Storage API is excluded.
- The fresh Phase 2 project and temporary restoration projects were stopped. The pre-existing local database remains stopped and unchanged. Available disk space was 14 GiB before and after the run, above the 10 GiB floor.

### AMD64 workflow audit

The workflow targets `ubuntu-24.04`, installs Supabase CLI 3.8.0, and pins `ghcr.io/supabase/postgres` to the immutable index digest above with `--platform linux/amd64`. It verifies the running image ID, all 20 migrations, both migration-compatibility scripts, Supautils, 12 SQL suites, the concurrency harness, and optionally the migration-016 restoration rehearsal. Its setup refuses a hosted Supabase access token. The workflow was not executed on AMD64 in this local ARM64 environment. A remote GitHub Actions run requires this commit to be available on the remote branch and a manual `workflow_dispatch` (enable `run_restoration_rehearsal` for the optional restore run), or a later push/pull request event. No push was performed. The CI restoration covers synthetic PostgreSQL metadata, not production backups or Storage object bytes.

## Scope and starting state

- Repository: `candid-fit-finder-private-beta-release`
- Branch: `release/private-beta`
- JSearch integration started from release commit `4601e58`, three commits ahead of origin. The implementation came from the ten uncommitted files in `feature/jsearch-provider` at `acc5910`.
- The previous readiness review started from `9efa2e1d32273e0b7324ec465b03c9e3bce18f45`.
- Database verification commit `4990eca` on `release/private-beta`, checked on 2026-12-31 using Supabase CLI 3.8.0 and the isolated local project `cff-local-verify`.
- The worktree already contained applicant-name, cover-letter print, compensation, agent, endpoint, and TypeScript changes. They were reviewed and preserved. `wrangler.jsonc` was present as an untracked release configuration and was not edited.
- No development worktree, hosted database, paid API, job application, deployment, or remote Git operation was used.

## Summary

The release worktree passes its frontend, TypeScript, lint, Edge Function, build, and Python CI unit checks. The applicant-name and compensation safeguards remain in place. A confirmed flow defect was fixed: valid draft and agent requests with an invalid profile name now stop before reserving a per-account operation quota slot. The browser and local synthetic workflow sprint results are recorded above.

JSearch is integrated and disabled. The prior ARM64 baseline covered 19 migrations. The integration verification below covers the added provider, the 20-migration chain, and the release regressions. The local browser and synthetic candidate journey have now been exercised; AMD64 CI and hosted deployment verification remain open.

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
| Registration, sign-in, recovery | Existing auth and recovery unit tests pass, including recovery callback handling. A synthetic account signed into isolated local Auth; an invalid password path was checked. | No email delivery, reset-link delivery, or hosted Supabase auth flow was exercised. |
| Profile and applicant name | Profile UI supports a full name; shared validation handles Unicode letters and rejects blank, placeholder, email-like, multiline, overlong, and wrong-owner data. | Manual browser entry and assistive-technology review remain. |
| Résumé upload and versions | Extraction, ownership, active-version, immutable-original, and résumé-selection tests pass. Isolated PostgreSQL verified migration compatibility, ownership, version selection, and concurrent writes. | Actual Storage API uploads and object bytes are outside the PostgreSQL-only run. |
| Discovery, relevance, compensation | Mocked provider, ranking, and compensation tests pass. ShopBack regression and legitimate structured/description ranges are covered. | No external provider request was made. |
| Saving, skipping, agent | Unit and isolated PostgreSQL checks cover budgets, cancellation, deduplication, skipped candidates, partial results, validation, and failed assessments. The synthetic browser workflow exercised discovery, matching, agent execution, persistence, and duplicate handling. | Provider responses were deterministic local fixtures. |
| Drafting and approval | Server uses the owner profile and original résumé; drafts remain reviewable and do not auto-approve. The local browser flow prepared, saved, approved, and recorded a submission only after explicit confirmation. | The submission record was synthetic and local; no real application was submitted. |
| Applications and interviews | Unit tests cover list, editing, status transitions, approval, and history. Local PostgreSQL tests covered application state, approval isolation, and concurrent duplicate creation. The local browser flow persisted approval and a confirmed synthetic submission after reload. | Interview tracking and edit-after-approval behavior remain for supported-browser review. |
| Unicode PDF | Unit tests cover exact accented, CJK, Arabic, and Devanagari strings, per-line direction, escaping as text, print control visibility rules, and preserving draft state. Long browser-generated résumé and cover-letter PDFs were visually inspected. | Mixed-script visual rendering was present in the local browser PDF, but extracted Unicode text was not byte-for-byte preserved. Cross-browser behavior remains unverified. |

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

## Remaining manual verification checklist

- Configure and verify the approved beta email flow for password recovery and reset; local auth email delivery was not exercised.
- In supported browsers, review manual and saved-application redrafts plus the invalid-name profile prompt; local browser generation and unit tests verified owner-derived Unicode identity and pre-quota validation.
- Review draft provenance and selected résumé version in supported browsers; the local two-version workflow confirmed immutable original bytes.
- Run the documented compensation and provider cases against fixtures when doing the release operator walkthrough; unit suites cover structured/description pay, source links, partial results, cancellation, and duplicate prevention.
- Review agent progress, failure recovery, and cancellation in supported browsers; local execution used deterministic fixtures and unit tests cover bounded runtime and cancellation.
- Recheck print output in each supported beta browser. Local Chrome PDF pages were inspected for content, margins, links, signature, and mixed-script glyph rendering.
- In supported browsers, verify edit-after-approval invalidation and interview tracking. Local application tests and isolated SQL covered approval invalidation, reapproval, explicit confirmation, persistence, stale requests, authorization, and the concurrent edit/approval race.
- Complete assistive-technology and cross-browser keyboard/screen-reader review. Local checks covered keyboard navigation, responsive layouts, empty/loading/error states, and duplicate prevention.

## Deployment and rollback checklist

1. Keep the provider gates and zero-cost setting closed as intended. Confirm CORS origins and required environment variable names with the operator; do not include secrets in client configuration.
2. Keep JSearch disabled until there are reviewed publisher permissions, the exact subscription expiry, a verified reset boundary and current balance, and an allocated provider window. Configure the server key only as part of an approved activation.
3. Confirm the complete Linux AMD64 database workflow and the opt-in restoration rehearsal in GitHub Actions, with the exact release commit and pinned image recorded before a future hosted change.
4. Review backup/PITR and migration sequencing with the database owner before a hosted migration.
5. Verify actual printed PDF output in supported browsers and complete the manual checklist with synthetic accounts before beta activation.
6. Deploy only after an explicit release decision. Roll back application bundles and Edge Function versions using the approved release process. Treat database changes as forward-only unless a separately reviewed restore plan is approved; do not reverse migrations casually.

## Local commits and remaining blockers

The baseline database tests ran at `4990eca`. JSearch verification ran in the uncommitted release worktree based on `4601e58`. Its checkout remains three commits ahead of origin. `wrangler.jsonc` remains untracked and byte-for-byte unchanged.

Remaining release blockers include the Linux AMD64 GitHub Actions run and opt-in restoration rehearsal, a confirmed CORS deployment origin, supported-browser/assistive-technology review, and hosted configuration verification. JSearch remains disabled and requires publisher-specific authorization, the exact subscription expiration and quota reset instant/time zone, a current balance and deployment allocation, and activation approval. No live provider smoke test was run. The build still reports chunk-size warnings.

## Verdict

**External beta activation remains pending.** Local code, the synthetic local browser workflow, rendered-document inspection, and ARM64 database checks passed. The AMD64 CI, supported-browser and assistive-technology review, deployment configuration, and JSearch activation prerequisites remain open.
