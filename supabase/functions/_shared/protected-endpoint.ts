import { isRecord, isUuid, jsonResponse } from "./http.ts";

const limits = {
  "search-jobs": { bytes: 96 * 1024, minute: 5, day: 40 },
  "assess-fit": { bytes: 128 * 1024, minute: 4, day: 30 },
  "tailor-application": { bytes: 128 * 1024, minute: 3, day: 20 },
  "run-agent": { bytes: 16 * 1024, minute: 1, day: 5 },
  "parse-resume": { bytes: 96 * 1024, minute: 1, day: 5 },
};

type Operation = keyof typeof limits;
type RunStatus = "completed" | "partial" | "failed";
type AgentQuota = {
  perMinute: number;
  remainingMinute: number | null;
  perDay: number;
  remainingDay: number | null;
  observedAt: string;
};
export type ServerJobRecord = {
  source: string; title: string; company: string; location: string; description: string;
  sourceUrl?: string | null; applicationUrl?: string | null; expiresAt?: string | null; closedAt?: string | null;
  redactedAt?: string | null; providerIdTombstoned?: boolean;
  providerMetadata?: Record<string, unknown>;
};
export type ServerJobMatch = { fitScore: number; originalFitScore: number; recommendation: "apply" | "maybe" | "skip" };
export type ServerResumeVersion = { id: string; label: string; category: string; version: number; isDefault: boolean; resumeText: string };
type AgentContext = {
  runId: string;
  quota: AgentQuota;
  createToolSession: () => {
    supabaseUrl: string;
    anonKey: string;
    accessToken: string;
  };
  rpc: (name: "record_job_search" | "record_job_search_with_resume_selection" | "set_job_match_resume_selection" | "persist_agent_result" | "reserve_job_provider_request" | "set_job_provider_cooldown" | "claim_jobicy_snapshot" | "complete_jobicy_snapshot" | "release_jobicy_snapshot" | "claim_job_provider_snapshot" | "complete_job_provider_snapshot" | "release_job_provider_snapshot" | "authorize_job_provider_sources", args: Record<string, unknown>) => Promise<unknown>;
  readResume: (id: string) => Promise<string | null>;
  readActiveResumes: (limit?: number, ids?: string[]) => Promise<ServerResumeVersion[]>;
  readResumeVersions: (ids: string[]) => Promise<Array<{ id: string; resumeText: string }>>;
  readJob: (id: string) => Promise<ServerJobRecord | null>;
  readJobMatch: (id: string) => Promise<ServerJobMatch | null>;
  readCandidateProfile: () => Promise<Record<string, unknown> | null>;
  markPartial: () => void;
};
export type ProviderBudgetContext = Pick<AgentContext, "rpc" | "readCandidateProfile">;
type Endpoint = (body: unknown, context: AgentContext) => Promise<Response>;
type PreflightContext = Pick<AgentContext, "readCandidateProfile">;
type Preflight = (body: unknown, context: PreflightContext) => Promise<Response | undefined>;

function cors(origin: string | null): Headers | null {
  const headers = new Headers({ Vary: "Origin", "Cache-Control": "no-store" });
  if (!origin) return headers;

  const allowed = (Deno.env.get("ALLOWED_ORIGINS") ?? "http://localhost:8080,http://127.0.0.1:8080")
    .split(",").map((item) => item.trim());
  if (!allowed.includes(origin)) return null;

  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "authorization, x-client-info, apikey, content-type");
  headers.set("Access-Control-Expose-Headers", "Retry-After");
  return headers;
}

class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function readBody(req: Request, maxBytes: number): Promise<unknown> {
  if (Number(req.headers.get("content-length")) > maxBytes) {
    throw new RequestError("Request is too large", 413);
  }
  if (!req.body) throw new RequestError("Expected a JSON body", 400);

  const reader = req.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new RequestError("Request is too large", 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError("Expected a valid JSON body", 400);
  } finally {
    reader.releaseLock();
  }
}

function positiveLimit(name: string, fallback: number, max: number): number {
  const value = Deno.env.get(name);
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > max) {
    throw new Error("Invalid rate limit configuration");
  }
  return number;
}

