import { senioritySearchKeywords, workplaceFor } from "../fit.ts";
import {
  JobProviderError,
  type JobProvider,
  type NormalizedJobRecord,
  type ProviderBudget,
  type ProviderSearchQuery,
} from "./types.ts";

const DESCRIPTION_LIMIT = 12_000;
const MIN_REQUEST_INTERVAL_MS = 180;
const MAX_QUEUED_REQUESTS = 12;
let requestQueue: Promise<void> = Promise.resolve();
let requestQueueSize = 0;
let nextRequestStart = 0;

export class AdzunaProvider implements JobProvider {
  readonly id = "adzuna" as const;
  private providerRequests = 0;
  private rateLimitedQueries = 0;

  constructor(
    private readonly appId: string,
    private readonly appKey: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  diagnostics() {
    return { providerRequests: this.providerRequests, rateLimitedQueries: this.rateLimitedQueries, rateLimitRetries: 0 };
  }

  async search(query: ProviderSearchQuery, budget: ProviderBudget): Promise<NormalizedJobRecord[]> {
    const decision = await budget.reserve(this.id);
    if (!decision.allowed) {
      throw new JobProviderError(this.id, decision.reason ?? "budget_exhausted", decision.retryAfterSeconds);
    }
    this.providerRequests += 1;
    let response: Response;
    try {
      response = await throttledFetch(this.buildUrl(query), this.fetcher);
    } catch {
      throw new JobProviderError(this.id, "unavailable", 0, true);
    }
    if (response.status === 429) {
      this.rateLimitedQueries += 1;
      const delay = retryAfterMilliseconds(response.headers.get("Retry-After"));
      const cooldownSeconds = Math.max(60, Math.ceil((delay ?? 0) / 1000));
      await budget.cooldown(this.id, cooldownSeconds);
      throw new JobProviderError(this.id, "rate_limited", cooldownSeconds, true);
    }
    if (!response.ok) {
      throw new JobProviderError(this.id, "unavailable", 0, true);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new JobProviderError(this.id, "invalid_response", 0, true);
    }
    if (!isRecord(payload) || !Array.isArray(payload.results)) throw new JobProviderError(this.id, "invalid_response", 0, true);
    return payload.results.flatMap((row: unknown) => {
      const job = normalizeAdzunaListing(row);
      return job ? [job] : [];
    });
  }

  private buildUrl(query: ProviderSearchQuery): URL {
    const url = new URL("https://api.adzuna.com/v1/api/jobs/us/search/1");
    const levelKeywords = senioritySearchKeywords(query.experienceLevel ?? null, query.title);
    url.search = new URLSearchParams({
      app_id: this.appId,
      app_key: this.appKey,
      what: query.title,
      title_only: query.title,
      where: query.location,
      results_per_page: "20",
      sort_by: "relevance",
      "content-type": "application/json",
      ...(query.radiusKm ? { distance: String(query.radiusKm) } : {}),
      ...(levelKeywords ? { what_or: levelKeywords } : {}),
    }).toString();
    return url;
  }
}

export function normalizeAdzunaListing(value: unknown): NormalizedJobRecord | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "number" && Number.isSafeInteger(value.id) ? String(value.id) : value.id;
  if (typeof id !== "string" || !id.trim() || id.length > 200) return null;

  const title = stringField(value.title, 300) || "Untitled Role";
  const company = isRecord(value.company) ? stringField(value.company.display_name, 300) : "";
  const location = isRecord(value.location) ? stringField(value.location.display_name, 300) : "";
  const locationAreas = isRecord(value.location) && Array.isArray(value.location.area)
    ? value.location.area.filter((item): item is string => typeof item === "string").slice(0, 10) : [];
  const rawDescription = typeof value.description === "string" ? decodeDescription(value.description.trim()) : "";
  const latitude = numeric(value.latitude);
  const longitude = numeric(value.longitude);
  const created = typeof value.created === "string" ? Date.parse(value.created) : NaN;
  return {
    provider: "adzuna",
    providerJobId: id,
    sourceAttribution: "Adzuna",
    title,
    company: company || "Unknown Company",
    location: location || "Unknown Location",
    locationAreas,
    ...(latitude !== null && longitude !== null && latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180
      ? { coordinates: { latitude, longitude } } : {}),
    description: rawDescription.slice(0, DESCRIPTION_LIMIT),
    descriptionTruncated: rawDescription.length > DESCRIPTION_LIMIT,
    // Adzuna documents its Search API description as a snippet.
    descriptionCompleteness: "excerpt",
    originalUrl: safeHttpUrl(value.redirect_url),
    applicationUrl: safeHttpUrl(value.redirect_url),
    publishedAt: Number.isFinite(created) ? new Date(created).toISOString() : null,
    salaryMin: numeric(value.salary_min),
    salaryMax: numeric(value.salary_max),
    salaryCurrency: validCurrency(value.salary_currency_code),
    salaryPeriod: validPeriod(value.salary_period ?? value.salary_frequency),
    providerMetadata: typeof value.salary_is_predicted === "boolean" ? { salaryIsPredicted: value.salary_is_predicted } : undefined,
    category: isRecord(value.category) ? stringField(value.category.label, 200) || null : null,
    workplace: workplaceFor(title, location, rawDescription),
  };
}

function validCurrency(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z]{3}$/.test(value.trim()) ? value.trim().toUpperCase() : null;
}

function validPeriod(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (/^(?:year|yearly|annual|annually|pa)$/.test(normalized)) return "annual";
  if (/^(?:month|monthly)$/.test(normalized)) return "monthly";
  if (/^(?:week|weekly)$/.test(normalized)) return "weekly";
  if (/^(?:day|daily)$/.test(normalized)) return "daily";
  if (/^(?:hour|hourly)$/.test(normalized)) return "hourly";
  return null;
}

function decodeDescription(value: string): string {
  if (!/%[0-9a-f]{2}/i.test(value)) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value.replace(/%2b/gi, "+").replace(/%2f/gi, "/");
  }
}

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2_000) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function retryAfterMilliseconds(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1_000);
  const timestamp = Date.parse(header);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : null;
}

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringField(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function throttledFetch(url: URL, fetcher: typeof fetch): Promise<Response> {
  if (requestQueueSize >= MAX_QUEUED_REQUESTS) throw new JobProviderError("adzuna", "budget_exhausted", 1);
  requestQueueSize += 1;
  const predecessor = requestQueue;
  let release!: () => void;
  requestQueue = new Promise<void>((resolve) => { release = resolve; });
  await predecessor;
  try {
    const waitMs = Math.max(0, nextRequestStart - Date.now());
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    nextRequestStart = Date.now() + MIN_REQUEST_INTERVAL_MS;
    return await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(8_000) });
  } finally {
    requestQueueSize -= 1;
    release();
  }
}
