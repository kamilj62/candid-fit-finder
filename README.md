# Candidate Fit Finder

Your AI career navigator.

Search real US Adzuna listings, manage a private candidate profile and versioned résumés, and track application drafts from discovery through interview or offer.

## Workspace

- **Find Jobs** searches Adzuna and ranks listings against a selected résumé version or pasted text. Search distinguishes remote, nearby, and combined results. Fit explains title and skill overlap, gaps, and information that still needs verification.
- **Saved Jobs** keeps saved and dismissed matches across sessions. A repeat search refreshes the match while preserving the user’s saved or dismissed status.
- **Résumés** stores immutable versions in named series and supports AI/ML Engineer, Software Engineer, and custom categories. TXT files populate the text field. PDF and DOCX originals can be uploaded and downloaded privately. Paste verified text separately to use those versions for search and draft generation.
- **Profile** stores contact information, self-verified education and employment history, links, skills, preferences, and optional work authorization and commute notes. Title, seniority, location, and workplace preferences prefill search. Salary and commute preferences are stored for reference.
- **Applications** tracks status changes and draft revisions. Draft approval identifies a specific job, original résumé version, and saved draft revision. Changes to approved materials revoke the approval. Submission requires the user to confirm that they already submitted the approved materials outside the app.
- **Assessment** is a separate authenticated Edge Function for a job description and résumé. Tailoring is available in search results and the application editor. Search-result drafts can be copied or exported as Word or PDF.

## Local development

Use Node.js 18+, npm, and the Supabase CLI with Docker for a full local Supabase stack. Deno is optional for Edge Function type and lint checks.

```bash
npm ci
supabase start
```

Create an ignored `.env.local` with the **local** API URL and browser key reported by Supabase. This overrides an existing `.env` that points to a hosted project.

```dotenv
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_PUBLISHABLE_KEY=local-publishable-or-anon-key
```

The browser needs only these two public values. Keep provider credentials and the Supabase service key on the server. Set the function variables in an ignored `supabase/.env.local` and run the local function server.

```bash
supabase functions serve --env-file supabase/.env.local
npm run dev
```

The local CLI provisions the Edge Functions’ Supabase URL, browser key, and server key. The handlers accept the CLI’s `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`, or the single-key `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` equivalents. Use a staging-appropriate origin allowlist and confirm Auth redirect URLs before deploying. [Supabase Edge Function authentication](https://supabase.com/docs/guides/functions/auth) · [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)

| Server variable | Purpose |
| --- | --- |
| `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | Real Adzuna search |
| `ANTHROPIC_API_KEY`, optional `ANTHROPIC_MODEL` | Fit assessment and first tailoring provider. Model defaults to `claude-sonnet-5-5` |
| `OPENAI_API_KEY` | Optional tailoring fallback using `gpt-4.1-mini` |
| `ALLOWED_ORIGINS` | Exact, comma-separated browser origins. Defaults to localhost and 127.0.0.1 on port 8080 |
| `SEARCH_JOBS_PER_MINUTE`, `SEARCH_JOBS_PER_DAY` | Per-user rolling limits. Default 5 per minute and 40 per 24 hours |
| `ASSESS_FIT_PER_MINUTE`, `ASSESS_FIT_PER_DAY` | Default 4 per minute and 30 per 24 hours |
| `TAILOR_APPLICATION_PER_MINUTE`, `TAILOR_APPLICATION_PER_DAY` | Default 3 per minute and 20 per 24 hours |

Auth verifies the signed-in user on each Edge invocation. Quota reservations happen atomically in PostgreSQL before contacting a provider. Attempts occupy quota even when the provider fails. Search accepts up to 96 KiB of JSON; assessment and tailoring accept up to 128 KiB. Résumé text is capped at 20,000 characters for search and tailoring, and original files are limited to 8 MiB.

Job listing text is untrusted input. The assessment prompt separates it from instructions. For tailoring, the provider can select numbered lines from the original résumé. The server builds drafts from those exact lines and fixed prose. Both tailoring providers can fail over to a local template. The profile’s work authorization notes are excluded from prompts. The app does not answer legal or sensitive application questions. Review generated materials and any employer-reported eligibility requirements before use.

The checked-in Supabase CLI project ID differs from the project reference in the existing local link metadata. The frontend’s existing hosted URL and public key match each other and that local link. Those settings were inspected locally and left as found. Use the local URL and keys above for development.

## Data model

| Table | Purpose |
| --- | --- |
| `candidate_profiles` | One private profile per Supabase Auth user |
| `resumes` | Immutable originals with a series ID and sequential version, optionally linked to private Storage |
| `jobs` | Shared Adzuna listing records, unique by provider and external ID |
| `job_matches` | One scored match per user and job, with a saved or dismissed state |
| `applications` | One application per user and job, with a chosen original, draft revision, approval, and state |
| `application_events` | Private append-only history of status changes, draft snapshots, approvals, and invalidations |
| `agent_runs` | Owner-scoped operation and quota history, without résumés, prompts, or provider bodies |

RLS limits personal records to their owners and exposes a job only through a user’s own match. Application mutations and résumé creation go through database functions that check ownership. Storage allows users to upload and download only within their own folder in the private résumé bucket. Original files have no user overwrite or delete operation. [Supabase database functions](https://supabase.com/docs/guides/database/functions) · [Storage ownership](https://supabase.com/docs/guides/storage/security/ownership)

## Verification

```bash
npm run test
npm run build
npm run lint
npx tsc --noEmit -p tsconfig.app.json
deno check --no-lock supabase/functions/search-jobs/index.ts supabase/functions/assess-fit/index.ts supabase/functions/tailor-application/index.ts
deno lint supabase/functions
git diff --check
```

The JavaScript tests use synthetic data and mocked Supabase and provider calls. To verify the migrations with the full local Supabase stack, start a disposable local instance and run:

```bash
supabase db reset --local
supabase test db
supabase gen types typescript --local --schema public > src/integrations/supabase/types.ts
```

The SQL suite also runs with `psql -XqAt -v ON_ERROR_STOP=1 -f supabase/tests/agent_foundation.sql` against a disposable migrated database with the Supabase roles, Auth, and Storage schema. It rolls back its fixture data.

## Author

**Joseph Kamil** — AI/ML Engineer based in Los Angeles, CA

- [GitHub @kamilj62](https://github.com/kamilj62)
- kamilj@umich.edu

## License

MIT
