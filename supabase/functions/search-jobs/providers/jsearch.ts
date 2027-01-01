import {
  JobProviderError,
  type JobProvider,
  type NormalizedJobRecord,
  type ProviderBudget,
  type ProviderBudgetDecision,
  type ProviderSearchQuery,
} from "./types.ts";

const API_URL = "https://api.openwebninja.com/jsearch/search-v2";
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_PAGES = 3;
const MAX_CURSOR_LENGTH = 4_000;
const MAX_DESCRIPTION_LENGTH = 24_000;
const MAX_LISTING_ID_LENGTH = 1_000;
const MAX_RESPONSE_BYTES = 7_500_000;

type SnapshotEnvelope = {
  allowed: boolean;
  action?: "refresh" | "fresh" | "stale" | "refreshing";
  lease_id?: unknown;
  reason?: ProviderBudgetDecision["reason"];
  retry_after?: number;
  records?: unknown;
};

type PageResult = { rows: unknown[]; cursor: string | null };

/**
 * JSearch is a real-time, multi-publisher feed. No listing is normalized,
 * cached, returned, or matched unless the exact source publisher currently has
 * a verified database authorization. The API key is supplied only by the
 * server-side caller and is never included in diagnostics or errors.
 */
export class JSearchProvider implements JobProvider {
  readonly id = "jsearch" as const;
  private readonly pending = new Map<string, Promise<NormalizedJobRecord[]>>();
  private providerRequests = 0;
  private cacheHits = 0;
  private partialQueries = 0;

  constructor(private readonly apiKey: string, private readonly fetcher: typeof fetch = fetch) {}

  diagnostics() {
    return { providerRequests: this.providerRequests, cacheHits: this.cacheHits, partialQueries: this.partialQueries };
  }

  async search(query: ProviderSearchQuery, budget: ProviderBudget): Promise<NormalizedJobRecord[]> {
    const title = query.title.trim().slice(0, 100);
    const location = query.location.trim().slice(0, 160);
    if (!title || !location || !this.apiKey) throw new JobProviderError(this.id, "unavailable");
    const remoteOnly = query.workplaceScope === "remote" || /^remote$/i.test(location);
    // JSearch always searches within the United States for this integration.
    // Remote geographic eligibility remains unknown unless the listing itself
    // authoritatively states its accepted regions.
    const searchText = remoteOnly ? `${title} remote` : `${title} in ${location}`;
    const key = await sha256(JSON.stringify({ searchText, remoteOnly, country: "us" }));
    const existing = this.pending.get(key);
    if (existing) return await existing;
    const request = this.loadSnapshot(searchText, remoteOnly, key, budget);
    this.pending.set(key, request);
    try { return await request; } finally { this.pending.delete(key); }
  }

