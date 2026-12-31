# Private Beta Readiness Report

## Scope and starting state

- Repository: `candid-fit-finder-private-beta-release`
- Branch: `release/private-beta`
- Starting commit: `9efa2e1d32273e0b7324ec465b03c9e3bce18f45`
- The worktree already contained applicant-name, cover-letter print, compensation, agent, endpoint, and TypeScript changes. They were reviewed and preserved. `wrangler.jsonc` was present as an untracked release configuration and was not edited.
- No development worktree, hosted database, paid API, job application, deployment, or remote Git operation was used.

## Summary

The release worktree passes its local frontend, TypeScript, lint, Edge Function, build, and Python CI unit checks. The applicant-name and compensation safeguards remain in place. A confirmed flow defect was fixed: valid draft and agent requests with an invalid profile name now stop before reserving a per-account operation quota slot.

This is a code-level readiness review, not a full private-beta activation signoff. Local PostgreSQL/RLS/concurrency checks could not run because Docker access is denied. A real browser could not be connected to verify printed PDF output. JSearch activation and its account terms are unconfirmed, and the end-to-end candidate journey still needs manual browser verification.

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
| Résumé upload and versions | Existing extraction, ownership, active-version, immutable-original, and resume-selection tests pass. | Storage policies and migration behavior need isolated PostgreSQL execution. |
| Discovery, relevance, compensation | Mocked provider, ranking, and compensation tests pass. ShopBack regression and legitimate structured/description ranges are covered. | No external provider request was made. |
| Saving, skipping, agent | Existing mocks cover per-run budgets, cancellation propagation, deduplication, skipped candidates, partial results, response validation, and failed assessments. | Database-backed race and quota assertions remain unverified locally. |
| Drafting and approval | Server uses the owner profile and original résumé; drafts remain reviewable and do not auto-approve or submit. Existing save and approval behavior is preserved. | No real application was submitted. |
| Applications and interviews | Application list, draft editing, status transitions, approval guardrails, and history are implemented and unit tested. | No manual full journey or live database transition test was possible. |
| Unicode PDF | Unit tests cover exact accented, CJK, Arabic, and Devanagari strings, per-line direction, escaping as text, print control visibility rules, and preserving draft state. | Actual rendered PDF could not be verified. No standalone browser executable was installed, and the in-app browser runtime failed to initialize because its referenced browser service module was unavailable. |

## Security and privacy findings

- Edge Functions validate Supabase Auth identity before protected operations and use that identity for résumé/profile queries and RPC ownership arguments. Agent adapters forward the user token and cancellation signal. Client-supplied user IDs, profile names, and budget settings are not authoritative.
- Existing policies and SQL tests cover owner access, service-only RPCs, résumé ownership, application approval, and account lifecycle. These were reviewed in source, but the local database suites could not be run in this environment.
- Secret scanning patterns found no private-key, AWS-key, or common paid-provider-key matches in the changed and untracked files. Test credentials are synthetic.
- Edge Function errors are bounded/sanitized in the protected endpoint. Existing resume parsing logs report counts rather than résumé text in the test-observed paths.
- The default Edge Function CORS allowlist is localhost. A beta deployment needs an explicit `ALLOWED_ORIGINS` value for the intended application origin. This was not set or tested here.
- Upload size/type validation and private storage behavior have unit/source coverage, but real object storage and RLS enforcement were not available for verification.

## Agent reliability

The production budget is explicit and enforced by the orchestrator. Tool calls are reserved before execution, execution is deadline-bounded, and signals are passed into function calls. Duplicate external job IDs are removed, skipped recommendations are excluded, incomplete provider results remain marked partial, invalid tool responses fail safely, and assessment failures do not automatically authorize drafts. A draft remains `awaiting_approval`; transfer to Applications is a separate explicit action.

Local integration tests do not prove concurrent database behavior. CI’s isolated SQL and simultaneous-connection checks remain required before beta activation.

## JSearch readiness

The repository already has a provider abstraction, normalized job records, source identifiers, deduplication, shared provider controls, request reservation RPCs, cooldown handling, and bounded pagination behavior for existing providers. Existing Adzuna compatibility remains covered by mocked tests.

OpenWeb Ninja JSearch is **not integrated or activated**. No live requests were made. The account activation, exact API request/response contract, paging behavior, 429 semantics, and whether its advertised allowance is hard-capped or billable after depletion require confirmation from the plan and provider documentation. Do not configure a JSearch key or enable requests until those terms are confirmed. If added, require a server-side disabled-by-default switch, hard monthly counter at the stated allowance, zero automatic upgrade behavior, bounded retries/timeouts, and synthetic contract fixtures. The existing provider controls are a suitable place to evaluate the budget, but no undocumented plan behavior is assumed.

## Verification results

All application checks below used synthetic Supabase environment values and mocked external services.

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

The isolated PostgreSQL migration, RLS, SQL integration, and concurrency workflow was **not run**. Docker reported permission denied for `/Users/josephkamil/.docker/run/docker.sock`; no hosted project was used as a fallback. The restoration rehearsal’s Python safety/planning unit tests passed, but the actual two-database rehearsal was not run.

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
2. Confirm JSearch activation and billing terms separately before any integration or request. Do not assume the allowance prevents charges.
3. Run the complete isolated database CI workflow against all nineteen migrations, SQL suites, and concurrency checks. Verify its exact commit and image provenance before a future hosted change.
4. Review backup/PITR and migration sequencing with the database owner. Apply no migration as part of this work.
5. Verify actual printed PDF output in supported browsers and complete the manual checklist with synthetic accounts before beta activation.
6. Deploy only after an explicit release decision. Roll back application bundles and Edge Function versions using the approved release process. Treat database changes as forward-only unless a separately reviewed restore plan is approved; do not reverse migrations casually.

## Local commits and remaining blockers

Local commits are recorded in Git after successful verification. No commit is pushed. `wrangler.jsonc` remains preserved; its Cloudflare project association was not independently validated.

Remaining blockers are isolated PostgreSQL/CI verification, real-browser PDF rendering, manual end-to-end browser checks, confirmed CORS deployment origin, and JSearch plan/API confirmation. Performance follow-up should evaluate code splitting for the large application/PDF worker chunks.

## Verdict

**Not ready for external beta activation yet.** The local code checks pass and the reviewed user-controlled drafting, compensation, and agent safeguards are in place. Proceed to a controlled private beta only after the remaining database, browser, configuration, and manual workflow checks are completed.