async function countRuns(
  url: string,
  userId: string,
  operation: Operation,
  secretKey: string,
  legacyServiceKey: string | undefined,
  since: Date,
): Promise<number | null> {
  const query = new URLSearchParams({
    select: "id",
    user_id: `eq.${userId}`,
    operation: `eq.${operation}`,
    created_at: `gt.${since.toISOString()}`,
  });
  const headers: Record<string, string> = {
    apikey: secretKey,
    Prefer: "count=exact",
    Range: "0-0",
  };
  if (secretKey === legacyServiceKey) headers.authorization = `Bearer ${legacyServiceKey}`;

  try {
    const response = await fetch(`${url}/rest/v1/agent_runs?${query}`, {
      method: "HEAD",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return null;
    const total = response.headers.get("content-range")?.match(/\/(\d+|\*)$/)?.[1];
    return total && total !== "*" ? Number(total) : total === "*" ? 0 : null;
  } catch {
    return null;
  }
}

async function readQuota(
  url: string,
  userId: string,
  operation: Operation,
  secretKey: string,
  legacyServiceKey: string | undefined,
  perMinute: number,
  perDay: number,
): Promise<AgentQuota> {
  const now = Date.now();
  const [minuteCount, dayCount] = await Promise.all([
    countRuns(url, userId, operation, secretKey, legacyServiceKey, new Date(now - 60_000)),
    countRuns(url, userId, operation, secretKey, legacyServiceKey, new Date(now - 86_400_000)),
  ]);
  return {
    perMinute,
    remainingMinute: minuteCount === null ? null : Math.max(0, perMinute - minuteCount),
    perDay,
    remainingDay: dayCount === null ? null : Math.max(0, perDay - dayCount),
    observedAt: new Date(now).toISOString(),
  };
}

export function protectedEndpoint(operation: Operation, endpoint: Endpoint, preflight?: Preflight) {
  return async (req: Request): Promise<Response> => {
    const headers = cors(req.headers.get("origin"));
    if (!headers) return jsonResponse({ error: "Origin is not allowed" }, 403, { Vary: "Origin", "Cache-Control": "no-store" });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (req.method !== "POST") {
      headers.set("Allow", "POST, OPTIONS");
      return jsonResponse({ error: "Method not allowed" }, 405, headers);
    }

    const authorization = req.headers.get("authorization");
    if (!authorization || !/^Bearer [^\s]+$/i.test(authorization)) {
      return jsonResponse({ error: "Sign in required" }, 401, headers);
    }

    try {
      const body = await readBody(req, limits[operation].bytes);
      const url = Deno.env.get("SUPABASE_URL")?.replace(/\/$/, "");
      const publicKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY");
      if (!url || !publicKey) throw new Error("Supabase Auth configuration unavailable");

      const userHeaders = { apikey: publicKey, authorization };
      const authResponse = await fetch(`${url}/auth/v1/user`, {
        headers: userHeaders,
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      });
      if ([400, 401, 403, 422].includes(authResponse.status)) {
        return jsonResponse({ error: "Sign in required" }, 401, headers);
      }
      if (!authResponse.ok) throw new Error("Supabase Auth unavailable");
      const user: unknown = await authResponse.json();
      if (!isRecord(user) || !isUuid(user.id) || user.role !== "authenticated" || user.is_anonymous === true) {
        return jsonResponse({ error: "Sign in required" }, 401, headers);
      }
      const userId = user.id;

      const legacyServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      const secretKey = Deno.env.get("SUPABASE_SECRET_KEY") || legacyServiceKey;
      if (!secretKey) throw new Error("Supabase RPC configuration unavailable");

      let candidateProfilePromise: Promise<Record<string, unknown> | null> | undefined;
      const readCandidateProfile = (): Promise<Record<string, unknown> | null> => {
        candidateProfilePromise ??= (async () => {
          const operationColumn = operation === "tailor-application" || operation === "run-agent" ? "full_name,"
            : operation === "search-jobs" ? "preferred_location," : "";
          const query = new URLSearchParams({
            select: `user_id,${operationColumn}education,employment,certifications,projects,technical_skills,eligibility`,
            user_id: `eq.${userId}`,
          });
          const response = await fetch(`${url}/rest/v1/candidate_profiles?${query}`, {
            headers: userHeaders,
            redirect: "error",
            signal: AbortSignal.timeout(5_000),
          });
          if (!response.ok) throw new Error("Candidate profile lookup failed");
          const rows: unknown = await response.json();
          const profile: unknown = Array.isArray(rows) ? rows[0] : null;
          return isRecord(profile) && profile.user_id === userId ? profile : null;
        })();
        return candidateProfilePromise;
      };

      if (preflight) {
        const response = await preflight(body, { readCandidateProfile });
        if (response) {
          headers.forEach((value, name) => response.headers.set(name, value));
          return response;
        }
      }

      const rpc = async (name: "reserve_agent_run" | "finish_agent_run" | "record_job_search" | "record_job_search_with_resume_selection" | "set_job_match_resume_selection" | "persist_agent_result" | "reserve_job_provider_request" | "set_job_provider_cooldown" | "claim_jobicy_snapshot" | "complete_jobicy_snapshot" | "release_jobicy_snapshot" | "release_job_provider_snapshot" | "claim_job_provider_snapshot" | "complete_job_provider_snapshot" | "authorize_job_provider_sources", args: Record<string, unknown>) => {
        const rpcHeaders: Record<string, string> = { apikey: secretKey, "Content-Type": "application/json" };
        if (secretKey === legacyServiceKey) rpcHeaders.authorization = `Bearer ${legacyServiceKey}`;
        const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
          method: "POST",
          headers: rpcHeaders,
          redirect: "error",
          body: JSON.stringify({ ...args, p_user_id: userId }),
          signal: AbortSignal.timeout(6_000),
        });
        if (!response.ok) throw new Error("Supabase RPC unavailable");
        return name === "finish_agent_run" || name === "set_job_provider_cooldown" || name === "complete_jobicy_snapshot" ||
          name === "release_jobicy_snapshot" || name === "release_job_provider_snapshot"
          ? null : (await response.json() as unknown);
      };

      const prefix = operation.replaceAll("-", "_").toUpperCase();
      const perMinute = positiveLimit(`${prefix}_PER_MINUTE`, limits[operation].minute, 1000);
      const perDay = positiveLimit(`${prefix}_PER_DAY`, limits[operation].day, 100000);
      const reservation = await rpc("reserve_agent_run", {
        p_operation: operation,
        p_per_minute: perMinute,
        p_per_day: perDay,
      });
      const quota = operation === "run-agent"
        ? await readQuota(url, userId, operation, secretKey, legacyServiceKey, perMinute, perDay)
        : { perMinute, remainingMinute: null, perDay, remainingDay: null, observedAt: new Date().toISOString() };
      if (isRecord(reservation) && typeof reservation.retry_after === "number" && reservation.retry_after > 0) {
        headers.set("Retry-After", String(Math.ceil(reservation.retry_after)));
        return jsonResponse({ error: "An agent run is already active or your account quota is reached. Try again later.", quota }, 429, headers);
      }
      if (!isRecord(reservation) || !isUuid(reservation.run_id)) throw new Error("Invalid quota response");

      const readResume = async (id: string): Promise<string | null> => {
        const query = new URLSearchParams({
          select: "resume_text", id: `eq.${id}`, user_id: `eq.${userId}`,
          archived_at: "is.null", deletion_pending_at: "is.null",
        });
        const response = await fetch(`${url}/rest/v1/resumes?${query}`, {
          headers: userHeaders,
          redirect: "error",
          signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) throw new Error("Résumé lookup failed");
        const rows: unknown = await response.json();
        const row: unknown = Array.isArray(rows) ? rows[0] : null;
        return isRecord(row) && typeof row.resume_text === "string" ? row.resume_text : null;
      };
      const readActiveResumes = async (limit = 5, ids?: string[]): Promise<ServerResumeVersion[]> => {
        const boundedLimit = Math.max(1, Math.min(5, Math.floor(limit)));
        if (ids && (ids.length < 1 || ids.length > 5 || new Set(ids).size !== ids.length || ids.some((id) => !isUuid(id)))) {
          throw new Error("Invalid active résumé comparison set");
        }
        const query = new URLSearchParams({
          select: "id,label,category,version,is_default,resume_text",
          user_id: `eq.${userId}`, archived_at: "is.null", deletion_pending_at: "is.null",
          order: "is_default.desc,created_at.desc,id.asc", limit: String(boundedLimit),
        });
        if (ids) query.set("id", `in.(${ids.join(",")})`);
        const response = await fetch(`${url}/rest/v1/resumes?${query}`, {
          headers: userHeaders, redirect: "error", signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) throw new Error("Active résumé lookup failed");
        const rows: unknown = await response.json();
        if (!Array.isArray(rows)) throw new Error("Invalid active résumé response");
        return rows.flatMap((row: unknown) => isRecord(row) && isUuid(row.id) &&
          typeof row.label === "string" && typeof row.category === "string" && typeof row.version === "number" && Number.isInteger(row.version) &&
          typeof row.is_default === "boolean" && typeof row.resume_text === "string" && row.resume_text.trim() &&
          row.resume_text.length <= 20_000
          ? [{ id: row.id, label: row.label, category: row.category, version: row.version, isDefault: row.is_default, resumeText: row.resume_text }]
          : []);
      };
      const readResumeVersions = async (ids: string[]): Promise<Array<{ id: string; resumeText: string }>> => {
        const uniqueIds = [...new Set(ids)];
        if (uniqueIds.length > 20 || uniqueIds.some((id) => !isUuid(id))) throw new Error("Invalid selected résumé versions");
        if (!uniqueIds.length) return [];
        const query = new URLSearchParams({
          select: "id,resume_text", user_id: `eq.${userId}`, archived_at: "is.null",
          deletion_pending_at: "is.null", id: `in.(${uniqueIds.join(",")})`, limit: String(uniqueIds.length),
        });
        const response = await fetch(`${url}/rest/v1/resumes?${query}`, {
          headers: userHeaders, redirect: "error", signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) throw new Error("Selected résumé lookup failed");
        const rows: unknown = await response.json();
        if (!Array.isArray(rows)) throw new Error("Invalid selected résumé response");
        return rows.flatMap((row: unknown) => isRecord(row) && isUuid(row.id) &&
          typeof row.resume_text === "string" && row.resume_text.trim() && row.resume_text.length <= 20_000
          ? [{ id: row.id, resumeText: row.resume_text }] : []);
      };
      const readJob = async (jobId: string): Promise<ServerJobRecord | null> => {
        if (!isUuid(jobId)) return null;
        const query = new URLSearchParams({ select: "source,external_id,title,company,location,description,provider_metadata,source_url,application_url,provider_expires_at,provider_closed_at,provider_redacted_at,provider_permission_expires_at", id: `eq.${jobId}`, limit: "1" });
        const jobHeaders: Record<string, string> = { apikey: secretKey };
        if (secretKey === legacyServiceKey) jobHeaders.authorization = `Bearer ${legacyServiceKey}`;
        const response = await fetch(`${url}/rest/v1/jobs?${query}`, {
          headers: jobHeaders,
          redirect: "error",
          signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) throw new Error("Job source lookup failed");
        const rows: unknown = await response.json();
        const row: unknown = Array.isArray(rows) ? rows[0] : null;
        if (!isRecord(row) || typeof row.source !== "string" || typeof row.title !== "string" ||
          typeof row.company !== "string" || typeof row.location !== "string" || typeof row.description !== "string") return null;
        if (row.source.toLowerCase() === "jsearch") {
          const expiresAt = typeof row.provider_permission_expires_at === "string" ? Date.parse(row.provider_permission_expires_at) : NaN;
          const publisherKey = isRecord(row.provider_metadata) ? row.provider_metadata.jsearchPublisherKey : null;
          if (row.provider_redacted_at != null || !Number.isFinite(expiresAt) || expiresAt <= Date.now() ||
            typeof publisherKey !== "string" || !await readJobMatch(jobId)) return null;
          const activeSources = await rpc("authorize_job_provider_sources", { p_provider: "jsearch", p_source_keys: [publisherKey] });
          if (!Array.isArray(activeSources) || !activeSources.some((source) => isRecord(source) && source.source_key === publisherKey)) return null;
        }
        let providerIdTombstoned = false;
        if (row.source.toLowerCase() === "himalayas" && row.provider_redacted_at == null && typeof row.external_id === "string") {
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(row.external_id));
          const externalIdHash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
          const tombstoneQuery = new URLSearchParams({ select: "external_id_hash", external_id_hash: `eq.${externalIdHash}`, limit: "1" });
          const tombstoneResponse = await fetch(`${url}/rest/v1/himalayas_listing_tombstones?${tombstoneQuery}`, {
            headers: jobHeaders, redirect: "error", signal: AbortSignal.timeout(5_000),
          });
          if (!tombstoneResponse.ok) throw new Error("Job lifecycle lookup failed");
          const tombstones: unknown = await tombstoneResponse.json();
          if (!Array.isArray(tombstones)) throw new Error("Invalid job lifecycle response");
          providerIdTombstoned = tombstones.length > 0;
        }
        return isRecord(row) && typeof row.source === "string" && typeof row.title === "string" &&
          typeof row.company === "string" && typeof row.location === "string" && typeof row.description === "string"
          ? { source: row.source, title: row.title, company: row.company, location: row.location, description: row.description,
            sourceUrl: typeof row.source_url === "string" ? row.source_url : null,
            applicationUrl: typeof row.application_url === "string" ? row.application_url : null,
            expiresAt: typeof row.provider_expires_at === "string" ? row.provider_expires_at : null,
            closedAt: typeof row.provider_closed_at === "string" ? row.provider_closed_at : null,
            redactedAt: typeof row.provider_redacted_at === "string" ? row.provider_redacted_at : null,
            providerIdTombstoned,
            ...(isRecord(row.provider_metadata) ? { providerMetadata: row.provider_metadata } : {}) }
          : null;
      };

      const readJobMatch = async (jobId: string): Promise<ServerJobMatch | null> => {
        if (!isUuid(jobId)) return null;
        const query = new URLSearchParams({ select: "fit_score,original_fit_score,recommendation", job_id: `eq.${jobId}`, user_id: `eq.${userId}`, limit: "1" });
        const response = await fetch(`${url}/rest/v1/job_matches?${query}`, {
          headers: userHeaders,
          redirect: "error",
          signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) throw new Error("Saved job match lookup failed");
        const rows: unknown = await response.json();
        const row: unknown = Array.isArray(rows) ? rows[0] : null;
        return isRecord(row) && typeof row.fit_score === "number" && typeof row.original_fit_score === "number" &&
          (row.recommendation === "apply" || row.recommendation === "maybe" || row.recommendation === "skip")
          ? { fitScore: row.fit_score, originalFitScore: row.original_fit_score, recommendation: row.recommendation }
          : null;
      };

      let finalStatus: RunStatus = "failed";
      let partial = false;
      try {
        const response = await endpoint(body, {
          rpc,
          readResume,
          readActiveResumes,
          readResumeVersions,
          readJob,
          readJobMatch,
          readCandidateProfile,
          runId: reservation.run_id,
          quota,
          createToolSession: () => ({
            supabaseUrl: url,
            anonKey: publicKey,
            accessToken: authorization.slice(7),
          }),
          markPartial: () => { partial = true; },
        });
        finalStatus = response.ok ? (partial ? "partial" : "completed") : "failed";
        headers.forEach((value, name) => response.headers.set(name, value));
        return response;
      } finally {
        try {
          await rpc("finish_agent_run", { p_run_id: reservation.run_id, p_status: finalStatus });
        } catch {
          console.error("Could not finish the agent run");
        }
      }
    } catch (error) {
      if (error instanceof RequestError) return jsonResponse({ error: error.message }, error.status, headers);
      console.error("Protected endpoint could not complete:", operation);
      return jsonResponse({ error: "Service temporarily unavailable" }, 503, headers);
    }
  };
}
