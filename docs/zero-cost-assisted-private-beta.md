# Zero-cost assisted private beta

## Configuration

Set the server-only Supabase Edge Function environment variable:

```text
CFF_ZERO_COST_MODE=true
```

The mode is fail-closed: it is enabled when the variable is unset or has any value other than the exact string `false` (case-insensitive, surrounding whitespace ignored). Only an explicit server-side `CFF_ZERO_COST_MODE=false` permits paid provider inference. Do not put this variable or provider credentials in a browser request. Existing Anthropic/OpenAI secrets may remain configured; enabled zero-cost mode never sends them in a provider request.

Build the frontend with:

```text
VITE_ZERO_COST_BETA_MODE=true
```

This public build flag changes only the interface. It hides optional hosted AI résumé suggestions and explains the manual alternative. It cannot enable or disable server inference. The server flag is authoritative. Production UI defaults to zero-cost messaging unless explicitly built with `VITE_ZERO_COST_BETA_MODE=false`; server inference still remains zero-cost unless the server is explicitly opted out.

For a local development build, local Ollama may be used if it is already installed and configured. The shared server-side provider adapter permits loopback Ollama but rejects paid Anthropic inference in zero-cost mode. Hosted Edge Functions do not require or call a user’s local Ollama instance.

## Behavior in zero-cost mode

- **Résumé import:** PDF, DOCX, and TXT upload, on-device text extraction, private storage, version management, and text review remain available. Optional AI profile suggestions are hidden in the beta UI. Users can enter and confirm profile details manually. If a client directly invokes `parse-resume`, the server returns a typed `zero_cost_mode` response without contacting Anthropic or Ollama.
- **Discovery and matching:** existing authorized provider search, deterministic ranking, eligibility assessment, and evidence explanations remain in place. Provider permission, cache, retention, and request-budget checks are unchanged.
- **Fit assessment:** `assess-fit` returns a deterministic assisted explanation based on the stored match and server-recomputed mandatory eligibility. Unknown mandatory requirements remain Review. A low-relevance Skip is described separately from confirmed incompatibility.
- **Drafting:** `tailor-application` creates a deterministic template using only the selected résumé and persisted listing facts. It does not invent achievements. Existing provider-source restrictions, listing lifecycle checks, résumé ownership, Skip handling, and review/approval workflows remain in force. The response identifies `generation_mode=deterministic_assisted`.
- **Agent:** `run-agent` performs existing searches and calls the deterministic assessment and template-drafting endpoints. It returns `assistanceMode=zero_cost_assisted`. A client-supplied `provider`, `useAI`, or similar field does not change server mode. Drafts still require user review and the existing explicit transfer/approval steps; nothing is submitted automatically.
- **External providers:** no Anthropic or OpenAI request is made while zero-cost mode is enabled, even if server credentials exist. Direct calls from the shared Anthropic provider adapter are rejected before network access.

## Endpoint audit

| Entry point | Zero-cost behavior |
| --- | --- |
| `parse-resume` | Returns a safe unavailable response before provider configuration or inference. |
| `assess-fit` | Uses deterministic eligibility and stored match information; returns Review if eligibility is unresolved. |
| `tailor-application` | Skips Anthropic and OpenAI and returns the existing résumé-grounded deterministic template. |
| `run-agent` | Has no model client; its child assessment and drafting endpoints independently enforce server mode. Response reports assisted mode. |
| Shared AI provider adapter | Rejects Anthropic generation in zero-cost mode; local Ollama remains available only where the local development server explicitly configures it. |
| Local Vite AI middleware | Uses the same shared adapter guard; a browser request cannot switch provider or change server configuration. |

## Hosted deployment checklist

1. Confirm the hosted project reference is `ghpswwhpuvdgvdftoqsg`.
2. Set `CFF_ZERO_COST_MODE=true` in the server-side Edge Function environment before deploying the matching frontend and functions. Do not include it in Vite-exposed variables.
3. Build the frontend with `VITE_ZERO_COST_BETA_MODE=true` and deploy the reviewed frontend and Edge Function code through the normal release process. Do not deploy from a development branch that also contains unrelated unfinished matching changes.
4. Keep existing public signup, anonymous sign-in, provider authorization, RLS, storage, request-budget, and application approval settings unchanged.
5. In an authorized test account, verify PDF/DOCX/TXT import and private résumé management; manual profile completion; deterministic search and evidence presentation; Review/Skip handling; deterministic draft generation; and manual approval/tracking.
6. With provider credentials configured, invoke each inference endpoint using synthetic data and a request body that asks for AI. Verify `parse-resume` returns `code=zero_cost_mode`, assessment/drafting return deterministic modes, and no request reaches Anthropic/OpenAI. Do not test with real résumé data in external provider logs.
7. Confirm ordinary user sign-in, invitation acceptance, password recovery, résumé ownership isolation, and application approval work on the actual HTTPS beta origin.
8. Keep any future paid inference opt-out (`CFF_ZERO_COST_MODE=false`) behind a separate reviewed server configuration change. The browser flag alone cannot enable it.

This implementation is local and has not changed hosted settings. Local tests prove the code path’s behavior; they do not establish hosted deployment state or hosted inference cost controls.
