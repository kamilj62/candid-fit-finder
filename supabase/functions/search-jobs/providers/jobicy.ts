import {
  JobProviderError,
  type JobProvider,
  type NormalizedJobRecord,
  type ProviderBudget,
  type ProviderBudgetDecision,
  type ProviderSearchQuery,
} from "./types.ts";
import { assessCountryEligibility } from "./geography.ts";

const API_URL = "https://jobicy.com/api/jobs";
const JOBICY_CACHE_KEY = "0".repeat(64);
const SNAPSHOT_LIMIT = 100;
const MAX_HTML_LENGTH = 120_000;
const MAX_DESCRIPTION_LENGTH = 30_000;
const REQUEST_TIMEOUT_MS = 8_000;

type SnapshotEnvelope = {
  allowed: boolean;
  action?: "refresh" | "fresh" | "stale" | "refreshing";
  lease_id?: unknown;
  reason?: ProviderBudgetDecision["reason"];
  retry_after?: number;
  records?: unknown;
};

/**
 * Jobicy's free public feed is remote-only. A shared, hourly database snapshot
 * keeps this adapter within the provider's documented synchronization cadence
 * even when many users search at once.
 */
export class JobicyProvider implements JobProvider {
  readonly id = "jobicy" as const;
  private snapshotPromise: Promise<NormalizedJobRecord[]> | null = null;
  private providerRequests = 0;
  private cacheHits = 0;

  constructor(private readonly fetcher: typeof fetch = fetch) {}

  diagnostics() {
    return { providerRequests: this.providerRequests, cacheHits: this.cacheHits };
  }

  async search(query: ProviderSearchQuery, budget: ProviderBudget): Promise<NormalizedJobRecord[]> {
    // Jobicy reports remote eligibility regions, not local offices. It must not
    // satisfy the application's nearby/on-site query scope.
    if (!isRemoteQuery(query.location)) return [];

    if (!this.snapshotPromise) {
      this.snapshotPromise = this.loadSnapshot(budget);
    }
    const records = await this.snapshotPromise;
    return records.flatMap((record) => {
      if (!matchesTitle(query.title, record.title) || !isEligibleSeniority(query.experienceLevel, record.seniority)) return [];
      const status = assessCountryEligibility(record.locationRestrictions ?? splitGeography(record.geographicEligibility ?? ""), query.country);
      return status === "ineligible" ? [] : [{ ...record, geographicEligibilityStatus: status }];
    });
  }

  private async loadSnapshot(budget: ProviderBudget): Promise<NormalizedJobRecord[]> {
    if (!budget.claimSnapshot || !budget.completeSnapshot || !budget.releaseSnapshot) {
      throw new JobProviderError(this.id, "unavailable");
    }

    let envelope: SnapshotEnvelope;
    try {
      const result: unknown = await budget.claimSnapshot(this.id, JOBICY_CACHE_KEY);
      if (!isRecord(result) || typeof result.allowed !== "boolean") throw new Error("Invalid snapshot control response");
      envelope = result as SnapshotEnvelope;
    } catch {
      throw new JobProviderError(this.id, "unavailable");
    }

    if (!envelope.allowed) {
      const reason = envelope.reason === "disabled" || envelope.reason === "permission_required" ||
          envelope.reason === "rate_limited" || envelope.reason === "budget_exhausted"
        ? envelope.reason : "unavailable";
      throw new JobProviderError(this.id, reason, finiteNonnegative(envelope.retry_after));
    }

    const cached = parseCachedRecords(envelope.records);
    if (envelope.action === "fresh" || envelope.action === "stale") {
      this.cacheHits += 1;
      return cached;
    }
    if (envelope.action === "refreshing") {
      if (cached.length) {
        this.cacheHits += 1;
        return cached;
      }
      throw new JobProviderError(this.id, "unavailable", 2);
    }
    if (envelope.action !== "refresh") throw new JobProviderError(this.id, "invalid_response");
    const leaseId = typeof envelope.lease_id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(envelope.lease_id)
      ? envelope.lease_id : null;
    if (!leaseId) throw new JobProviderError(this.id, "invalid_response");

    let decision: ProviderBudgetDecision;
    try {
      decision = await budget.reserve(this.id);
    } catch {
      await this.releaseQuietly(budget, leaseId);
      throw new JobProviderError(this.id, "unavailable");
    }
    if (!decision.allowed) {
      await this.releaseQuietly(budget, leaseId);
      if (cached.length) {
        this.cacheHits += 1;
        return cached;
      }
      throw new JobProviderError(this.id, decision.reason ?? "budget_exhausted", decision.retryAfterSeconds);
    }

    try {
      const url = new URL(API_URL);
      url.search = new URLSearchParams({
        count: String(SNAPSHOT_LIMIT),
        geo: "usa",
        industry: "engineering,data-science",
        order: "newest",
      }).toString();
      this.providerRequests += 1;
      const response = await this.fetcher(url, {
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status === 429) {
        const retryAfter = retryAfterSeconds(response.headers.get("Retry-After"));
        await budget.cooldown(this.id, retryAfter);
        throw new JobProviderError(this.id, "rate_limited", retryAfter, true);
      }
      if (!response.ok) throw new JobProviderError(this.id, "unavailable", 0, true);

      let payload: unknown;
      try { payload = await response.json(); } catch { throw new JobProviderError(this.id, "invalid_response", 0, true); }
      if (!isRecord(payload) || payload.success === false || !Array.isArray(payload.jobs)) {
        throw new JobProviderError(this.id, "invalid_response", 0, true);
      }
      const records = payload.jobs.flatMap((raw: unknown) => {
        const record = normalizeJobicyListing(raw);
        return record ? [record] : [];
      });
      await budget.completeSnapshot(this.id, JOBICY_CACHE_KEY, records, leaseId);
      return records;
    } catch (error) {
      await this.releaseQuietly(budget, leaseId);
      if (error instanceof JobProviderError) throw error;
      throw new JobProviderError(this.id, "unavailable", 0, true);
    }
  }

  private async releaseQuietly(budget: ProviderBudget, leaseId: string) {
    try { await budget.releaseSnapshot?.(this.id, JOBICY_CACHE_KEY, leaseId); } catch { /* The lease expires automatically. */ }
  }
}

export function normalizeJobicyListing(value: unknown): NormalizedJobRecord | null {
  if (!isRecord(value)) return null;
  const rawId = value.id;
  const id = typeof rawId === "number" && Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId)
    : typeof rawId === "string" && /^[1-9]\d{0,19}$/.test(rawId) ? rawId : null;
  if (!id) return null;

