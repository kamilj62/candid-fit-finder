import { isRecord, isStringArray, isUuid, jsonResponse } from "../_shared/http.ts";
import { protectedEndpoint, type ProviderBudgetContext } from "../_shared/protected-endpoint.ts";
import {
  extractSkills, inferSeniority, inferTitles, isSeniorityIncompatible, matchesSearchMode, scoreFit,
} from "./fit.ts";
import { createGeographicPlan, distanceFromOriginMiles, requiresLocationRegion, SEARCH_RADIUS_MILES, type SearchRadiusMiles } from "./locations.ts";
import { AdzunaProvider } from "./providers/adzuna.ts";
import { JobProviderError, type NormalizedJobRecord } from "./providers/types.ts";

const recommendationOrder = { apply: 0, maybe: 1, skip: 2 };
type TitleSearchStatus = "succeeded" | "no_results" | "failed" | "not_searched";

Deno.serve(protectedEndpoint("search-jobs", async (body, context) => {
  if (!isRecord(body)) return jsonResponse({ error: "Expected a JSON object" }, 400);
  const { resumeId } = body;
  if (resumeId != null && !isUuid(resumeId)) return jsonResponse({ error: "Invalid résumé version" }, 400);
  const suppliedResume = typeof body.resumeText === "string" ? body.resumeText : typeof body.resume === "string" ? body.resume : "";
  const original = isUuid(resumeId) ? await context.readResume(resumeId) : suppliedResume;
  if (original === null) return jsonResponse({ error: "Résumé version is unavailable" }, 404);
  const resume = original.trim();
  if (!resume || resume.length > 20_000) return jsonResponse({ error: "Provide résumé text between 1 and 20,000 characters" }, 400);

  if (body.assessmentMode === "manual") return assessPastedJob(body, context, resume, resumeId ?? null);

  if (body.seniority != null && body.seniority !== "" && !isSeniority(body.seniority)) {
    return jsonResponse({ error: "Choose a supported experience level" }, 400);
  }

  const mode = body.searchMode ?? (body.remoteOnly === true ? "remote" : "both");
  if (mode !== "remote" && mode !== "nearby" && mode !== "both") {
    return jsonResponse({ error: "Choose remote, nearby, or combined search" }, 400);
  }
  const preferredLocation = typeof body.location === "string" ? body.location.trim().slice(0, 160) : "";
  if (!preferredLocation && mode === "nearby") return jsonResponse({ error: "Enter a city or region for nearby search" }, 400);
  const location = preferredLocation || "United States";
  if (mode !== "remote" && preferredLocation && requiresLocationRegion(preferredLocation)) {
    return jsonResponse({ error: "Add a state or region to clarify this nearby location" }, 400);
  }
  const radiusMiles = parseSearchRadius(body.radiusMiles);
  if (radiusMiles === null) return jsonResponse({ error: "Choose a supported nearby search radius" }, 400);
  const seniority = body.seniority === "entry" || body.seniority === "mid" || body.seniority === "senior"
    ? body.seniority : inferSeniority(resume);
  const resumeSkills = extractSkills(resume);
  const explicitTitles = parseTargetTitles(body.targetTitles, body.targetJobTitles);
  const autoInferredTitles = inferTitles(resumeSkills);
  // Keep user-selected titles intact. Automatic variations can crowd out a
  // selected title and consume shared provider reservations, so each chosen
  // title receives its own OR-style query instead.
  const searchTitles = explicitTitles.length ? explicitTitles : autoInferredTitles;
  const geography = mode === "remote" ? null : createGeographicPlan(location, radiusMiles);
  const appId = Deno.env.get("ADZUNA_APP_ID");
  const appKey = Deno.env.get("ADZUNA_APP_KEY");
  if (!appId || !appKey) {
    return jsonResponse({ error: "Job discovery is not configured", code: "provider_failure", provider: "Adzuna" }, 503);
  }

  const provider = new AdzunaProvider(appId, appKey);
  const initialQueries: ScopedQuery[] = searchTitles.flatMap((title) => {
    const queries: ScopedQuery[] = [];
    if (mode !== "remote" && preferredLocation && geography) {
      queries.push({ title, location: geography.primaryLocation, radiusKm: geography.primaryRadiusKm, experienceLevel: seniority, scope: "nearby" });
    }
    if (mode !== "nearby") queries.push({ title, location: "remote", experienceLevel: seniority, scope: "remote" });
    return queries;
  });
  const initialBatches = await runProviderQueries(provider, initialQueries, providerBudget(context));
  const batches = initialBatches;
  const allJobs = batches.flatMap((batch) => batch.result.status === "fulfilled" ? batch.result.value : []);
  const failedBatches = batches.flatMap((batch, index) => batch.result.status === "rejected"
    ? [{ reason: providerFailure(batch.result.reason), queryIndex: index }] : []);
  const failedQueries = failedBatches.length;
  const rateLimitedQueries = failedBatches.filter((failure) => failure.reason === "rate_limited").length;
  const providerDiagnostics = provider.diagnostics();
  const retryAfterSeconds = Math.max(0, ...batches.flatMap((batch) => batch.result.status === "rejected" && batch.result.reason instanceof JobProviderError
    ? [batch.result.reason.retryAfterSeconds] : []));
  const providerStatus = failedQueries === 0 ? "success" : allJobs.length ? "partial" : rateLimitedQueries ? "rate_limited" : "failed";
  const scopedJobs = batches.flatMap((batch) => batch.result.status === "fulfilled"
    ? batch.result.value.map((item) => ({ item, scope: batch.scope, queryTitle: batch.title })) : []);
  const modeMatches = scopedJobs.flatMap(({ item, scope, queryTitle }) => {
    const job = toSearchRecord(item, []);
    let locationDistanceStatus: "verified" | "unknown" | undefined;
    if (scope === "nearby" && job.workplace !== "remote") {
      const measuredMiles = geography ? distanceFromOriginMiles(geography, job.coordinates) : null;
      if (measuredMiles !== null && measuredMiles > radiusMiles) return [];
      locationDistanceStatus = measuredMiles === null ? "unknown" : "verified";
    }
    return matchesSearchMode(mode, job.workplace, scope !== "remote")
      ? [{ ...job, queryTitle, ...(locationDistanceStatus ? { locationDistanceStatus } : {}) }] : [];
  });
  const titleSearches = summarizeTitleSearches(searchTitles, batches, modeMatches);
  const uniqueJobs = dedupeListings(modeMatches);
  const excludedForSeniority = seniority === "entry" || seniority === "mid"
    ? uniqueJobs.filter((job) => isSeniorityIncompatible(job.title, seniority)) : [];
  const primaryJobs = excludedForSeniority.length
    ? uniqueJobs.filter((job) => !isSeniorityIncompatible(job.title, seniority))
    : uniqueJobs;
  const verifiedDistanceResults = uniqueJobs.filter((job) => job.locationDistanceStatus === "verified").length;
  const unknownDistanceResults = uniqueJobs.filter((job) => job.locationDistanceStatus === "unknown").length;

  if (failedQueries === batches.length) {
    const headers = retryAfterSeconds ? { "Retry-After": String(Math.ceil(retryAfterSeconds)) } : undefined;
    const permissionBlocked = failedBatches.some((failure) => failure.reason === "permission_required");
    return jsonResponse({
      error: rateLimitedQueries
        ? "Adzuna is rate-limited or the shared minute, daily, or monthly request budget is exhausted. Wait for the displayed retry window before searching again."
        : permissionBlocked ? "Adzuna is disabled by provider permission controls." : "Adzuna is temporarily unavailable. Please try again later.",
      code: rateLimitedQueries ? "rate_limited" : permissionBlocked ? "provider_disabled" : "provider_failure",
      provider: "Adzuna",
      meta: { providerStatus, failedQueries, totalQueries: batches.length, titleSearches, ...providerDiagnostics, rateLimitedQueries, retryAfterSeconds },
    }, rateLimitedQueries ? 429 : permissionBlocked ? 503 : 502, headers);
  }
  if (failedQueries) context.markPartial();

  const rankingInput = { resume, resumeSkills, targets: searchTitles, seniority, nearby: mode !== "remote" };
  const ranked = rankAndScore(primaryJobs, rankingInput);
  const excludedRanked = rankAndScore(excludedForSeniority, rankingInput).slice(0, 20);
  const saved = ranked.length ? await context.rpc("record_job_search", { p_resume_id: resumeId ?? null, p_matches: ranked }) : [];
  const persisted = parsePersistedMatches(saved, ranked.length);
  if (!persisted) throw new Error("Search results could not be fully persisted");

  const retryHeaders = failedQueries && retryAfterSeconds ? { "Retry-After": String(Math.ceil(retryAfterSeconds)) } : undefined;
  return jsonResponse({
    jobs: ranked.flatMap((job) => {
      const match = persisted.get(job.externalId);
      return match && match.status !== "dismissed" ? [{ ...job, ...match, url: job.url ?? undefined }] : [];
    }),
    excludedJobs: excludedRanked.map((job) => ({ ...job, url: job.url ?? undefined })),
    meta: {
      providerStatus, provider: "Adzuna", inferredTitles: searchTitles, autoInferredTitles, expandedTitles: searchTitles,
      titleSearches, seniority, resumeSkills,
      totalFetched: allJobs.length, totalDeduped: uniqueJobs.length,
      excludedIncompatibleCount: excludedForSeniority.length,
      experienceFilterApplied: seniority === "entry" || seniority === "mid",
      location: mode === "remote" ? null : {
        original: preferredLocation, radiusMiles,
        providerLocation: geography?.primaryLocation ?? preferredLocation,
        providerRadiusKm: geography?.primaryRadiusKm ?? geography?.radiusKm ?? null,
        verifiedDistanceResults, unknownDistanceResults,
      },
      failedQueries, totalQueries: batches.length, ...providerDiagnostics, rateLimitedQueries, retryAfterSeconds,
    },
  }, 200, retryHeaders);
}));

