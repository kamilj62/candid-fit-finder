import { htmlToPlainText } from "./jobicy.ts";
import { assessCountryEligibility } from "./geography.ts";
import {
  JobProviderError,
  type JobProvider,
  type NormalizedJobRecord,
  type ProviderBudget,
  type ProviderBudgetDecision,
  type ProviderSearchQuery,
} from "./types.ts";

const SEARCH_URL = "https://himalayas.app/jobs/api/search";
const API_ORIGIN = "https://himalayas.app";
const MAX_JOBS = 100;
const MAX_HTML_LENGTH = 120_000;
const MAX_DESCRIPTION_LENGTH = 30_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 8_000;
// Reconciliation work is deliberately bounded per query refresh. The cursor is
// the persisted availabilityCheckedAt value, so attempted (including unknown)
// checks move behind unattempted records instead of monopolizing each batch.
const MAX_RECONCILIATION_CHECKS = 4;
const EARLY_CLOSURE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

type CacheEnvelope = {
  allowed: boolean;
  action?: "refresh" | "fresh" | "stale" | "refreshing";
  lease_id?: unknown;
  reason?: ProviderBudgetDecision["reason"];
  retry_after?: number;
  records?: unknown;
};

/** Query-scoped shared cache. Candidate data is never included in provider queries or cache keys. */
export class HimalayasProvider implements JobProvider {
  readonly id = "himalayas" as const;
  private readonly inFlight = new Map<string, Promise<NormalizedJobRecord[]>>();
  private providerRequests = 0;
  private cacheHits = 0;
  private availabilityChecks = 0;

  constructor(private readonly fetcher: typeof fetch = fetch, private readonly apiKey?: string) {}

  diagnostics() {
    return { providerRequests: this.providerRequests, cacheHits: this.cacheHits, availabilityChecks: this.availabilityChecks };
  }

  async search(query: ProviderSearchQuery, budget: ProviderBudget): Promise<NormalizedJobRecord[]> {
    if (!isRemoteQuery(query.location)) return [];
    const key = await cacheKey(query.title, query.country ?? null);
    const inFlight = this.inFlight.get(key);
    if (inFlight) return (await inFlight).filter((record) => matchesTitle(query.title, record.title));
    const request = this.loadSnapshot(query, key, budget);
    this.inFlight.set(key, request);
    try {
      return (await request).filter((record) => matchesTitle(query.title, record.title) &&
        isEligibleSeniority(query.experienceLevel, record.seniority));
    } finally {
      if (this.inFlight.get(key) === request) this.inFlight.delete(key);
    }
  }

