import { AIProviderError, createAIProvider, createConcurrencyGuard, type AIProviderConfig } from "../../supabase/functions/_shared/ai-provider.ts";
import { isRecord, isUuid, jsonResponse } from "../../supabase/functions/_shared/http.ts";
import { parseResumeProfile, ResumeParseError } from "../../supabase/functions/_shared/resume-parser.ts";
import { ZERO_COST_AI_MESSAGE } from "../../supabase/functions/_shared/cost-mode.ts";

const MAX_BODY_BYTES = 96 * 1024;
export const LOCAL_RESUME_TOTAL_DEADLINE_MS = 360_000;
const allowedOrigins = new Set(["http://127.0.0.1:8080", "http://localhost:8080"]);

type WindowEntry = { minute: number[]; day: number[] };
export type LocalResumeMiddlewareOptions = {
  config: AIProviderConfig;
  supabaseUrl: string;
  publicKey: string;
  fetcher?: typeof fetch;
  now?: () => number;
};

export function createLocalResumeHandler(options: LocalResumeMiddlewareOptions) {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  const windows = new Map<string, WindowEntry>();
  const provider = createAIProvider(options.config, fetcher);
  const concurrency = createConcurrencyGuard(1, options.config.kind);

  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get("origin");
    if (origin && !allowedOrigins.has(origin)) return jsonResponse({ error: "Origin is not allowed" }, 403);
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "POST" });
    const authorization = request.headers.get("authorization");
    if (!authorization || !/^Bearer [^\s]+$/i.test(authorization)) return jsonResponse({ error: "Sign in required" }, 401);

    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > MAX_BODY_BYTES) return jsonResponse({ error: "Request is too large" }, 413);
    let body: unknown;
    try {
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > MAX_BODY_BYTES) return jsonResponse({ error: "Request is too large" }, 413);
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      return jsonResponse({ error: "Expected a valid JSON body" }, 400);
    }
    if (!isRecord(body) || body.consent !== true) return jsonResponse({ error: "Consent is required before AI résumé parsing" }, 400);
    if (typeof body.resumeText !== "string" || !body.resumeText.trim()) return jsonResponse({ error: "Résumé text is required" }, 400);
    if (body.resumeText.length > 20_000) return jsonResponse({ error: "Résumé text exceeds the 20,000-character limit" }, 413);

    let auth: Response;
    try {
      auth = await fetcher(`${options.supabaseUrl.replace(/\/$/, "")}/auth/v1/user`, {
        headers: { apikey: options.publicKey, authorization },
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      return jsonResponse({ error: "Sign-in verification is temporarily unavailable" }, 503);
    }
    if ([400, 401, 403, 422].includes(auth.status)) return jsonResponse({ error: "Sign in required" }, 401);
    if (!auth.ok) return jsonResponse({ error: "Sign-in verification is temporarily unavailable" }, 503);
    let user: unknown;
    try { user = await auth.json(); } catch { return jsonResponse({ error: "Sign-in verification is temporarily unavailable" }, 503); }
    if (!isRecord(user) || !isUuid(user.id) || user.role !== "authenticated" || user.is_anonymous === true) {
      return jsonResponse({ error: "Sign in required" }, 401);
    }

    if (options.config.kind === "anthropic" && options.config.zeroCostMode) {
      return jsonResponse({ code: "zero_cost_mode", error: ZERO_COST_AI_MESSAGE }, 503);
    }

    const timestamp = now();
    const prior = windows.get(user.id) ?? { minute: [], day: [] };
    prior.minute = prior.minute.filter((item) => item > timestamp - 60_000);
    prior.day = prior.day.filter((item) => item > timestamp - 86_400_000);
    if (prior.minute.length >= 1 || prior.day.length >= 5) {
      const retryAfter = prior.minute.length >= 1
        ? Math.ceil((prior.minute[0] + 60_000 - timestamp) / 1000)
        : Math.ceil((prior.day[0] + 86_400_000 - timestamp) / 1000);
      return jsonResponse({ error: "Résumé parsing limit reached. Please try again later." }, 429, { "Retry-After": String(Math.max(1, retryAfter)) });
    }
    prior.minute.push(timestamp);
    prior.day.push(timestamp);
    windows.set(user.id, prior);

    try {
      const result = await concurrency.run(() => parseResumeProfile(provider, body.resumeText as string, {
        signal: request.signal,
        totalTimeoutMs: LOCAL_RESUME_TOTAL_DEADLINE_MS,
        strategy: "section-aware",
        onDiagnostics: (diagnostics) => {
          console.info(`Local AI résumé stage counts: ${JSON.stringify(diagnostics)}`);
        },
      }));
      return jsonResponse({ ...result, quota: {
        perMinute: 1,
        remainingMinute: 0,
        perDay: 5,
        remainingDay: Math.max(0, 5 - prior.day.length),
        observedAt: new Date(timestamp).toISOString(),
      }});
    } catch (error) {
      if (error instanceof ResumeParseError && error.kind === "evidence") {
        console.warn(`Local AI résumé result rejected: provider=${provider.kind} reason=evidence_validation`);
        const message = error.attempts > 1
          ? "Profile extraction remained incomplete after one correction attempt. Unverified suggestions were discarded; continue manually or edit your profile."
          : "The extracted details could not be verified against the résumé. Continue manually or edit your profile.";
        return jsonResponse({ error: message }, 422);
      }
      if (error instanceof ResumeParseError && error.kind === "malformed") {
        console.warn(`Local AI résumé result rejected: provider=${provider.kind} reason=malformed_json`);
        const message = error.attempts > 1
          ? "Profile extraction remained incomplete after one correction attempt. No suggestions were saved; continue manually."
          : "The résumé could not be parsed into a reviewable profile. You can continue manually.";
        return jsonResponse({ error: message }, 422);
      }
      const code = error instanceof ResumeParseError ? error.providerError?.code : error instanceof AIProviderError ? error.code : undefined;
      console.warn(`Local AI résumé provider request failed: provider=${provider.kind} reason=${code ?? "unknown"}`);
      if (code === "busy") return jsonResponse({ error: "Résumé parsing is busy. Please try again shortly." }, 429);
      if (code === "cancelled") return jsonResponse({ error: "Résumé extraction was canceled." }, 499);
      if (code === "timeout") return jsonResponse({ error: "Local AI extraction exceeded its inference deadline. You can retry or continue manually." }, 504);
      return jsonResponse({ error: "Ollama is unavailable or could not complete the request. Check that it is running, then retry or continue manually." }, 502);
    }
  };
}