async function assessPastedJob(body: Record<string, unknown>, context: ProviderBudgetContext, resume: string, resumeId: string | null) {
  if (body.seniority != null && body.seniority !== "" && !isSeniority(body.seniority)) {
    return jsonResponse({ error: "Choose a supported experience level" }, 400);
  }
  const input = isRecord(body.job) ? body.job : null;
  if (!input) return jsonResponse({ error: "Provide a job title, company, location, and description" }, 400);
  const title = textField(input.title, 300);
  const company = textField(input.company, 300);
  const location = textField(input.location, 300) || "Location not provided";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const url = safeApplicationUrl(input.url);
  if (!title || !company || description.length < 40 || description.length > 20_000) {
    return jsonResponse({ error: "Enter a title, company, and job description between 40 and 20,000 characters" }, 400);
  }
  if (input.url && !url) return jsonResponse({ error: "The listing URL must be a valid HTTP or HTTPS link" }, 400);

  const record: SearchRecord = {
    externalId: `manual-${crypto.randomUUID()}`, title, company, location, description,
    descriptionIncomplete: true, descriptionTruncated: false, descriptionCompleteness: "unknown",
    url, source: "User provided", sourceAttribution: "User-provided job description", postedDate: null,
    category: null, workplace: "unknown", salaryMin: null, salaryMax: null, area: [],
  };
  const seniority = body.seniority === "entry" || body.seniority === "mid" || body.seniority === "senior"
    ? body.seniority : inferSeniority(resume);
  const resumeSkills = extractSkills(resume);
  const targets = parseTargetTitles(body.targetTitles, body.targetJobTitles);
  const ranked = rankAndScore([record], { resume, resumeSkills, targets: targets.length ? targets : inferTitles(resumeSkills), seniority, nearby: false });
  const saved = await context.rpc("record_job_search", { p_resume_id: resumeId, p_matches: ranked });
  const persisted = parsePersistedMatches(saved, 1);
  if (!persisted) throw new Error("Manual assessment could not be saved");
  const match = persisted.get(record.externalId);
  if (!match || match.status === "dismissed") throw new Error("Manual assessment was not available after saving");
  return jsonResponse({
    jobs: [{ ...ranked[0], ...match, url: record.url ?? undefined }],
    meta: { providerStatus: "not_used", provider: "User provided", externalProvidersUsed: 0, totalFetched: 1, totalDeduped: 1 },
  });
}