  private async loadSnapshot(query: ProviderSearchQuery, key: string, budget: ProviderBudget): Promise<NormalizedJobRecord[]> {
    if (!budget.claimSnapshot || !budget.completeSnapshot || !budget.releaseSnapshot) {
      throw new JobProviderError(this.id, "unavailable");
    }
    let envelope: CacheEnvelope;
    try {
      const result: unknown = await budget.claimSnapshot(this.id, key);
      if (!isRecord(result) || typeof result.allowed !== "boolean") throw new Error("Invalid cache response");
      envelope = result as CacheEnvelope;
    } catch {
      throw new JobProviderError(this.id, "unavailable");
    }
    if (!envelope.allowed) {
      const reason = isBlockReason(envelope.reason) ? envelope.reason : "unavailable";
      throw new JobProviderError(this.id, reason, finiteNonnegative(envelope.retry_after));
    }
    const cached = parseCachedRecords(envelope.records);
    if (envelope.action === "fresh" || envelope.action === "stale") {
      this.cacheHits += 1;
      return liveRecords(cached);
    }
    if (envelope.action === "refreshing") {
      if (cached.length) { this.cacheHits += 1; return liveRecords(cached); }
      throw new JobProviderError(this.id, "unavailable", 2);
    }
    if (envelope.action !== "refresh") throw new JobProviderError(this.id, "invalid_response");
    const lease = validUuid(envelope.lease_id);
    if (!lease) throw new JobProviderError(this.id, "invalid_response");

    let confirmedClosedIds: string[] = [];
    const initial = await this.reserve(budget, key, lease);
    if (!initial.allowed) {
      await this.release(budget, key, lease);
      if (cached.length) { this.cacheHits += 1; return liveRecords(cached); }
      throw new JobProviderError(this.id, initial.reason ?? "budget_exhausted", initial.retryAfterSeconds);
    }

    try {
      const response = await this.fetchSearch(query);
      if (response.status === 429) throw await this.rateLimit(response, budget);
      if (!response.ok) throw new JobProviderError(this.id, "unavailable", 0, true);
      const responseText = await response.text();
      if (new TextEncoder().encode(responseText).byteLength > MAX_RESPONSE_BYTES) {
        throw new JobProviderError(this.id, "invalid_response", 0, true);
      }
      let payload: unknown = null;
      try { payload = JSON.parse(responseText) as unknown; } catch { /* handled as invalid response below */ }
      if (!isRecord(payload) || !Array.isArray(payload.jobs) || payload.jobs.length > 100) {
        throw new JobProviderError(this.id, "invalid_response", 0, true);
      }
      const now = Date.now();
      const fresh = payload.jobs.flatMap((raw) => {
        const record = normalizeHimalayasListing(raw, query.country, new Date(now).toISOString());
        return record && !isExpired(record, now) ? [record] : [];
      });
      const freshIds = new Set(fresh.map((record) => record.providerJobId));
      const reconciled = await this.reconcileMissing(cached.filter((record) => !freshIds.has(record.providerJobId)), fresh, query.country, budget);
      confirmedClosedIds = reconciled.closedIds;
      const merged = dedupeByProviderId([...fresh, ...reconciled.records]).filter((record) => !isExpired(record, Date.now())).slice(0, MAX_JOBS);
      const committed = await budget.completeSnapshot(this.id, key, merged, lease, confirmedClosedIds);
      // The database applies shared tombstones too, covering a closure learned
      // concurrently by another title query. Return only what was committed.
      return Array.isArray(committed) ? parseCachedRecords(committed).filter((record) => !isExpired(record, Date.now())) : merged;
    } catch (error) {
      await this.release(budget, key, lease, confirmedClosedIds);
      // A 404/410 is authoritative. Never fall back to the old cached listing
      // if the database transaction that redacts it failed or lost its lease.
      if (confirmedClosedIds.length > 0) throw new JobProviderError(this.id, "unavailable");
      if (cached.length) {
        this.cacheHits += 1;
        return liveRecords(cached);
      }
      if (error instanceof JobProviderError) throw error;
      throw new JobProviderError(this.id, "unavailable", 0, true);
    }
  }

