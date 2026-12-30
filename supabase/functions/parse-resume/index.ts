import { AIProviderError, createAIProvider, createConcurrencyGuard, resolveAIProviderConfig } from "../_shared/ai-provider.ts";
import { isRecord, jsonResponse } from "../_shared/http.ts";
import { parseResumeProfile, ResumeParseError } from "../_shared/resume-parser.ts";
import { protectedEndpoint } from "../_shared/protected-endpoint.ts";
import { isZeroCostMode, ZERO_COST_AI_MESSAGE } from "../_shared/cost-mode.ts";

const concurrency = createConcurrencyGuard(1, "anthropic");
const envNames = ["AI_PROVIDER", "OLLAMA_BASE_URL", "OLLAMA_MODEL", "OLLAMA_NUM_CTX", "AI_REQUEST_TIMEOUT_MS", "AI_MAX_OUTPUT_TOKENS", "ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"];

Deno.serve(protectedEndpoint("parse-resume", async (body, context) => {
  if (!isRecord(body)) return jsonResponse({ error: "Résumé text is required" }, 400);
  if (body.consent !== true) return jsonResponse({ error: "Consent is required before AI résumé parsing" }, 400);
  if (typeof body.resumeText !== "string" || !body.resumeText.trim()) return jsonResponse({ error: "Résumé text is required" }, 400);
  if (body.resumeText.length > 20_000) return jsonResponse({ error: "Résumé text exceeds the 20,000-character limit" }, 413);

  if (isZeroCostMode({ CFF_ZERO_COST_MODE: Deno.env.get("CFF_ZERO_COST_MODE") })) {
    return jsonResponse({ code: "zero_cost_mode", error: ZERO_COST_AI_MESSAGE }, 503);
  }

  let config;
  try {
    const env = Object.fromEntries([...envNames, "CFF_ZERO_COST_MODE"].map((name) => [name, Deno.env.get(name)]));
    config = resolveAIProviderConfig(env);
  } catch {
    console.error("AI provider configuration invalid: parse-resume");
    return jsonResponse({ error: "Résumé parsing is unavailable" }, 503);
  }
  if (config.kind !== "anthropic") {
    console.warn("AI provider configuration unsupported: provider=ollama target=edge");
    return jsonResponse({ error: "The configured provider is unavailable in this server environment" }, 503);
  }

  try {
    const provider = createAIProvider(config);
    const result = await concurrency.run(() => parseResumeProfile(provider, body.resumeText as string));
    return jsonResponse({ ...result, quota: context.quota });
  } catch (error) {
    if (error instanceof ResumeParseError && error.kind === "evidence") {
      console.warn(`AI résumé result rejected: provider=${config.kind} reason=evidence_validation`);
      const message = error.attempts > 1
        ? "Profile extraction remained incomplete after one correction attempt. Unverified suggestions were discarded; continue manually or edit your profile."
        : "The extracted details could not be verified against the résumé. Continue manually or edit your profile.";
      return jsonResponse({ error: message }, 422);
    }
    if (error instanceof ResumeParseError && error.kind === "malformed") {
      console.warn(`AI résumé result rejected: provider=${config.kind} reason=malformed_json`);
      const message = error.attempts > 1
        ? "Profile extraction remained incomplete after one correction attempt. No suggestions were saved; continue manually."
        : "The résumé could not be parsed into a reviewable profile. You can continue manually.";
      return jsonResponse({ error: message }, 422);
    }
    const providerError = error instanceof ResumeParseError ? error.providerError : error instanceof AIProviderError ? error : undefined;
    const reason = providerError?.code ?? "unknown";
    console.warn(`AI résumé provider request failed: provider=${config.kind} reason=${reason}`);
    if (providerError?.code === "busy") return jsonResponse({ error: "Résumé parsing is busy. Please try again shortly." }, 429);
    return jsonResponse({ error: "Résumé profile extraction timed out or failed. You can continue manually." }, providerError?.code === "configuration" ? 503 : 502);
  }
}));