  private async loadSnapshot(searchText: string, remoteOnly: boolean, cacheKey: string, budget: ProviderBudget): Promise<NormalizedJobRecord[]> {
    if (!budget.claimSnapshot || !budget.completeSnapshot || !budget.releaseSnapshot || !budget.authorizePublishers) {
      throw new JobProviderError(this.id, "unavailable");
    }
    let envelope: SnapshotEnvelope;
    try {
      const raw = await budget.claimSnapshot(this.id, cacheKey);
      if (!isRecord(raw) || typeof raw.allowed !== "boolean") throw new Error("invalid snapshot gate");
      envelope = raw as SnapshotEnvelope;
    } catch {
      throw new JobProviderError(this.id, "unavailable");
    }
    if (!envelope.allowed) throw blockedError(this.id, envelope);

    const cached = parseCachedRecords(envelope.records);
    if (envelope.action !== "refresh" && cached.some((record) => record.providerMetadata?.jsearchPaginationIncomplete === true)) {
      this.partialQueries += 1;
    }
    if (envelope.action === "fresh" || envelope.action === "stale") {
      this.cacheHits += 1;
      return filterSearchMode(cached, remoteOnly);
    }
    if (envelope.action === "refreshing") {
      if (cached.length) { this.cacheHits += 1; return filterSearchMode(cached, remoteOnly); }
      throw new JobProviderError(this.id, "unavailable", 2);
    }
    if (envelope.action !== "refresh") throw new JobProviderError(this.id, "invalid_response");
    const leaseId = typeof envelope.lease_id === "string" && /^[0-9a-f-]{36}$/i.test(envelope.lease_id) ? envelope.lease_id : null;
    if (!leaseId) throw new JobProviderError(this.id, "invalid_response");

    let completed = false;
    try {
      const rows: unknown[] = [];
      const seenIds = new Set<string>();
      const seenCursors = new Set<string>();
      let cursor: string | null = null;
      let partial = false;

      for (let page = 0; page < MAX_PAGES; page += 1) {
        if (cursor !== null) {
          if (seenCursors.has(cursor)) { partial = true; break; }
          seenCursors.add(cursor);
        }
        let decision: ProviderBudgetDecision;
        try { decision = await budget.reserve(this.id); }
        catch { throw new JobProviderError(this.id, "unavailable"); }
        if (!decision.allowed) {
          if (rows.length > 0) { partial = true; break; }
          throw new JobProviderError(this.id, decision.reason ?? "budget_exhausted", decision.retryAfterSeconds);
        }

        if (!Number.isFinite(decision.requestBeforeMs) || Date.now() >= (decision.requestBeforeMs ?? 0)) {
          throw new JobProviderError(this.id, "unavailable");
        }

        const params = new URLSearchParams({ query: searchText, country: "us", num_pages: "1" });
        if (remoteOnly) params.set("work_from_home", "true");
        if (cursor) params.set("cursor", cursor);
        this.providerRequests += 1;
        const response = await this.fetchPage(params);
        const payload = await parseResponse(response, this.id, budget);
        const pageResult = parsePage(payload);
        for (const row of pageResult.rows) {
          if (!isRecord(row)) continue;
          const rawId = listingId(row);
          if (!rawId) continue;
          const publisherKey = normalizePublisherKey(row.job_publisher);
          if (!publisherKey) continue;
          const dedupeKey = `${publisherKey}\u0000${rawId}`;
          if (seenIds.has(dedupeKey)) continue;
          seenIds.add(dedupeKey);
          rows.push(row);
        }
        cursor = pageResult.cursor;
        if (cursor === null) break;
        if (cursor.length > MAX_CURSOR_LENGTH || seenCursors.has(cursor)) { partial = true; break; }
        if (page === MAX_PAGES - 1) partial = true;
      }

      const publisherKeys = [...new Set(rows.flatMap((raw) => isRecord(raw) ? [normalizePublisherKey(raw.job_publisher)].filter((key): key is string => Boolean(key)) : []))];
      let authorized: Array<{ key: string; cacheTtlSeconds: number; displayName?: string }>;
      try { authorized = await budget.authorizePublishers(this.id, publisherKeys); }
      catch { throw new JobProviderError(this.id, "permission_required"); }
      const authorizedByKey = new Map(authorized.filter((item) => Number.isInteger(item.cacheTtlSeconds) && item.cacheTtlSeconds >= 60)
        .map((item) => [item.key, { cacheTtlSeconds: Math.min(item.cacheTtlSeconds, 86_400), displayName: item.displayName }]));
      const recordsById = new Map<string, NormalizedJobRecord>();
      for (const raw of rows) {
        if (!isRecord(raw)) continue;
        const publisherKey = normalizePublisherKey(raw.job_publisher);
        const authorization = publisherKey ? authorizedByKey.get(publisherKey) : undefined;
        if (!publisherKey || authorization === undefined) continue;
        const normalized = await normalizeJSearchListing(raw, publisherKey, partial, authorization.displayName);
        if (normalized && !recordsById.has(normalized.providerJobId)) recordsById.set(normalized.providerJobId, normalized);
      }
      const records = [...recordsById.values()];
      if (partial) this.partialQueries += 1;
      // The database rechecks publisher authorization, subscription expiry,
      // row limits, and the earliest source-specific cache expiry at commit.
      const saved = await budget.completeSnapshot(this.id, cacheKey, records, leaseId);
      if (!Array.isArray(saved)) throw new JobProviderError(this.id, "unavailable");
      completed = true;
      return filterSearchMode(parseCachedRecords(saved), remoteOnly);
    } catch (error) {
      if (error instanceof JobProviderError) throw error;
      throw new JobProviderError(this.id, "unavailable", 0, true);
    } finally {
      if (!completed) {
        try { await budget.releaseSnapshot(this.id, cacheKey, leaseId); } catch { /* Lease expiry is the final recovery path. */ }
      }
    }
  }