  private async fetchSearch(query: ProviderSearchQuery): Promise<Response> {
    const url = new URL(SEARCH_URL);
    url.searchParams.set("q", query.title.trim().slice(0, 100));
    url.searchParams.set("sort", "recent");
    url.searchParams.set("page", "1");
    if (query.country) url.searchParams.set("country", query.country);
    else url.searchParams.set("worldwide", "true");
    const headers = this.headers();
    this.providerRequests += 1;
    try {
      return await this.fetcher(url, { headers, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch {
      throw new JobProviderError(this.id, "unavailable", 0, true);
    }
  }

  private async reconcileMissing(
    missing: NormalizedJobRecord[], fresh: NormalizedJobRecord[], candidateCountry: string | null | undefined,
    budget: ProviderBudget,
  ): Promise<{ records: NormalizedJobRecord[]; closedIds: string[] }> {
    const now = Date.now();
    const candidates = missing.filter((record) => !isExpired(record, now))
      .sort((a, b) => availabilityTime(a.availabilityCheckedAt) - availabilityTime(b.availabilityCheckedAt) ||
        a.providerJobId.localeCompare(b.providerJobId));
    const toCheck = candidates.filter((record) => {
      const checkedAt = availabilityTime(record.availabilityCheckedAt);
      return checkedAt === Number.NEGATIVE_INFINITY || now - checkedAt >= EARLY_CLOSURE_CHECK_INTERVAL_MS;
    }).slice(0, MAX_RECONCILIATION_CHECKS);
    const checked = new Map<string, "open" | "closed" | "unknown">();
    const closedIds: string[] = [];
    for (const record of toCheck) {
      let decision: ProviderBudgetDecision;
      try { decision = await budget.reserve(this.id); } catch { decision = { allowed: false }; }
      if (!decision.allowed) {
        if (decision.reason === "rate_limited" || decision.reason === "budget_exhausted") break;
        continue;
      }
      const status = await this.checkAvailability(record, budget);
      checked.set(record.providerJobId, status);
      if (status === "closed") closedIds.push(record.providerJobId);
    }
    const out: NormalizedJobRecord[] = [];
    for (const record of candidates) {
      if (fresh.some((item) => item.providerJobId === record.providerJobId)) continue;
      const status = checked.get(record.providerJobId);
      if (status === "closed") continue;
      if (status === "open" || status === "unknown") {
        // Unknown after a real request is still an attempt and advances the
        // fairness cursor. Budget-denied rows never enter `checked`.
        out.push({ ...record, ...(status === "open" ? {
          geographicEligibilityStatus: assessCountryEligibility(record.locationRestrictions, candidateCountry),
        } : {}), ...(checked.has(record.providerJobId) ? { availabilityCheckedAt: new Date(now).toISOString() } : {}) });
      } else out.push(record);
    }
    return { records: out, closedIds };
  }

  private async checkAvailability(record: NormalizedJobRecord, budget: ProviderBudget): Promise<"open" | "closed" | "unknown"> {
    const endpoint = availabilityEndpoint(record.originalUrl);
    if (!endpoint) return "unknown";
    this.providerRequests += 1;
    this.availabilityChecks += 1;
    let response: Response;
    try {
      response = await this.fetcher(endpoint, { headers: this.headers(), redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch { return "unknown"; }
    if (response.status === 404 || response.status === 410) return "closed";
    if (response.status === 429) {
      const delay = retryAfterSeconds(response.headers.get("Retry-After"));
      try { await budget.cooldown(this.id, delay); } catch { /* The atomic budget remains the fallback. */ }
      return "unknown";
    }
    return response.ok ? "open" : "unknown";
  }

  private async reserve(budget: ProviderBudget, key: string, leaseId: string) {
    try { return await budget.reserve(this.id); }
    catch {
      await this.release(budget, key, leaseId);
      throw new JobProviderError(this.id, "unavailable");
    }
  }

  private async rateLimit(response: Response, budget: ProviderBudget): Promise<JobProviderError> {
    const delay = retryAfterSeconds(response.headers.get("Retry-After"));
    try { await budget.cooldown(this.id, delay); } catch { /* provider-level reservation still bounds requests */ }
    return new JobProviderError(this.id, "rate_limited", delay, true);
  }

  private async release(budget: ProviderBudget, key: string, leaseId: string, closedIds: string[] = []) {
    try { await budget.releaseSnapshot?.(this.id, key, leaseId, closedIds); } catch { /* The lease expires automatically. */ }
  }

  private headers(): HeadersInit {
    return { accept: "application/json", ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) };
  }
}

export function normalizeHimalayasListing(value: unknown, candidateCountry?: string | null, checkedAt?: string): NormalizedJobRecord | null {
  if (!isRecord(value)) return null;
  const id = bounded(value.guid, 200);
  const listingUrl = safeListingUrl(id);
  const applicationUrl = safeProviderApplicationUrl(value.applicationLink);
  const title = htmlToPlainText(bounded(value.title, 300));
  const company = htmlToPlainText(bounded(value.companyName, 300));
  const rawHtml = typeof value.description === "string" ? value.description : "";
  const description = htmlToPlainText(rawHtml.slice(0, MAX_HTML_LENGTH));
  const expiry = epochDate(value.expiryDate);
  if (!id || !listingUrl || !applicationUrl || !title || !company || !description.trim() || !expiry) return null;
  const published = epochDate(value.pubDate);
  const truncated = rawHtml.length > MAX_HTML_LENGTH || description.length > MAX_DESCRIPTION_LENGTH;
  const restrictions = Array.isArray(value.locationRestrictions)
    ? value.locationRestrictions.filter((item): item is string => typeof item === "string")
      .map((item) => item.trim().slice(0, 100)).filter(Boolean).slice(0, 100)
    : null;
  const geographicEligibilityStatus = assessCountryEligibility(restrictions, candidateCountry);
  if (geographicEligibilityStatus === "ineligible") return null;
  const seniority = Array.isArray(value.seniority) ? value.seniority.filter((item): item is string => typeof item === "string").slice(0, 10).join(", ") : null;
  const categories = stringList(value.categories, 12, 100);
  return {
    provider: "himalayas", providerJobId: id, sourceAttribution: "Himalayas",
    title, company, location: remoteLocation(restrictions), locationAreas: restrictions ?? [],
    description: description.slice(0, MAX_DESCRIPTION_LENGTH), descriptionCompleteness: truncated ? "excerpt" : "full",
    descriptionTruncated: truncated, originalUrl: listingUrl, applicationUrl,
    publishedAt: published, expiresAt: expiry,
    salaryMin: numeric(value.minSalary), salaryMax: numeric(value.maxSalary),
    salaryCurrency: stringField(value.currency, 3) || null,
    salaryPeriod: validSalaryPeriod(value.salaryPeriod),
    category: categories.join(", ") || null, workplace: "remote", seniority,
    employmentType: stringField(value.employmentType, 100) || null,
    geographicEligibility: restrictions?.length ? restrictions.join(", ") : restrictions ? "Worldwide" : null,
    locationRestrictions: restrictions ?? undefined,
    geographicEligibilityStatus,
    availabilityCheckedAt: checkedAt ?? null,
  };
}

function remoteLocation(restrictions: string[] | null): string {
  if (restrictions === null) return "Remote · geographic eligibility unconfirmed";
  return restrictions.length ? `Remote · restricted to ${restrictions.join(", ")}` : "Remote · worldwide eligibility";
}

function availabilityEndpoint(listingUrl: string | null): URL | null {
  if (!listingUrl) return null;
  try {
    const url = new URL(listingUrl);
    const match = url.pathname.match(/^\/companies\/([a-z0-9-]+)\/jobs\/([a-z0-9-]+)\/?$/i);
    return match ? new URL(`/jobs/api/companies/${encodeURIComponent(match[1]!)}/jobs/${encodeURIComponent(match[2]!)}`, API_ORIGIN) : null;
  } catch { return null; }
}

function safeListingUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "himalayas.app" && !url.username && !url.password &&
      /^\/companies\/[a-z0-9-]+\/jobs\/[a-z0-9-]+\/?$/i.test(url.pathname) ? url.toString() : null;
  } catch { return null; }
}

function safeProviderApplicationUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2_000 || value !== value.trim() ||
    [...value].some((character) => character.charCodeAt(0) < 32)) return null;
  try {
    const url = new URL(value);
    // Himalayas documents applicationLink as the destination to use; employers
    // may host that destination on their own ATS. Preserve it exactly after
    // requiring an HTTPS URL without embedded credentials.
    return url.protocol === "https:" && !url.username && !url.password ? value : null;
  } catch { return null; }
}

async function cacheKey(title: string, country: string | null): Promise<string> {
  const input = JSON.stringify({ provider: "himalayas", title: title.trim().toLowerCase(), country: country?.toUpperCase() ?? null, sort: "recent", page: 1, schema: 1 });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseCachedRecords(value: unknown): NormalizedJobRecord[] {
  if (!Array.isArray(value) || value.length > MAX_JOBS) return [];
  return value.filter((item): item is NormalizedJobRecord => isRecord(item) && item.provider === "himalayas" &&
    typeof item.providerJobId === "string" && typeof item.title === "string" && typeof item.company === "string" &&
    typeof item.description === "string" && item.description.length <= MAX_DESCRIPTION_LENGTH &&
    typeof item.originalUrl === "string" && safeListingUrl(item.originalUrl) !== null &&
    typeof item.applicationUrl === "string" && safeProviderApplicationUrl(item.applicationUrl) !== null &&
    typeof item.expiresAt === "string" && Number.isFinite(Date.parse(item.expiresAt)) &&
    item.sourceAttribution === "Himalayas" && item.workplace === "remote" &&
    (item.descriptionCompleteness === "full" || item.descriptionCompleteness === "excerpt"));
}

function liveRecords(records: NormalizedJobRecord[]): NormalizedJobRecord[] {
  return records.filter((record) => !isExpired(record, Date.now()));
}
function isExpired(record: NormalizedJobRecord, now: number): boolean {
  return Boolean(record.expiresAt && Date.parse(record.expiresAt) <= now);
}
function availabilityTime(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp <= Date.now() + 60_000 ? timestamp : Number.NEGATIVE_INFINITY;
}
function dedupeByProviderId(records: NormalizedJobRecord[]): NormalizedJobRecord[] {
  return [...new Map(records.map((record) => [record.providerJobId, record])).values()];
}
function matchesTitle(query: string, title: string): boolean {
  const words = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const queryWords = words(query);
  const titleWords = words(title);
  return queryWords.length > 0 && (queryWords.every((word) => titleWords.includes(word)) ||
    (query.toLowerCase().includes("machine learning") && /\b(ai|ml)\b/i.test(title)) ||
    (query.toLowerCase().includes("software engineer") && /software developer|application developer/i.test(title)) ||
    (query.toLowerCase().includes("python developer") && /python engineer|python software/i.test(title)));
}
function isEligibleSeniority(level: ProviderSearchQuery["experienceLevel"], seniority: string | null | undefined): boolean {
  return level !== "entry" || !seniority || !/\b(senior|staff|principal|lead|director|executive)\b/i.test(seniority);
}
function isRemoteQuery(value: string): boolean { return /^(remote|both)$/i.test(value.trim()); }
function validUuid(value: unknown): string | null { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : null; }
function isBlockReason(value: unknown): value is NonNullable<ProviderBudgetDecision["reason"]> { return value === "disabled" || value === "permission_required" || value === "rate_limited" || value === "budget_exhausted"; }
function finiteNonnegative(value: unknown): number { return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0; }
function retryAfterSeconds(value: string | null): number { const seconds = Number(value); return value && Number.isFinite(seconds) && seconds >= 0 ? Math.min(3600, Math.max(1, Math.ceil(seconds))) : 60; }
function epochDate(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
function validSalaryPeriod(value: unknown): string | null {
  return value === "hourly" || value === "weekly" || value === "fortnightly" || value === "monthly" || value === "annual" ? value : null;
}
function numeric(value: unknown): number | null { return typeof value === "number" && Number.isFinite(value) ? value : null; }
function stringField(value: unknown, max: number): string { return typeof value === "string" ? value.trim().slice(0, max) : ""; }
function bounded(value: unknown, max: number): string { return typeof value === "string" ? value.trim().slice(0, max) : ""; }
function stringList(value: unknown, count: number, length: number): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").map((item) => item.trim().slice(0, length)).filter(Boolean).slice(0, count) : [];
}
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
