# JSearch provider integration

## Account terms

OpenWeb Ninja activated the `CUSTOM-FREE-2K` plan with 2,000 complimentary requests per month for 90 days and a provider limit of 1,000 requests per hour. The account has a hard cap with no automatic upgrades or charges. The last account check showed 1,999 requests remaining and a next reset date of January 30, 2027. The exact reset time and time zone, current remaining balance, and exact subscription expiration timestamp still require verification before activation. These custom terms come from the supplied account record.

## Authorization status

JSearch is disabled by default. Migration `20261230000100_jsearch_provider.sql` creates a `jsearch` control row with `enabled = false`, `permission_status = review_required`, an unknown subscription expiry, and the internal budgets below. It creates no publisher authorization rows. `JSEARCH_ENABLED` also defaults to off because the server requires the flag to equal `true`; `JSEARCH_API_KEY` is a server-side Edge Function secret and is never returned or logged.

OpenWeb Ninja's commercial API permission does not establish permission from any original publisher. Before activation, a reviewer must enter a separate `job_provider_source_controls` row for each publisher with a current, documented authorization basis, review timestamp, expiry, and permitted cache duration. Unknown, absent, blocked, or expired source rows are removed before normalization and are filtered again by the database cache trigger and cache-read RPC. The database checks authorization when a listing is persisted and when an owner reads saved listing content. Edge Functions require an owned match and current authorization to use a saved listing for assessment or drafting. Existing provenance rules keep them out of external AI calls. Application preparation and new agent result writes recheck the canonical listing at database commit.

The account's exact subscription expiration date has not been supplied or independently verified. `subscription_expires_at` remains `NULL`; the provider reservation, cache-read, publisher-authorization, and persistence gates all reject that state. Do not fill in a date by assumption. JSearch must stay disabled until both publisher-specific permission and the actual account expiry have been verified.

## Internal request budget and caching

| Internal cap | Setting | Meaning |
|---|---:|---|
| Requests per minute | 5 | Shared, atomic provider reservation limit |
| Requests per day | 50 | Shared UTC-day provider reservation limit |
| Requests per month | 1,500 | Shared UTC calendar-month limit, applied alongside the account-window allowance |
| Provider quota window | Up to 1,500 | Separate allowance for each verified account period, reduced as needed for existing account usage |
| Pages per query | 3 | Each page is a separate upstream request and requires its own reservation |
| Query refresh interval | 6 hours | The refresh timestamp also applies to empty snapshots and outlives short content TTLs |
| Maximum cache retention | 24 hours | Effective TTL is the minimum of this limit, publisher permission, and subscription expiry |

Every upstream page attempt is reserved before the request. The reservation remains consumed for timeouts, authentication errors, malformed responses, and rate limits because the request may have reached the provider. The adapter performs no automatic retry. A `429` sets the shared provider cooldown; a later eligible user search starts a new cursor sequence and consumes new reservations. Repeated cursors, the three-page ceiling, and mid-pagination budget exhaustion produce a partial-result status and mark records with `jsearchPaginationIncomplete`; they are not presented as exhaustive coverage. Database leases deduplicate the same query across Edge Function instances; an in-instance promise map avoids duplicate concurrent calls within one request.

The UTC counter can reset during an OpenWeb Ninja billing period. The reservation RPC atomically charges both counters under database row locks. It requires a current, finite, non-overlapping `jsearch_quota_windows` row and stops issuing reservations in the last 60 seconds of that period. Each reservation carries a 30-second dispatch deadline and each HTTP request has a 20-second timeout. The next UTC month cannot replenish a provider window. With no reviewed successor window, upstream requests stop at the provider boundary. The migration seeds zero quota windows.

Set each database window to the confirmed account period and use an allowance no higher than 1,500 or the verified remaining provider balance after headroom and other account usage. Allocate the balance to this deployment so other keys, jobs, or environments cannot independently consume it. Keep one window ledger, with its accumulated reservations, for each provider period.

Owner RLS, saved-job reads and query snapshot reads gate expired or revoked listing content immediately. A five-minute database cleanup job clears cached content and redacts saved listing details and provider-derived explanations. It preserves user-owned application status, history, and drafts. Derived explanations can remain owner-visible until cleanup runs. Shared persisted listings are subject to the reviewed publisher and subscription permissions, and query snapshot retention has a separate maximum of 24 hours. Lease and cooldown updates preserve the original snapshot expiry and the six-hour refresh fence.