type SearchRecord = {
  externalId: string;
  title: string;
  company: string;
  location: string;
  coordinates?: { latitude: number; longitude: number };
  description: string;
  descriptionIncomplete: boolean;
  descriptionTruncated: boolean;
  descriptionCompleteness: NormalizedJobRecord["descriptionCompleteness"];
  url: string | null;
  source: string;
  sourceAttribution: string;
  postedDate: string | null;
  category: string | null;
  workplace: NormalizedJobRecord["workplace"];
  locationDistanceStatus?: "verified" | "unknown";
  salaryMin: number | null;
  salaryMax: number | null;
  area: string[];
};

function toSearchRecord(job: NormalizedJobRecord, area: string[]): SearchRecord {
  return {
    externalId: job.providerJobId,
    title: job.title,
    company: job.company,
    location: job.location,
    ...(job.coordinates ? { coordinates: job.coordinates } : {}),
    description: job.description,
    descriptionIncomplete: job.descriptionCompleteness !== "full",
    descriptionTruncated: job.descriptionTruncated ?? false,
    descriptionCompleteness: job.descriptionCompleteness,
    url: job.applicationUrl ?? job.originalUrl,
    source: job.provider === "adzuna" ? "Adzuna" : job.provider,
    sourceAttribution: job.sourceAttribution,
    postedDate: job.publishedAt,
    category: job.category,
    workplace: job.workplace,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    area: job.locationAreas ?? area,
  };
}