  private async fetchPage(params: URLSearchParams): Promise<Response> {
    try {
      return await this.fetcher(`${API_URL}?${params.toString()}`, {
        method: "GET",
        headers: { accept: "application/json", "x-api-key": this.apiKey },
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new JobProviderError(this.id, "unavailable", 0, true);
    }
  }
}

export async function normalizeJSearchListing(
  value: unknown,
  authorizedPublisherKey: string,
  paginationIncomplete = false,
  authorizedPublisherName?: string,
): Promise<NormalizedJobRecord | null> {
  if (!isRecord(value) || !authorizedPublisherKey) return null;
  const id = listingId(value);
  const publisher = safeText(value.job_publisher, 120);
  const publisherKey = normalizePublisherKey(publisher);
  if (!id || !publisher || publisherKey !== authorizedPublisherKey) return null;
  const title = safeText(value.job_title, 300);
  const company = safeText(value.employer_name, 300);
  if (!title || !company) return null;

  const descriptionValue = typeof value.job_description === "string" ? value.job_description.trim() : "";
  const description = descriptionValue.slice(0, MAX_DESCRIPTION_LENGTH);
  const postedAt = parseDate(value.job_posted_at_datetime_utc);
  const country = normalizeCountry(value.job_country);
  if (country && country !== "US") return null;
  const structuredWorkplace = safeText(value.work_arrangement, 40).toLowerCase();
  const workplace: NormalizedJobRecord["workplace"] = value.job_is_remote === true || (value.job_is_remote === undefined && structuredWorkplace === "remote") ? "remote"
    : /^(?:hybrid)$/.test(structuredWorkplace) ? "hybrid"
    : /^(?:onsite|on-site|office)$/.test(structuredWorkplace) ? "onsite"
    : "unknown";
  const min = validAmount(value.job_min_salary);
  const max = validAmount(value.job_max_salary);
  if (min !== null && max !== null && min > max) return null;
  const period = normalizePeriod(value.job_salary_period);
  const employmentTypes = Array.isArray(value.job_employment_types)
    ? value.job_employment_types.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean).slice(0, 8)
    : [];
  const validApply = safePublicHttpUrl(value.job_apply_link);
  const validSource = safePublicHttpUrl(value.job_google_link);
  // Provider IDs are only guaranteed within a publisher namespace. Including
  // the normalized publisher prevents cross-publisher collisions from hiding
  // one listing during result deduplication.
  const digest = await sha256(`${publisherKey}\u0000${id}`);

  return {
    provider: "jsearch",
    providerJobId: `jsh-${digest}`,
    sourceAttribution: `JSearch via ${safeText(authorizedPublisherName, 120) || publisher}`,
    title,
    company,
    location: safeText(value.job_location, 300) || "Location not provided",
    description,
    descriptionCompleteness: "unknown",
    descriptionTruncated: descriptionValue.length > MAX_DESCRIPTION_LENGTH,
    originalUrl: validSource,
    applicationUrl: validApply,
    publishedAt: postedAt,
    expiresAt: null,
    salaryMin: min,
    salaryMax: max,
    // The sampled search-v2 listing has no salary currency property. Do not
    // assume USD from country or a dollar sign embedded in salary text.
    salaryCurrency: null,
    salaryPeriod: period,
    category: null,
    workplace,
    employmentType: employmentTypes.length ? employmentTypes.join(", ").slice(0, 300) : safeText(value.job_employment_type, 120) || null,
    geographicEligibility: null,
    geographicEligibilityStatus: workplace === "remote" ? "unknown" : undefined,
    providerMetadata: {
      jsearchPublisher: publisher,
      jsearchPublisherKey: publisherKey,
      ...(country ? { jsearchReportedCountry: country } : {}),
      ...(paginationIncomplete ? { jsearchPaginationIncomplete: true } : {}),
    },
  };
}

function parsePage(payload: unknown): PageResult {
  if (!isRecord(payload) || !isRecord(payload.data) || !Array.isArray(payload.data.jobs) || payload.data.jobs.length > 10 ||
    typeof payload.status !== "string" || payload.status.length > 30 || typeof payload.request_id !== "string" ||
    !payload.request_id.trim() || payload.request_id.length > 300 || !isRecord(payload.parameters) ||
    !("cursor" in payload.data)) {
    throw new JobProviderError("jsearch", "invalid_response", 0, true);
  }
  if (typeof payload.status === "string" && !/^(?:success|ok|200)$/i.test(payload.status.trim())) {
    throw new JobProviderError("jsearch", "invalid_response", 0, true);
  }
  const cursorValue = payload.data.cursor;
  if (cursorValue !== null && (typeof cursorValue !== "string" || !cursorValue.trim())) {
    throw new JobProviderError("jsearch", "invalid_response", 0, true);
  }
  return { rows: payload.data.jobs, cursor: typeof cursorValue === "string" ? cursorValue.trim() : null };
}

async function parseResponse(response: Response, provider: "jsearch", budget: ProviderBudget): Promise<unknown> {
  if (response.status === 429) {
    const delay = retryAfter(response.headers.get("Retry-After"));
    const seconds = Math.max(60, delay);
    try { await budget.cooldown(provider, seconds); } catch { /* Reservation budget still blocks immediate repeated calls. */ }
    throw new JobProviderError(provider, "rate_limited", seconds, true);
  }
  if (response.status === 401 || response.status === 403) throw new JobProviderError(provider, "permission_required", 0, true);
  if (!response.ok) throw new JobProviderError(provider, "unavailable", 0, true);
  try { return await readBoundedJson(response); }
  catch { throw new JobProviderError(provider, "invalid_response", 0, true); }
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) throw new Error("Response too large");
  if (!response.body) throw new Error("Missing response body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => {});
        throw new Error("Response too large");
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { reader.releaseLock(); }
}

function blockedError(provider: "jsearch", envelope: SnapshotEnvelope): JobProviderError {
  const reason = envelope.reason === "disabled" || envelope.reason === "permission_required" || envelope.reason === "rate_limited" || envelope.reason === "budget_exhausted"
    ? envelope.reason : "unavailable";
  return new JobProviderError(provider, reason, finiteNonnegative(envelope.retry_after));
}

function parseCachedRecords(value: unknown): NormalizedJobRecord[] {
  if (!Array.isArray(value) || value.length > 100) return [];
  return value.filter((item): item is NormalizedJobRecord => isRecord(item) && item.provider === "jsearch" &&
    typeof item.providerJobId === "string" && typeof item.title === "string" && typeof item.sourceAttribution === "string" &&
    isRecord(item.providerMetadata) && typeof item.providerMetadata.jsearchPublisherKey === "string");
}

function filterSearchMode(records: NormalizedJobRecord[], remoteOnly: boolean): NormalizedJobRecord[] {
  return records.filter((record) => remoteOnly ? record.workplace === "remote" : record.workplace !== "remote");
}

function listingId(value: Record<string, unknown>): string | null {
  for (const field of ["job_id", "job_uid"]) {
    const raw = value[field];
    if (typeof raw === "string" && raw.trim() && raw.length <= MAX_LISTING_ID_LENGTH) return raw.trim();
    if (typeof raw === "number" && Number.isSafeInteger(raw)) return String(raw);
  }
  return null;
}

function normalizePublisherKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  return normalized && normalized.length <= 120 && /^[\p{L}\p{N}][\p{L}\p{N} .&'()+_-]*$/u.test(normalized) ? normalized : null;
}

function safePublicHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2_000) return null;
  try {
    const url = new URL(value);
    if (!new Set(["http:", "https:"]).has(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (!host.includes(".") || host.startsWith("[") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      /^(?:127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) || /^172\.(?:1[6-9]|2\d|3[01])\./.test(host)) return null;
    return url.toString();
  } catch { return null; }
}

function safeText(value: unknown, limit: number): string {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

function parseDate(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 80) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function validAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10_000_000 ? value : null;
}

function normalizePeriod(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (["year", "yearly", "annual", "annually"].includes(normalized)) return "annual";
  if (["month", "monthly"].includes(normalized)) return "monthly";
  if (["week", "weekly"].includes(normalized)) return "weekly";
  if (["day", "daily"].includes(normalized)) return "daily";
  if (["hour", "hourly"].includes(normalized)) return "hourly";
  return null;
}

function retryAfter(value: string | null): number {
  if (!value) return 60;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(3_600, Math.max(1, Math.ceil(seconds)));
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.min(3_600, Math.max(1, Math.ceil((date - Date.now()) / 1000))) : 60;
}

function finiteNonnegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.min(86_400, Math.ceil(value)) : 0;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeCountry(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z]{2}$/.test(value.trim()) ? value.trim().toUpperCase() : null;
}
