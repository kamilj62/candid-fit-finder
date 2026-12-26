export type JobProviderId = "adzuna" | "greenhouse" | "lever" | "ashby";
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
  description: string;
  descriptionCompleteness: DescriptionCompleteness;
  descriptionTruncated?: boolean;
  originalUrl: string | null;
  applicationUrl: string | null;
  publishedAt: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  category: string | null;
  workplace: "remote" | "hybrid" | "onsite" | "unknown";
}

export interface ProviderSearchQuery {
  title: string;
  location: string;
  /** Provider-neutral maximum search radius in kilometers, when supported. */
  radiusKm?: number;
  experienceLevel?: "entry" | "mid" | "senior" | null;
}

export interface ProviderBudgetDecision {
  allowed: boolean;
  reason?: "disabled" | "permission_required" | "rate_limited" | "budget_exhausted";
  retryAfterSeconds?: number;
}

export interface ProviderBudget {
  reserve(provider: JobProviderId): Promise<ProviderBudgetDecision>;
  cooldown(provider: JobProviderId, seconds: number): Promise<void>;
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