function rankAndScore(
  listings: Array<SearchRecord & { queryTitle?: string; locationDistanceStatus?: "verified" | "unknown" }>,
  input: { resume: string; resumeSkills: string[]; targets: string[]; seniority: "entry" | "mid" | "senior" | null; nearby: boolean },
) {
  return listings.map(({ area: _area, coordinates: _coordinates, queryTitle: _queryTitle, locationDistanceStatus, ...job }) => {
    const scored = scoreFit({
      title: job.title, description: job.description, resume: input.resume, resumeSkills: input.resumeSkills,
      targets: input.targets, seniority: input.seniority, workplace: job.workplace,
      nearby: input.nearby && job.workplace !== "remote" && locationDistanceStatus === "verified",
      descriptionIncomplete: job.descriptionIncomplete,
    });
    return {
      ...job,
      ...scored,
      ...(locationDistanceStatus ? { locationDistanceStatus } : {}),
      uncertainties: locationDistanceStatus === "unknown"
        ? [...scored.uncertainties, "Listing distance could not be independently verified; confirm the location before relying on the selected radius."]
        : scored.uncertainties,
    };
  }).sort((a, b) => recommendationOrder[a.recommendation] - recommendationOrder[b.recommendation] || b.fitScore - a.fitScore).slice(0, 20);
}

function providerBudget(context: ProviderBudgetContext) {
  return {
    reserve: async (provider: "adzuna" | "greenhouse" | "lever" | "ashby") => {
      let response: unknown;
      try {
        response = await context.rpc("reserve_job_provider_request", { p_provider: provider });
      } catch {
        throw new JobProviderError(provider, "unavailable");
      }
      if (!isRecord(response) || typeof response.allowed !== "boolean") {
        return { allowed: false, reason: "budget_exhausted" as const, retryAfterSeconds: 5 };
      }
      return {
        allowed: response.allowed,
        reason: isProviderBlockReason(response.reason) ? response.reason : undefined,
        retryAfterSeconds: typeof response.retry_after === "number" ? response.retry_after : 0,
      };
    },
    cooldown: async (provider: "adzuna" | "greenhouse" | "lever" | "ashby", seconds: number) => {
      await context.rpc("set_job_provider_cooldown", { p_provider: provider, p_seconds: Math.min(3600, Math.max(1, seconds)) });
    },
  };
}

function isProviderBlockReason(value: unknown): value is "disabled" | "permission_required" | "rate_limited" | "budget_exhausted" {
  return value === "disabled" || value === "permission_required" || value === "rate_limited" || value === "budget_exhausted";
}

function providerFailure(error: unknown): "rate_limited" | "permission_required" | "provider_failure" {
  if (!(error instanceof JobProviderError)) return "provider_failure";
  if (error.reason === "rate_limited" || error.reason === "budget_exhausted") return "rate_limited";
  if (error.reason === "permission_required" || error.reason === "disabled") return "permission_required";
  return "provider_failure";
}

