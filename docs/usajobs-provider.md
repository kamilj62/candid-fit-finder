# USAJOBS provider integration

USAJOBS is implemented behind two independent gates and remains **disabled**. The Edge Function must be configured with `USAJOBS_ENABLED=true` plus the server-side `USAJOBS_API_KEY` and `USAJOBS_USER_AGENT`; the database row in `job_provider_controls` must also be enabled with `permission_status='verified'`. No key is sent to a browser, logged, included in provider diagnostics, or stored in the database. Activation is intentionally not part of this change.

## API, access, and use

- The Search API requires a registered API key and the request headers documented by USAJOBS: `Authorization-Key` and `User-Agent` (the registration email). Apply only through the provider-supplied application URI; the result also retains the official announcement URL and USAJOBS source label.
- Requests use `Fields=Full`, the requested position title, and separate remote or nearby query scopes. The adapter keeps two-page pagination bounded at 100 results per page. Every selected title is searched independently with OR semantics. The API documents that searches default to public announcements; the `Status` and `All` applicant scopes require specific authorization. This adapter does not claim to retrieve non-public/status announcements and does not send an `All` or `Status` scope until the USAJOBS account is explicitly authorized for it. Each returned announcement's hiring-path metadata is still retained and evaluated locally as OR alternatives.
- The developer documentation describes API registration, the 10,000-result query ceiling and pagination. It does not publish a stable general requests-per-minute/day/month quota. Current internal caps are therefore conservative policy limits, not a representation of USAJOBS account limits: 6/minute, 200/day, 3,000/month. They are configurable in `job_provider_controls`. Confirm account-specific limits with USAJOBS before activation; 429 responses set the existing shared cooldown.
- USAJOBS API Terms describe defined Public Data as reusable for lawful commercial and non-commercial purposes, including copying, storage, analysis and redistribution. They encourage source attribution, a current announcement link, retrieval date, and a clear non-affiliation statement, and exclude material separately identified as restricted. This integration retains attribution, the announcement link, and the exact safe HTTPS `ApplyURI` when available. Review any field-specific restriction shown in API metadata before activation; the terms permit retention of ordinary Public Data.
- No live request has been made as part of this implementation. The directory values and budgets are not evidence of account approval or credentials.

Official references:

- [USAJOBS developer portal](https://developer.usajobs.gov/)
- [Quick Start and API key registration](https://developer.usajobs.gov/general/quick-start)
- [Search API fields and filters](https://developer.usajobs.gov/api-reference/get-api-search)
- [Rate limiting and pagination](https://developer.usajobs.gov/guides/rate-limiting)
- [Terms of Service](https://developer.usajobs.gov/guides/terms-of-service)
- [Federal hiring paths](https://developer.usajobs.gov/general/hiring-paths)

## Search and saved records

The adapter uses the provider-neutral snapshot cache and database-backed atomic request budget. Cache keys contain the normalized title and provider query scope (location, radius and remote/nearby), but no candidate profile or résumé data. A shared snapshot can therefore be reused without sending a candidate's information to USAJOBS; country eligibility is evaluated after cache retrieval. Leases fence concurrent refresh completion. The provider has independent remote and nearby calls; a nearby call sets the provider's non-remote filter and geographic parameters and does not pass a remote listing off as a nearby role.

Records retain the announcement's full structured description sections within the shared description bound, expiration, salary amount/currency/pay period, appointment and work schedule, hiring paths, applicant scope, clearance facts, telework facts and raw published grade codes. GS grades are displayed as federal grade information and are never converted to private-sector seniority. A missing geographic scope for a remote listing remains unknown; physical announcement location is not treated as proof of where remote work is permitted. `RemoteIndicator`, explicit hybrid/onsite text, and telework eligibility remain separate facts.

`ApplicationCloseDate` is the authoritative deadline for accepting applications. A valid `PositionEndDate` is retained separately as the posting end date and is used as an expiry fallback only when `ApplicationCloseDate` is missing or malformed. If neither is valid, expiration is unknown and the listing is not removed solely for a missing date. Expiry is checked after fetch, on every fresh/stale cache read, inside the final persistence RPC, and before assessment or new draft preparation. Existing application and approval history is preserved when an announcement expires.

Each announced duty station and its own valid coordinates are retained. Nearby eligibility succeeds if any verified station is within the selected straight-line radius; the nearest eligible station is identified while all other stations remain available for display. A station without coordinates does not establish proximity. If some stations are unlocated and no verified station is within range, distance stays unknown rather than being excluded. No driving or transit time is inferred. Explicit state restrictions on remote work are applied only when reliably detected. If a state restriction is detected but its state or the candidate's region cannot be resolved, eligibility remains unknown. Separate salary entries retain their currency and pay period; the singular summary range is omitted when entries use incompatible periods or currencies.

The configured USAJOBS API registration email is sent in the required `User-Agent` header. It is provider-account contact information and is separate from candidate profile information; candidate identifiers, résumé text, eligibility declarations, and application history are never included in USAJOBS requests. The result UI displays: “Candidate Fit Finder is not affiliated with or endorsed by OPM.”

USAJOBS descriptions are untrusted listing content. They are not forwarded to Anthropic, OpenAI, or the configured AI provider by search assessment, tailoring, fallback, or agent flows. The same gate uses persisted source identity and validated source/application URL hostnames for manually pasted records. Unknown/manual provenance is blocked conservatively. URL inspection cannot reveal whether text copied from a restricted source was pasted with an unrelated or absent URL, so copied-content origin remains unknowable without trustworthy source provenance.

## Federal eligibility

Optional fields on the authenticated candidate profile let the user explicitly declare citizenship/work eligibility, veteran-path eligibility, federal employment status, and currently held clearance. These fields are not part of résumé import, do not go to job providers, and are only read server-side for an authenticated search/assessment. Missing values remain unknown and lead to review. A confirmed conflict with an explicitly mandatory requirement can make a listing unsuitable. Hiring paths are evaluated as alternatives; a public hiring path is not turned into a veteran/student/federal-employee exclusion. Degree levels are evaluated only where the announcement states them; GS grades are not a proxy for a candidate's experience level. User declarations should be reviewed for correctness and are not legal advice.

## Validation and activation blockers

The adapter tests use synthetic payloads and mocked fetches. `supabase/tests/usajobs_provider.sql` verifies the disabled and permission gates, cache/lease behavior, service-only database permissions, bounded metadata persistence, attribution, and exact application links. The concurrency harness verifies simultaneous refresh claims and minute/day/month request reservations. CI must apply all 13 migrations and run the SQL suite on its isolated, pinned PostgreSQL image before this provider is considered ready for an activation review.

Before any activation, obtain API access and confirm the account's live quota and applicable terms, especially retention/redistribution treatment for federal listing metadata. Then test only in a controlled environment with synthetic account data and a tightly bounded query. Keep `HIMALAYAS_ENABLED=false` and `ADZUNA_ENABLED=false`; Jobicy remains independently governed by its existing controls.