  const originalUrl = safeJobicyUrl(value.url);
  if (!originalUrl) return null;
  const title = htmlToPlainText(stringField(value.jobTitle, 300));
  const company = htmlToPlainText(stringField(value.companyName, 300));
  const rawEligibility = htmlToPlainText(stringField(value.jobGeo, 200));
  // The free feed is remote-only, but unknown/ambiguous regions are not treated
  // as US eligible. Worldwide and North American labels explicitly include US.

  const rawDescription = typeof value.jobDescription === "string" ? value.jobDescription : "";
  const descriptionSource = rawDescription.slice(0, MAX_HTML_LENGTH);
  const description = htmlToPlainText(descriptionSource);
  if (!title || !company || !description.trim()) return null;
  const truncated = rawDescription.length > MAX_HTML_LENGTH || description.length > MAX_DESCRIPTION_LENGTH;
  const pubDate = typeof value.pubDate === "string" ? Date.parse(value.pubDate) : NaN;
  const categories = stringList(value.jobIndustry, 12, 120);
  const employmentType = stringList(value.jobType, 8, 100).join(", ") || stringList(value.jobTypeSlugs, 8, 100).join(", ") || null;
  const seniority = stringField(value.jobLevel, 100) || stringList(value.jobLevelSlugs, 5, 80).join(", ") || null;

  return {
    provider: "jobicy",
    providerJobId: id,
    sourceAttribution: "Jobicy",
    title,
    company,
    location: `Remote · ${rawEligibility}`,
    locationAreas: [rawEligibility],
    description: description.slice(0, MAX_DESCRIPTION_LENGTH),
    descriptionCompleteness: truncated ? "excerpt" : "full",
    descriptionTruncated: truncated,
    originalUrl,
    // Public API links point to the Jobicy listing. Do not substitute a direct
    // ATS URL or call the paid Commercial API.
    applicationUrl: originalUrl,
    publishedAt: Number.isFinite(pubDate) ? new Date(pubDate).toISOString() : null,
    salaryMin: numeric(value.salaryMin),
    salaryMax: numeric(value.salaryMax),
    salaryCurrency: validCurrency(value.salaryCurrency),
    salaryPeriod: validSalaryPeriod(value.salaryPeriod),
    category: categories.join(", ") || null,
    workplace: "remote",
    seniority,
    employmentType,
    geographicEligibility: rawEligibility,
    locationRestrictions: splitGeography(rawEligibility),
    geographicEligibilityStatus: "unknown",
  };
}

function validCurrency(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z]{3}$/.test(value.trim()) ? value.trim().toUpperCase() : null;
}