function summarizeTitleSearches(
  titles: string[],
  batches: Array<{ title: string; scope: "nearby" | "remote"; result: PromiseSettledResult<NormalizedJobRecord[]> }>,
  matches: Array<SearchRecord & { queryTitle: string }>,
) {
  return titles.map((title) => {
    const titleBatches = batches.filter((batch) => batch.title === title);
    const successfulBatches = titleBatches.filter((batch) => batch.result.status === "fulfilled");
    const failedBatches = titleBatches.filter((batch) => batch.result.status === "rejected");
    const budgetBlocked = failedBatches.filter((batch) => batch.result.status === "rejected" &&
      (batch.result.reason instanceof JobProviderError ? !batch.result.reason.requestAttempted : true));
    const notSearchedReason = budgetBlocked.length === 0 ? undefined
      : budgetBlocked.some((batch) => batch.result.status === "rejected" && batch.result.reason instanceof JobProviderError &&
          (batch.result.reason.reason === "rate_limited" || batch.result.reason.reason === "budget_exhausted"))
      ? "shared_budget"
      : budgetBlocked.some((batch) => batch.result.status === "rejected" && batch.result.reason instanceof JobProviderError)
      ? "provider_unavailable"
      : "reservation_unavailable";
    const eligibleResults = new Set(matches.filter((match) => match.queryTitle === title).map((match) => match.externalId)).size;
    const status: TitleSearchStatus = eligibleResults > 0 ? "succeeded"
      : failedBatches.some((batch) => !budgetBlocked.includes(batch)) ? "failed"
      : failedBatches.length > 0 && budgetBlocked.length === failedBatches.length ? "not_searched"
      : successfulBatches.length > 0 ? "no_results"
      : "failed";
    return {
      title,
      status,
      eligibleResults,
      successfulQueries: successfulBatches.length,
      failedQueries: failedBatches.length - budgetBlocked.length,
      notSearchedQueries: budgetBlocked.length,
      ...(budgetBlocked.length > 0 ? { notSearchedReason } : {}),
      failedScopes: failedBatches.filter((batch) => !budgetBlocked.includes(batch)).map((batch) => batch.scope),
      budgetLimitedScopes: budgetBlocked.map((batch) => batch.scope),
    };
  });
}

function parsePersistedMatches(value: unknown, expected: number): Map<string, { id: string; status: "discovered" | "saved" | "dismissed" }> | null {
  if (!Array.isArray(value)) return null;
  const persisted = new Map(value.flatMap((row: unknown) => isRecord(row) && typeof row.externalId === "string" && isUuid(row.id) &&
      (row.status === "discovered" || row.status === "saved" || row.status === "dismissed")
    ? [[row.externalId, { id: row.id, status: row.status }] as const] : []));
  return persisted.size === expected ? persisted : null;
}

function parseTargetTitles(titles: unknown, legacy: unknown): string[] {
  const array = isStringArray(titles) ? titles : [];
  const delimited = typeof legacy === "string" ? legacy.split(",") : [];
  return [...array, ...delimited].map((title) => title.trim().slice(0, 100)).filter(Boolean).slice(0, 3);
}

function dedupeListings<T extends { externalId: string }>(listings: T[]): T[] {
  const unique = new Map<string, T>();
  const quality = (listing: T) => {
    const record = listing as T & { workplace?: unknown; locationDistanceStatus?: unknown };
    return record.workplace === "remote" ? 3
      : record.locationDistanceStatus === "verified" ? 2
      : record.locationDistanceStatus === "unknown" ? 1
      : 0;
  };
  for (const listing of listings) {
    const existing = unique.get(listing.externalId);
    if (!existing || quality(listing) > quality(existing)) unique.set(listing.externalId, listing);
  }
  return [...unique.values()];
}

interface ScopedQuery {
  title: string;
  location: string;
  radiusKm?: number;
  experienceLevel: "entry" | "mid" | "senior" | null;
  scope: "nearby" | "remote";
}

async function runProviderQueries(
  provider: AdzunaProvider,
  queries: ScopedQuery[],
  budget: ReturnType<typeof providerBudget>,
) {
  return await Promise.all(queries.map(async ({ scope, ...query }) => ({
    scope,
    title: query.title,
    result: await settleProviderQuery(provider.search(query, budget)),
  })));
}

async function settleProviderQuery<T>(promise: Promise<T>): Promise<PromiseSettledResult<T>> {
  try {
    return { status: "fulfilled", value: await promise };
  } catch (reason) {
    return { status: "rejected", reason };
  }
}

function parseSearchRadius(value: unknown): SearchRadiusMiles | null {
  if (value === undefined || value === null) return 25;
  return SEARCH_RADIUS_MILES.find((radius) => radius === value) ?? null;
}

function textField(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function isSeniority(value: unknown): value is "entry" | "mid" | "senior" {
  return value === "entry" || value === "mid" || value === "senior";
}

function safeApplicationUrl(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.length > 2_000) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}
