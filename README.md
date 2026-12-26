# Candid Fit Finder

Candid Fit Finder searches real US job listings from Adzuna and ranks them against a pasted résumé. It highlights strengths and gaps, then helps draft a tailored résumé and cover letter for a selected job.

## What works today

- Paste a résumé and choose a location or a remote preference. Search infers target titles and seniority from the résumé, queries Adzuna, deduplicates results by title, company, and location, and returns up to 20 ranked postings with source links.
- Search fit scores and Apply, Maybe, and Skip labels come from rules for title overlap, skills, seniority, location, and listing quality. Adzuna supplies the underlying listings.
- Tailor a résumé and cover letter from a job card. The Edge Function tries Anthropic, then OpenAI if configured, then a local template. Drafts can be copied or exported as Word documents or PDFs. Applications are submitted by the user outside the app.
- The separate `assess-fit` endpoint accepts a job description and a résumé and returns a first-person Anthropic assessment. The current landing page exposes search and tailoring.

The frontend uses React 18, TypeScript, Vite, Tailwind CSS, and shadcn/ui. The backend uses Supabase Edge Functions on Deno. Vitest runs automated tests using fixture data and mocked API calls. The app keeps search results, résumés, and drafts in React state. The repository has no database migrations, and the generated Supabase types list no public tables.

## Local development

Install Node.js 18+ and npm. Use the Supabase CLI and Docker if you plan to run a local Supabase stack. Deno is optional for type-checking Edge Functions.

```bash
npm ci
```

Create an ignored `.env` file at the repository root. Use a URL and browser-safe key from the same project or local stack.

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=your-publishable-or-legacy-anon-key
```

Vite exposes these variables in the browser bundle. Keep provider credentials and Supabase secret or service-role keys in the server environment. Before using a linked environment, verify that the Vite URL, the CLI project, and the intended Edge Functions are for the same project. [Vite environment variables](https://vite.dev/guide/env-and-mode.html) · [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)

For a local Supabase stack, put the server variables in an ignored file such as `supabase/.env.local`. Use the local API URL and browser key reported by Supabase.

```bash
supabase start
supabase functions serve --env-file supabase/.env.local
```

For a hosted environment, set the same variables as Edge Function secrets on the intended Supabase project.

| Server variable | Used by |
| --- | --- |
| `ADZUNA_APP_ID` and `ADZUNA_APP_KEY` | Required for real listings from `search-jobs` |
| `ANTHROPIC_API_KEY` | Required for `assess-fit` and used as the first provider for tailoring |
| `ANTHROPIC_MODEL` | Optional model override for both Anthropic calls. Defaults to `claude-sonnet-5-5` |
| `OPENAI_API_KEY` | Optional fallback for `tailor-application`, using `gpt-4.1-mini` |

```bash
npm run dev
```

## Edge Functions

| Function | Input | Output |
| --- | --- | --- |
| `search-jobs` | `resumeText` (also accepts `resume`), location, remote preference, and optional target titles | Ranked Adzuna listings and search metadata |
| `assess-fit` | `jobDescription` and `resume` | A structured, first-person assessment of strengths and gaps |
| `tailor-application` | `resume` and a job object | `resume` and `cover_letter` drafts |

Supabase exposes these functions under `/functions/v1/`. Test and deploy functions against your intended Supabase project according to its authentication settings. The current handlers have no user-level authorization and use wildcard CORS. The app currently has no sign-in flow. Use an isolated development or staging project for testing. [Supabase function configuration](https://supabase.com/docs/guides/functions/function-configuration)

## Verification

```bash
npm run test
npm run build
npm run lint
npx tsc --noEmit -p tsconfig.app.json
deno check --no-lock supabase/functions/search-jobs/index.ts supabase/functions/assess-fit/index.ts supabase/functions/tailor-application/index.ts
```

Tests cover Adzuna queries and field mapping, deduplication, ranking, skill extraction, the tailoring and assessment provider paths, and document generation. They use synthetic résumés and mocked API calls and require no provider accounts.

## Author

**Joseph Kamil** — AI/ML Engineer based in Los Angeles, CA

- GitHub: [@kamilj62](https://github.com/kamilj62)
- Email: kamilj@umich.edu

## License

MIT
