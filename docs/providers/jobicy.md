# Jobicy provider review

Reviewed 2026-12-26 against the [official Jobicy Jobs API documentation and fair-use terms](https://jobicy.com/jobs-rss-feed).

## Permission and attribution

Jobicy states that its free public API may be used in commercial applications, SaaS products, job boards, aggregators, and personalized job-discovery products without a separate agreement. It permits storage, caching, processing, redistribution, and AI-generated matching outputs without a stated fixed retention period. Displayed listings must clearly credit Jobicy and must not be presented as Candidate Fit Finder's original postings. The free API's `url` is the Jobicy listing URL and must remain the application link. Direct ATS links require the separate Commercial API and are intentionally not used.

The provider's API page documents a 30 requests/second/IP ceiling and says automated sync passes should begin no more than once per hour. Candidate Fit Finder uses a substantially lower limit: one shared refresh request at most once per hour, with database-backed caps of 1/minute, 24/day, and 744/month. A page refresh downloads at most 100 records; pagination is not enabled in this phase. Requests are charged to the shared provider budget before the outbound call, including calls that fail. A database failure blocks the request.

## Data handling and matching

- Request: public feed, `count=100`, `geo=usa`, `industry=engineering,data-science`, newest first. No provider API key, paid endpoint, or candidate information is sent.
- Reuse: normalized public Jobicy records are stored in a service-only database snapshot and shared across users, consistent with Jobicy's explicit cache and redistribution permission.
- Freshness: database lease and next-refresh timestamp permit at most one attempt per global snapshot each 3,600 seconds, including failed attempts. A concurrent request may use the last stored snapshot; if there is no snapshot and another refresh owns the lease or the hour window has not elapsed, the provider is reported unavailable/rate-limited instead of starting a duplicate request.
- Fields: full `jobDescription` HTML is converted to bounded plain text; title, company, Jobicy link, publication date, experience label, employment type, industry, and `jobGeo` eligibility are retained. The experience label remains raw provider text; it is not treated as a universal seniority scale.
- Geography: this is a remote-only feed. `jobGeo` represents applicant eligibility, not a local office. Only explicitly US-eligible, North American, or worldwide labels are accepted. These records are never counted as nearby/on-site roles.
- Requirements: the full description enters the existing deterministic scoring and evidence analysis as untrusted listing content. Confirmed gaps and unknown/incomplete requirements continue to be represented separately by the existing scorer.
- Safety: active HTML blocks are removed and markup is converted to plain text. All descriptions remain untrusted input; rendering uses React text nodes. Long descriptions are bounded at 30,000 characters and marked incomplete if cut.

## Activation and disable controls

Jobicy is off by default in both the Edge Function and database:

- `JOBICY_ENABLED` must be explicitly set to `true` server-side.
- The `job_provider_controls` row must be `enabled=true` and `permission_status='verified'`.
- A missing flag, disabled row, unverified permission state, exhausted budget, or failed reservation prevents an outbound request.

To disable it, unset the server flag or set it to `false`; operators can also disable the provider row. No client setting can activate a provider. The migration initializes Jobicy as disabled and `review_required`.

## Adzuna licensing review and safe disablement

The [current Adzuna API terms](https://developer.adzuna.com/docs/terms_of_service) permit personal search and certain publicly accessible, no-charge listings with attribution. They state that listings behind a login or paywall, use of full descriptions, and commercial analysis require a commercial licence. Candidate Fit Finder currently has authenticated dashboards and performs per-user matching, so the free evaluation key should not be assumed to authorize this product use. The [Search API docs](https://developer.adzuna.com/docs/search) also say returned descriptions are snippets.

Adzuna now has two fail-closed activation controls:

- `ADZUNA_ENABLED=true` must be configured in the Edge Function environment.
- The shared database provider row must also permit requests (`enabled` and permission state `legacy_active` or `verified`).

The code defaults the environment flag to off. For private development and public beta, leave it unset/false until the use case is covered by an appropriate Adzuna licence. A public-facing UI switch is not sufficient. Turning the database row off is an immediate shared kill switch; neither action was performed as part of this implementation. Before reactivation, verify licence scope, required Adzuna logo/link dimensions, refresh/removal rules, and allowed derived scoring use in the account-specific agreement.

## Controlled live validation procedure (not run)

1. Apply the additive migration in a local/CI database first and verify its RLS and RPC test.
2. In a non-production Supabase project only, confirm the Jobicy provider row remains disabled and inspect the permission review record.
3. Enable `JOBICY_ENABLED=true` only in that isolated environment and mark the database row verified/enabled after recording the terms review. Keep Adzuna off unless its licence has been confirmed.
4. Run one authenticated synthetic-candidate search. Confirm the first sync consumes one Jobicy budget reservation and no candidate profile/résumé data appears in the outbound request.
5. Confirm attribution and the Jobicy application link in the browser, US eligibility and remote-only labeling, full-description scoring, and that nearby-only searches do not call Jobicy.
6. Repeat a query within one hour and verify a shared cache hit with no second outbound request. Exercise a disabled provider and exhausted budget without contacting Jobicy.
7. Disable the environment flag and database row after validation. Review sanitized counts/status only; do not log descriptions or personal candidate data.

This procedure must be completed before enabling Jobicy in a hosted environment. No live Jobicy request has been made for this implementation.