function validSalaryPeriod(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (/^(?:year|yearly|annual|annually|pa)$/.test(normalized)) return "annual";
  if (/^(?:month|monthly)$/.test(normalized)) return "monthly";
  if (/^(?:week|weekly)$/.test(normalized)) return "weekly";
  if (/^(?:day|daily)$/.test(normalized)) return "daily";
  if (/^(?:hour|hourly)$/.test(normalized)) return "hourly";
  return null;
}

/** Converts untrusted provider HTML to plain text; no markup is returned. */
export function htmlToPlainText(html: string): string {
  const withoutActiveContent = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|iframe|object|embed|svg|math|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<(script|style|iframe|object|embed|svg|math|template|noscript)\b[^>]*\/?>/gi, " ");
  const withBreaks = withoutActiveContent
    .replace(/<\s*br\b[^>]*\/?\s*>/gi, "\n")
    // Preserve both sides of block boundaries. Closing-only breaks merge a
    // heading with the first paragraph/list item in flattened provider HTML.
    .replace(/<\s*li\b[^>]*>/gi, "\n• ")
    .replace(/<\s*(p|div|ul|ol|h[1-6]|section|article|table|tr|blockquote)\b[^>]*>/gi, "\n")
    .replace(/<\s*\/(p|div|ul|ol|li|h[1-6]|section|article|table|tr|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, " ");
  return decodeEntities(withBreaks)
    .replace(/[\t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—",
  };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === "#") {
      const hex = code[1]?.toLowerCase() === "x";
      const number = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(number) && number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : " ";
    }
    return named[code.toLowerCase()] ?? entity;
  });
}

function matchesTitle(queryTitle: string, listingTitle: string): boolean {
  const query = normalizedWords(queryTitle);
  const listing = normalizedWords(listingTitle);
  if (!query.length || !listing.length) return false;
  if (query.every((word) => listing.includes(word))) return true;
  const queryText = query.join(" ");
  const listingText = listing.join(" ");
  if ((queryText.includes("ai") || queryText.includes("machine learning")) && (listingText.includes("ai") || listingText.includes("machine learning") || listingText.includes("ml engineer"))) return true;
  if (queryText.includes("software engineer") && (listingText.includes("software developer") || listingText.includes("application developer"))) return true;
  if (queryText.includes("python developer") && (listingText.includes("python engineer") || listingText.includes("python software"))) return true;
  return false;
}

function normalizedWords(value: string): string[] {
  return htmlToPlainText(value).toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
}

function isEligibleSeniority(level: "entry" | "mid" | "senior" | null | undefined, value: string | null | undefined): boolean {
  if (level !== "entry" || !value) return true;
  const normalized = value.toLowerCase();
  return !/\b(midweight|senior|sr\.?|staff|principal|lead|director|executive)\b/.test(normalized);
}

function isRemoteQuery(location: string): boolean {
  return /^(remote|united states|usa|us)$/i.test(location.trim());
}

function splitGeography(value: string): string[] {
  if (/\b(worldwide|anywhere|global)\b/i.test(value)) return [];
  return value.split(/[,;|/]|\s+and\s+/i).map((item) => item.trim()).filter(Boolean).slice(0, 20);
}

function safeJobicyUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2_000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || (url.hostname !== "jobicy.com" && !url.hostname.endsWith(".jobicy.com"))) return null;
    return url.toString();
  } catch { return null; }
}

function stringField(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function stringList(value: unknown, maxCount: number, maxLength: number): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().slice(0, maxLength)).filter(Boolean).slice(0, maxCount) : [];
}

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function finiteNonnegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function retryAfterSeconds(value: string | null): number {
  if (!value) return 300;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(3600, Math.max(60, Math.ceil(seconds)));
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.min(3600, Math.max(60, Math.ceil((date - Date.now()) / 1000))) : 300;
}

function parseCachedRecords(value: unknown): NormalizedJobRecord[] {
  if (!Array.isArray(value) || value.length > SNAPSHOT_LIMIT) return [];
  return value.filter((item): item is NormalizedJobRecord => isRecord(item) && item.provider === "jobicy" &&
    typeof item.providerJobId === "string" && typeof item.title === "string" && item.title.length > 0 &&
    typeof item.company === "string" && item.company.length > 0 && typeof item.location === "string" &&
    typeof item.description === "string" && item.description.length <= MAX_DESCRIPTION_LENGTH &&
    item.workplace === "remote" && item.sourceAttribution === "Jobicy" &&
    typeof item.originalUrl === "string" && safeJobicyUrl(item.originalUrl) !== null &&
    item.applicationUrl === item.originalUrl && typeof item.geographicEligibility === "string" &&
    (item.seniority == null || typeof item.seniority === "string") &&
    (item.employmentType == null || typeof item.employmentType === "string") &&
    (item.descriptionCompleteness === "full" || item.descriptionCompleteness === "excerpt" || item.descriptionCompleteness === "unknown"));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