## Query and normalization behavior

- JSearch is included only for user-entered explicit target titles. No résumé text, automatically inferred résumé title, candidate profile, or private candidate facts are sent. Location is only the location the user entered for the search; remote searches use generic US scope.
- Calls use `GET https://api.openwebninja.com/jsearch/search-v2`, `X-API-Key` (case-insensitive header name), `country=us`, one page per request, cursor continuation, and `work_from_home=true` only for remote-only searches.
- A known non-US listing country is rejected. Missing country or remote work authorization stays unknown. Remote is recognized only from the provider's explicit boolean or a non-conflicting structured remote arrangement. A query parameter is not treated as proof of candidate geographic eligibility.
- IDs are stable deterministic hashes of the exact publisher key and provider `job_id` (falling back to `job_uid`). Public documentation does not guarantee those upstream IDs remain stable across reposts or re-indexing.
- Descriptions are bounded, but treated as completeness `unknown`; the adapter does not claim a partial search description is full.
- The adapter maps structured minimum, maximum, and recognized pay periods. It leaves currency unset because the observed search-v2 schema has no currency field. The release’s shared compensation resolver can show independently supported pay evidence from the authorized description.
- The observed schema has a posting timestamp but no authoritative application-close timestamp. `expiresAt` remains null. The JSearch FAQ says the API has no live open flag. The adapter only uses the search endpoint.
- Only validated public HTTP(S) source/apply URLs are retained; unsafe or malformed application URLs become null. The adapter never manufactures a replacement link.
- Listing attribution is displayed as `JSearch via <publisher>`, only after publisher authorization.

## Official documentation and terms reviewed

- [JSearch API and response schema](https://www.openwebninja.com/api/jsearch)
- [JSearch API documentation](https://www.openwebninja.com/api/jsearch/docs)
- [JSearch FAQ: cursors, open status, and per-page billing](https://www.openwebninja.com/help/api/jsearch)
- [OpenWeb Ninja Terms of Use](https://www.openwebninja.com/terms)

The official FAQ says `/search-v2` uses the returned cursor (not page numbers), can return fewer than ten jobs while a cursor remains, charges one request per returned page, and has no live open flag. It reports that a missing `/job-details` result usually means the posting closed; that extra endpoint costs one request per ID. Official terms allow commercial use and redistribution as part of a broader product rather than a standalone API/data substitute, only to the extent OpenWeb Ninja holds the rights. The terms make the integrator responsible for original-source rights, privacy, storage, and redistribution. No public cache TTL or stable-ID guarantee was found. The public material describes the API contract and standard terms. The custom quota and billing details above come from the supplied account record.

## Activation requirements

1. Obtain and review publisher-specific permission for each source the beta will display, cache, match, or use during preparation. Do not treat OpenWeb Ninja's permission as the publisher's permission.
2. Verify the subscription expiration date in the account record and set it exactly in `job_provider_controls.subscription_expires_at`.
3. Add only reviewed publisher rows with basis, expiry, and cache limit; source keys are normalized publisher names.
4. Verify the exact quota reset boundary and current remaining balance. Have the database owner provision the reviewed provider window and allocate account capacity to this deployment.
5. Configure `JSEARCH_API_KEY` as a server-side Supabase function secret. Never add it to Vite/client variables, fixtures, logs, or responses.
6. After database CI and deployment review, an operator may separately set the JSearch database row to `verified` and enabled and set the server `JSEARCH_ENABLED=true`. This worktree does not enable either gate.
7. Verify shared reservation counts and cache expiration in the hosted project before a small, explicitly approved test. No live request was made for this implementation.

## Verification

The adapter and Edge Function tests use synthetic fixtures. Local PostgreSQL verification exercised the migration ledger, publisher authorization and RLS, subscription expiry, quota rollover, cache expiry, and concurrent cycle reservations and refresh leases. The private beta readiness report records the full test results. The AMD64 workflow, hosted configuration, and a live provider smoke test remain pending. No publisher permissions or subscription dates were provisioned.
