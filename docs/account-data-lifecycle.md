# Private-beta account data lifecycle

## Scope

The Settings page provides a signed-in personal export and a recent-password-confirmed account deletion request. Both endpoints authenticate the bearer token with Supabase Auth and use only the authenticated UUID. Export reads use the user's bearer token and explicit `user_id` filters; deletion uses the server-only service-role key with explicit owner filters. The browser cannot choose an account identifier.

The export contains the caller's candidate profile, résumé text and versions, original résumé files in the private `resumes` bucket, saved match state and résumé comparison scores, private applications and application events, and bounded agent-run metadata/drafts. It does not select shared `jobs`, provider caches or controls, provider request budgets, credentials, secrets, raw agent requests/events, provider requirement excerpts, or provider-derived assessments. Applications retain only the already-authorized private snapshots supplied by the existing retention policy. Export is all-or-error: record, file-count, size, or storage failures return no partial document. The current REST/Storage reads form a short best-effort snapshot, not one cross-service transaction; records changed while export is running may reflect different instants. Search preferences and unconfirmed parser proposals stored in this browser are not part of the server export. After verified server deletion, the app clears those account-scoped caches on the current browser origin; it cannot remotely clear another device/browser profile.

Account deletion covers `candidate_profiles`, `resumes`, `job_matches`, `job_match_resume_scores`, `applications`, `application_events`, `agent_runs`, `agent_run_results`, `agent_run_jobs`, all objects under that user's UUID prefix in the private résumé bucket, and finally the Supabase Auth identity. It does not delete shared job/provider caches, listing tombstones, provider authorization, request budgets, or another account's rows/files. It preserves no active private history after confirmed deletion; application drafts/history are included in the export before deletion and removed with the account.

## Deletion protocol and failure behavior

Migration `20261229000200_account_data_lifecycle.sql` (019) adds a private per-user deletion barrier and `BEFORE INSERT/UPDATE` guards for every user-owned application table. The server RPC takes an exclusive lock on the Auth row, which waits for guarded writes that already hold `FOR KEY SHARE`. After the barrier commits, new writes and résumé uploads fail closed. An already-running agent can close its run status; its results cannot be appended. The endpoint then waits for running-agent rows to drain, lists/deletes only the account's storage prefix, verifies that prefix is empty, deletes owned tables in dependency order, verifies each table, deletes the Auth identity last, and verifies Auth absence, row absence, storage absence, and barrier cascade removal before returning `status: deleted`.

The function requires a verified Auth session no older than ten minutes and the literal confirmation `DELETE`. A failed phase leaves the durable barrier in place, returns pending/error rather than success, and allows the still-existing account to authenticate again and retry. The operation is idempotent for an existing account with a barrier. If the Auth delete succeeds but the response or final verification is interrupted, the user cannot reauthenticate to retry; an administrator must use the operational verification procedure below. This narrow post-Auth uncertainty is a reason to require isolated CI validation and a documented support path before release.

The retry endpoint currently waits up to 95 seconds for active agent runs. It returns HTTP 202 while any remain. Provider/network work already in flight cannot be cancelled, but persistent writes are blocked by the database barrier. Its eventual writes fail or the run closes; the user retries deletion after the run drains. No owned rows are deleted while the endpoint still sees an active run.

## Backups and operations

Active database rows, Auth identity, and private Storage objects are removed and verified by the endpoint. This does not erase provider-managed database backups, point-in-time recovery snapshots, infrastructure logs, or copies held under the hosting provider's documented retention schedule. Account deletion must not be described as immediate backup erasure. Confirm the project's actual backup retention and any legal deletion process with the database provider before inviting a tester.

If a deletion remains pending, an authorized operator should first verify the user's identity using the established private-beta support process, then inspect only that UUID's counts/status (not résumé text), check for running `agent_runs`, and retry the authenticated endpoint if the user can still sign in. If Auth is already absent, verify the same user's rows and Storage prefix are empty using service-role access, remove only residual rows/files for that exact UUID, and record completion without touching shared provider state. Never clear a barrier or claim deletion based only on an HTTP response. Secret values and candidate content must not be printed in tickets or terminal logs.

Suggested aggregate, owner-scoped SQL for a controlled support session (replace the UUID only after verifying the requestor; do not return content):

```sql
select
  public.account_deletion_pending(:'verified_user_id') as pending_barrier,
  (select count(*) from public.agent_runs where user_id = :'verified_user_id' and status = 'running') as active_runs,
  (select count(*) from public.candidate_profiles where user_id = :'verified_user_id') as profiles,
  (select count(*) from public.resumes where user_id = :'verified_user_id') as resumes,
  (select count(*) from public.job_matches where user_id = :'verified_user_id') as matches,
  (select count(*) from public.applications where user_id = :'verified_user_id') as applications,
  (select count(*) from public.application_events where user_id = :'verified_user_id') as application_events,
  (select count(*) from public.agent_runs where user_id = :'verified_user_id') as agent_runs,
  (select count(*) from public.agent_run_results where user_id = :'verified_user_id') as agent_results,
  (select count(*) from public.agent_run_jobs where user_id = :'verified_user_id') as agent_jobs,
  (select public.account_deletion_verified(:'verified_user_id')) as identity_and_barrier_absent;
```

Storage verification is done using the authenticated user's prefix or a server-side administrative script that lists only object names/counts under that UUID; do not dump object bytes. Keep backups and a verified restore procedure before the migrations are applied.

## Deployment prerequisites and order

The current development migration chain has two pending USAJOBS migration-017 bodies (the isolated release's verified body and a different development body), plus local migrations 018 and 019. Do not apply either version of 017 by filename alone. First reconcile to the isolated release's verified SQL/deadline/concurrency behavior, review the exact combined migration set, and run the full database workflow against an isolated database. Then deploy compatible Edge Function code that tolerates the pre-019 schema, apply the reconciled 017 followed by 018 and 019 in timestamp order, and finally deploy the `export-account-data` and `delete-account` functions and frontend. If migration history or branch deployment cannot be proven, stop and reconcile before any hosted action.

Required function secrets are the existing `SUPABASE_URL`, a public/publishable key, and server-only `SUPABASE_SERVICE_ROLE_KEY`; the service key is never sent to the browser. CORS `ALLOWED_ORIGINS` must contain only verified beta HTTPS origins. Configure function JWT verification and verify with synthetic accounts. Do not enable the beta until the SQL regression and concurrency suite passes.

## Local validation status

`supabase/tests/account_data_lifecycle.sql` covers RLS/grants, pending barriers, rejected writes, the active-agent terminal transition, upload-policy gating, and unaffected accounts. The concurrency harness adds a synthetic race in which an in-flight guarded write completes before deletion obtains the Auth row lock and a later write is rejected. Edge tests use synthetic user IDs and mocked Supabase responses. Local SQL execution and hosted migration behavior must still be verified in the isolated database CI workflow; no hosted state was changed for this work.
