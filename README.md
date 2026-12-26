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

Use the Node.js version in `package.json`, npm, and the Supabase CLI with Docker for a full local Supabase stack. Deno is optional for Edge Function type and lint checks.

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

### Local Ollama résumé parsing

The development app uses the Ollama provider for résumé profile suggestions by default. The dev-only Vite middleware runs on `127.0.0.1:8080`, verifies each bearer token with the configured Supabase Auth endpoint using only the existing public key, enforces 1 request per minute and 5 per 24 hours in process memory, and then calls Ollama on `127.0.0.1:11434`. The résumé is not sent to the hosted parse-resume Edge Function in development. Existing hosted Supabase Auth, profile reads, and user-confirmed profile/resume saves continue to work. Restarting Vite resets this local-only rate limit; production still uses the database-backed Edge Function quota.

Keep the existing `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` values in ignored `.env.local`. Add these non-secret settings there:

```dotenv
AI_PROVIDER=ollama
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=llama3.2:3b
OLLAMA_NUM_CTX=8192
AI_REQUEST_TIMEOUT_MS=300000
AI_MAX_OUTPUT_TOKENS=2200
```

The development default is Ollama even if `AI_PROVIDER` is omitted. There is no paid-provider fallback. Anthropic can be selected explicitly for the parse-resume Edge Function by setting `AI_PROVIDER=anthropic` and its server-only API key in the Edge Function environment. It must not be set in a browser-exposed `VITE_` variable. The production frontend build setting `VITE_RESUME_AI_PROVIDER` controls the consent disclosure shown to users and must match the server-side `AI_PROVIDER` deployment setting (`anthropic` if omitted). Other AI functions remain unchanged.

If Ollama is not already running, start `ollama serve` in one terminal. In another terminal, check the model and start the frontend:

```bash
ollama list
ollama ps
npm run dev -- --host 127.0.0.1
```

If the model is not listed, install it once with `ollama pull llama3.2:3b`. Do not bind Ollama to a public interface or add a tunnel. In another terminal, compare the baseline with the section-aware parser on 13 synthetic résumés. The set retains the original ten cases and adds professional AI/ML training, multiple schools with professional training, and independent AI and software projects. The report measures field-level precision/recall, incomplete evidence issues, latency, and Ollama-reported model memory. It reads no user files, makes no external calls, and prints no extracted claim values. A nonzero exit means at least one sample did not produce a fully complete validated proposal:

```bash
npm run benchmark:ollama -- --baseline
npm run benchmark:ollama -- --section-aware
```

To run the focused provider and résumé parser regression tests:

```bash
npm run test -- tests/ai-provider.test.ts tests/resume-parser-shared.test.ts tests/resume-parser.test.ts tests/local-ai-middleware.test.ts src/test/resume-onboarding.test.tsx
```

The local Ollama request can run for up to five minutes. The baseline extraction and one section-aware supplemental request share a six-minute total deadline. The page shows elapsed time and Cancel aborts the browser request, local Vite handler, and Ollama fetch. The dev route validates the proposal with the same evidence-linked schema validator as the deployed Edge Function. Consent, the extraction-warning acknowledgement, editable profile review, conflict protection, and explicit user confirmation remain required. AI output is never saved directly. This local route requires the authenticated app to be on the same device as Ollama; a hosted Supabase Edge Function cannot call the developer Mac's loopback. Provider selection for the remote function is strict and has no automatic fallback.

The local CLI provisions the Edge Functions’ Supabase URL, browser key, and server key. The handlers accept the CLI’s `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`, or the single-key `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` equivalents. Use a staging-appropriate origin allowlist and confirm Auth redirect URLs before deploying. [Supabase Edge Function authentication](https://supabase.com/docs/guides/functions/auth) · [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)

| Server variable | Purpose |
| --- | --- |
| `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | Real Adzuna search |
| `ANTHROPIC_API_KEY`, optional `ANTHROPIC_MODEL` | Fit assessment and first tailoring provider. Model defaults to `claude-sonnet-5-5` |
| `AI_PROVIDER` | Strict parse-resume provider selection: `ollama` or `anthropic`; local Vite defaults to loopback Ollama, Edge Functions require an explicit value |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_NUM_CTX` | Local Ollama settings; URL must be loopback for the local dev middleware |
| `AI_REQUEST_TIMEOUT_MS`, `AI_MAX_OUTPUT_TOKENS` | Bounded parse-resume provider timeout and output limits |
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
