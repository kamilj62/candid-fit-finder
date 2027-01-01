export type JobProviderId = "adzuna" | "jobicy" | "himalayas" | "greenhouse" | "lever" | "ashby" | "usajobs" | "jsearch";
export type DescriptionCompleteness = "full" | "excerpt" | "unknown";

export interface NormalizedJobRecord {
  provider: JobProviderId | "manual";
  providerJobId: string;
  sourceAttribution: string;
  title: string;
  company: string;
  location: string;
  locationAreas?: string[];
  coordinates?: { latitude: number; longitude: number };
  /** Provider-reported physical duty stations. Coordinates are kept per station. */
  dutyStations?: Array<{ name: string; coordinates?: { latitude: number; longitude: number } }>;
  description: string;
  descriptionCompleteness: DescriptionCompleteness;
  descriptionTruncated?: boolean;
  originalUrl: string | null;
  applicationUrl: string | null;
  publishedAt: string | null;
  /** Provider-declared expiry; never inferred from publication/update time. */
  expiresAt?: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency?: string | null;
  salaryPeriod?: string | null;
  /** Each provider remuneration entry keeps its own currency and period. */
  salaryRanges?: Array<{ minimum: number | null; maximum: number | null; currency: string | null; period: string | null }>;
  category: string | null;
  workplace: "remote" | "hybrid" | "onsite" | "unknown";
  /** Provider supplied seniority label; intentionally retained as raw text. */
  seniority?: string | null;
  /** Provider supplied employment type label(s). */
  employmentType?: string | null;
  /** Provider supplied remote eligibility region, not a physical worksite. */
  geographicEligibility?: string | null;
  /** Source listing URL and the provider-supplied application destination. */
  locationRestrictions?: string[];
  geographicEligibilityStatus?: "eligible" | "ineligible" | "unknown";
  availabilityCheckedAt?: string | null;
  /** Bounded, provider-owned structured fields needed after a job is saved. */
  providerMetadata?: Record<string, unknown>;
}

export interface ProviderSearchQuery {
  title: string;
  location: string;
  /** Provider-neutral maximum search radius in kilometers, when supported. */
  radiusKm?: number;
  /** Existing user-selected radius in miles for providers whose API uses miles. */
  radiusMiles?: number;
  experienceLevel?: "entry" | "mid" | "senior" | null;
  /** Country inferred from the user's saved/search location, not their résumé. */
  country?: string | null;
  /** User-location state/region, for explicit remote restrictions only. */
  region?: string | null;
  /** USAJOBS scopes are explicit; nearby searches use LocationName/Radius. */
  workplaceScope?: "remote" | "nearby";
}

export interface ProviderBudgetDecision {
  allowed: boolean;
  reason?: "disabled" | "permission_required" | "rate_limited" | "budget_exhausted";
  retryAfterSeconds?: number;
  requestBeforeMs?: number;
}

export interface ProviderBudget {
  reserve(provider: JobProviderId): Promise<ProviderBudgetDecision>;
  cooldown(provider: JobProviderId, seconds: number): Promise<void>;
  /** Shared service-only provider/query snapshot lease and cache operations. */
  claimSnapshot?(provider: JobProviderId, cacheKey: string): Promise<unknown>;
  completeSnapshot?(provider: JobProviderId, cacheKey: string, records: NormalizedJobRecord[], leaseId: string, closedProviderJobIds?: string[]): Promise<NormalizedJobRecord[] | void>;
  releaseSnapshot?(provider: JobProviderId, cacheKey: string, leaseId: string, closedProviderJobIds?: string[]): Promise<void>;
  /** Returns only publisher keys with a current, explicit database authorization. */
  authorizePublishers?(provider: JobProviderId, publisherKeys: string[]): Promise<Array<{ key: string; cacheTtlSeconds: number; displayName?: string }>>;
}

export interface JobProvider {
  readonly id: JobProviderId;
  search(query: ProviderSearchQuery, budget: ProviderBudget): Promise<NormalizedJobRecord[]>;
}

export class JobProviderError extends Error {
  constructor(
    readonly provider: JobProviderId,
    readonly reason: "disabled" | "permission_required" | "rate_limited" | "budget_exhausted" | "unavailable" | "invalid_response",
    readonly retryAfterSeconds = 0,
    readonly requestAttempted = false,
  ) {
    super(`Job provider ${reason}`);
    this.name = "JobProviderError";
  }
}
