import { isRecord, isStringArray, isUuid, jsonResponse } from "../_shared/http.ts";
import { isClosedUSAJobsListing } from "../_shared/provider-provenance.ts";
import { protectedEndpoint, type ProviderBudgetContext } from "../_shared/protected-endpoint.ts";
import {
  analyzeWorkplace, extractSkills, inferSeniority, inferTitles, matchesSearchMode,
} from "./fit.ts";
import { applySearchRankingPolicy } from "./policy.ts";
import { applyAutomaticResumeRanking } from "./resume-selection.ts";
import { normalizeCandidateProfile } from "./profile-evidence.ts";
import { createGeographicPlan, distanceFromOriginMiles, requiresLocationRegion, SEARCH_RADIUS_MILES, type SearchRadiusMiles } from "./locations.ts";
import { AdzunaProvider } from "./providers/adzuna.ts";
import { JobicyProvider } from "./providers/jobicy.ts";
import { HimalayasProvider } from "./providers/himalayas.ts";
import { normalizeUSAJobsRegion, USAJobsProvider } from "./providers/usajobs.ts";
import { JSearchProvider } from "./providers/jsearch.ts";
import { countryForLocation } from "./providers/geography.ts";
import { JobProviderError, type JobProvider, type JobProviderId, type NormalizedJobRecord } from "./providers/types.ts";
import { providerMetadataForPersistence, resolveCompensation, type CompensationDetails } from "./compensation.ts";

type TitleSearchStatus = "succeeded" | "no_results" | "failed" | "not_searched";

Deno.serve(protectedEndpoint("search-jobs", async (body, context) => {
  if (!isRecord(body)) return jsonResponse({ error: "Expected a JSON object" }, 400);
  const { resumeId } = body;
  if (resumeId != null && !isUuid(resumeId)) return jsonResponse({ error: "Invalid résumé version" }, 400);
  const resumeSelectionMode = body.resumeSelectionMode === "automatic" ? "automatic" : "manual";
  if (body.resumeSelectionMode != null && body.resumeSelectionMode !== "automatic" && body.resumeSelectionMode !== "manual") {
    return jsonResponse({ error: "Choose automatic or manual résumé selection" }, 400);
  }
  let requestedResumeIds: string[] | undefined;
  if (body.resumeCandidateIds != null) {
    if (resumeSelectionMode !== "automatic" || !Array.isArray(body.resumeCandidateIds) || body.resumeCandidateIds.length < 1 ||
      body.resumeCandidateIds.length > 5 || body.resumeCandidateIds.some((id) => !isUuid(id)) ||
      new Set(body.resumeCandidateIds).size !== body.resumeCandidateIds.length) {
      return jsonResponse({ error: "Invalid résumé comparison set" }, 400);
    }
    requestedResumeIds = body.resumeCandidateIds as string[];
  }
  const suppliedResume = typeof body.resumeText === "string" ? body.resumeText : typeof body.resume === "string" ? body.resume : "";
  const automaticResumes = resumeSelectionMode === "automatic" ? await context.readActiveResumes(5, requestedResumeIds) : [];
  if (resumeSelectionMode === "automatic" && automaticResumes.length === 0) {
    return jsonResponse({ error: "Add an active résumé with searchable text before automatically comparing résumés." }, 400);
  }
  if (requestedResumeIds && automaticResumes.length !== requestedResumeIds.length) {
    return jsonResponse({ error: "A résumé in this agent run's comparison set is no longer active. Restart the run to use the current résumé library." }, 409);
  }
  if (resumeSelectionMode === "automatic" && automaticResumes.some((item) => !item.resumeText.trim() || item.resumeText.length > 20_000)) {
    return jsonResponse({ error: "One of the active résumés cannot be safely compared. Review your résumé library and try again." }, 400);
  }
  const seedResume = resumeSelectionMode === "automatic"
    ? automaticResumes.find((item) => item.id === resumeId) ?? automaticResumes[0]
    : null;
  const original = resumeSelectionMode === "automatic"
    ? seedResume?.resumeText ?? null
    : isUuid(resumeId) ? await context.readResume(resumeId) : suppliedResume;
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
  const adzunaEnabled = Deno.env.get("ADZUNA_ENABLED") === "true";
  const jobicyEnabled = Deno.env.get("JOBICY_ENABLED") === "true";
  const himalayasEnabled = Deno.env.get("HIMALAYAS_ENABLED") === "true";
  const usaJobsEnabled = Deno.env.get("USAJOBS_ENABLED") === "true";
  const jsearchEnabled = Deno.env.get("JSEARCH_ENABLED") === "true";
  if (mode === "nearby" && !adzunaEnabled && !usaJobsEnabled && !jsearchEnabled) {
    return jsonResponse({ jobs: [], recommendedJobs: [], reviewRequiredJobs: [], notRecommendedJobs: [], excludedJobs: [],
      meta: { providerStatus: "not_used", providers: [], titleSearches: [], noNearbyProviderEnabled: true,
        message: "No compatible nearby job provider is enabled. Remote-only feeds were not queried." } });
  }
  const candidateProfileRaw = await context.readCandidateProfile();
  const candidateProfile = normalizeCandidateProfile(candidateProfileRaw);
  const profileLocation = isRecord(candidateProfileRaw) && typeof candidateProfileRaw.preferred_location === "string"
    ? candidateProfileRaw.preferred_location.trim().slice(0, 160) : "";
  const countryLocation = preferredLocation || profileLocation;
  const candidateCountry = countryForLocation(countryLocation);
  const candidateRegion = usRegionForLocation(countryLocation);
  const resumeSkills = extractSkills(resume);
  const explicitTitles = parseTargetTitles(body.targetTitles, body.targetJobTitles);
  const autoInferredTitles = inferTitles(resumeSkills);
  // Keep user-selected titles intact. Automatic variations can crowd out a
  // selected title and consume shared provider reservations, so each chosen
  // title receives its own OR-style query instead.
  const searchTitles = explicitTitles.length ? explicitTitles : autoInferredTitles;
  const geography = mode === "remote" ? null : createGeographicPlan(location, radiusMiles);
  // Both server-side flags default off. Database permission controls remain a
  // second, shared gate; public/client input cannot activate a provider.
  const appId = Deno.env.get("ADZUNA_APP_ID");
  const appKey = Deno.env.get("ADZUNA_APP_KEY");
  if (adzunaEnabled && (!appId || !appKey)) {
    return jsonResponse({ error: "Adzuna is enabled but its server configuration is unavailable", code: "provider_failure", provider: "Adzuna" }, 503);
  }
  if (!adzunaEnabled && !jobicyEnabled && !himalayasEnabled && !usaJobsEnabled && !jsearchEnabled) {
    return jsonResponse({ error: "Job discovery providers are disabled by server configuration", code: "provider_disabled", provider: null }, 503);
  }

  const adzuna = adzunaEnabled && appId && appKey ? new AdzunaProvider(appId, appKey) : null;
  const jobicy = jobicyEnabled ? new JobicyProvider() : null;
  const himalayas = himalayasEnabled ? new HimalayasProvider(fetch, Deno.env.get("HIMALAYAS_API_KEY")) : null;
  const usaJobsKey = Deno.env.get("USAJOBS_API_KEY");
  const usaJobsUserAgent = Deno.env.get("USAJOBS_USER_AGENT");
  if (usaJobsEnabled && (!usaJobsKey || !usaJobsUserAgent)) {
    return jsonResponse({ error: "USAJOBS is enabled but its server configuration is unavailable", code: "provider_failure", provider: "USAJOBS" }, 503);
  }
  const usaJobs = usaJobsEnabled && usaJobsKey && usaJobsUserAgent
    ? new USAJobsProvider(usaJobsKey, usaJobsUserAgent) : null;
  const jsearchApiKey = jsearchEnabled ? Deno.env.get("JSEARCH_API_KEY") : undefined;
  if (jsearchEnabled && !jsearchApiKey) {
    return jsonResponse({ error: "JSearch is enabled but its server configuration is unavailable", code: "provider_failure", provider: "JSearch" }, 503);
  }
  const jsearch = jsearchEnabled && jsearchApiKey ? new JSearchProvider(jsearchApiKey) : null;
  const initialQueries: ScopedQuery[] = searchTitles.flatMap((title) => {
    const queries: ScopedQuery[] = [];
    if (adzuna && mode !== "remote" && preferredLocation && geography) {
      queries.push({ title, location: geography.primaryLocation, radiusKm: geography.primaryRadiusKm, experienceLevel: seniority, scope: "nearby", provider: adzuna });
    }
    if (usaJobs && mode !== "remote" && preferredLocation && geography) {
      queries.push({ title, location: geography.primaryLocation, radiusMiles, workplaceScope: "nearby", experienceLevel: seniority, country: candidateCountry, region: candidateRegion, scope: "nearby", provider: usaJobs });
    }
    if (usaJobs && mode !== "nearby") {
      queries.push({ title, location: "remote", workplaceScope: "remote", experienceLevel: seniority, country: candidateCountry, scope: "remote", provider: usaJobs });
    }
    if (adzuna && mode !== "nearby") queries.push({ title, location: "remote", experienceLevel: seniority, scope: "remote", provider: adzuna });
    if (jobicy && mode !== "nearby") queries.push({ title, location: "remote", experienceLevel: seniority, country: candidateCountry, scope: "remote", provider: jobicy });
    if (himalayas && mode !== "nearby") queries.push({ title, location: "remote", experienceLevel: seniority, country: candidateCountry, scope: "remote", provider: himalayas });
    // JSearch receives only an explicit job title and the explicit search
    // location (or a generic US remote query), never résumé/profile text or
    // automatically inferred candidate titles.
    if (jsearch && explicitTitles.includes(title)) {
      if (mode !== "remote" && preferredLocation && geography) {
        queries.push({ title, location: geography.primaryLocation, radiusMiles, workplaceScope: "nearby", experienceLevel: null, country: "US", scope: "nearby", provider: jsearch });
      }
      if (mode !== "nearby") {
        queries.push({ title, location: "remote", workplaceScope: "remote", experienceLevel: null, country: "US", scope: "remote", provider: jsearch });
      }
    }
    return queries;
  });
  const initialBatches = await runProviderQueries(initialQueries.map(({ provider, ...query }) => ({
    provider,
    query,
  })).filter((query): query is { provider: JobProvider; query: Omit<ScopedQuery, "provider"> } => Boolean(query.provider)), providerBudget(context));
  const batches = initialBatches;
  const allJobs = batches.flatMap((batch) => batch.result.status === "fulfilled" ? batch.result.value : []);
  const blockedBatches = batches.filter((batch) => batch.result.status === "rejected" && batch.result.reason instanceof JobProviderError &&
    (batch.result.reason.reason === "disabled" || batch.result.reason.reason === "permission_required"));
  const activeBatches = batches.filter((batch) => !blockedBatches.includes(batch));
  if (!activeBatches.length && batches.length) {
    const requiredReview = blockedBatches.some((batch) => batch.result.status === "rejected" && batch.result.reason instanceof JobProviderError && batch.result.reason.reason === "permission_required");
    if (mode === "nearby") {
      return jsonResponse({ jobs: [], recommendedJobs: [], reviewRequiredJobs: [], notRecommendedJobs: [], excludedJobs: [],
        meta: { providerStatus: "not_used", providers: [], titleSearches: [], noNearbyProviderEnabled: true,
          message: "No compatible nearby job provider is enabled. Remote-only feeds were not queried." } });
    }
    return jsonResponse({
      error: requiredReview ? "Configured job providers are awaiting permission review." : "Configured job providers are disabled by provider controls.",
      code: "provider_disabled",
      providers: [...new Set(blockedBatches.map((batch) => batch.provider))],
      meta: { providerStatus: "not_used", providerBlocks: blockedBatches.length },
    }, 503);
  }
  const failedBatches = activeBatches.flatMap((batch, index) => batch.result.status === "rejected"
    ? [{ reason: providerFailure(batch.result.reason), queryIndex: index }] : []);
  const failedQueries = failedBatches.length;
  const rateLimitedQueries = failedBatches.filter((failure) => failure.reason === "rate_limited").length;
  const jsearchDiagnostics = jsearch?.diagnostics();
  const providerDiagnostics = {
    ...(adzuna?.diagnostics() ?? {}),
    ...(jobicy?.diagnostics() ?? {}),
    ...(himalayas?.diagnostics() ?? {}),
    ...(usaJobs?.diagnostics() ?? {}),
    ...(jsearchDiagnostics ? {
      jsearchProviderRequests: jsearchDiagnostics.providerRequests,
      jsearchCacheHits: jsearchDiagnostics.cacheHits,
      jsearchPartialQueries: jsearchDiagnostics.partialQueries,
    } : {}),
  };
  const retryAfterSeconds = Math.max(0, ...batches.flatMap((batch) => batch.result.status === "rejected" && batch.result.reason instanceof JobProviderError
    ? [batch.result.reason.retryAfterSeconds] : []));
  const hasPartialPagination = (usaJobs?.diagnostics().partialQueries ?? 0) > 0 || (jsearchDiagnostics?.partialQueries ?? 0) > 0;
  const providerStatus = failedQueries === 0 && !hasPartialPagination ? "success" : allJobs.length ? "partial" : rateLimitedQueries ? "rate_limited" : "failed";
  const scopedJobs = batches.flatMap((batch) => batch.result.status === "fulfilled"
    ? batch.result.value.map((item) => ({ item, scope: batch.scope, queryTitle: batch.title })) : []);
  const modeMatches = scopedJobs.flatMap(({ item, scope, queryTitle }) => {
    if (scope === "remote" && item.geographicEligibilityStatus === "ineligible") return [];
    const job = toSearchRecord(item, []);
    const workplaceAssessment = analyzeWorkplace(job.description, job.workplace);
    const explicitLocalSignal = workplaceAssessment.conflict &&
      (workplaceAssessment.signals.includes("hybrid") || workplaceAssessment.signals.includes("onsite"));
    const effectiveWorkplace = explicitLocalSignal
      ? workplaceAssessment.signals.includes("onsite") ? "onsite" : "hybrid"
      : job.workplace;
    let locationDistanceStatus: "verified" | "unknown" | undefined;
    let nearestDutyStation: string | undefined;
    let nearestDutyStationMiles: number | undefined;
    if (scope === "nearby" && effectiveWorkplace !== "remote") {
      const stations = item.dutyStations?.length ? item.dutyStations : item.coordinates ? [{ name: item.location, coordinates: item.coordinates }] : [];
      const measured = geography ? stations.flatMap((station) => {
        const miles = distanceFromOriginMiles(geography, station.coordinates);
        return miles === null ? [] : [{ name: station.name, miles }];
      }) : [];
      const within = measured.filter((station) => station.miles <= radiusMiles).sort((a, b) => a.miles - b.miles)[0];
      const hasUnknownStation = stations.some((station) => !station.coordinates);
      if (within) {
        locationDistanceStatus = "verified";
        nearestDutyStation = within.name;
        nearestDutyStationMiles = Math.round(within.miles * 10) / 10;
      } else if (measured.length > 0 && !hasUnknownStation) return [];
      else locationDistanceStatus = "unknown";
    }
    const modeEligible = matchesSearchMode(mode, effectiveWorkplace, scope === "nearby");
    const keepConflictForAssessment = workplaceAssessment.conflict && scope === "remote" && (mode === "remote" || mode === "both");
    const countryUnknown = scope === "remote" && item.geographicEligibilityStatus === "unknown";
    return modeEligible || keepConflictForAssessment
      ? [{ ...job, queryTitle, workplaceAssessment,
        ...(countryUnknown ? {
          recommendation: job.recommendation === "skip" ? "skip" as const : "maybe" as const,
          uncertainties: [...new Set([...(job.uncertainties ?? []), "The provider did not confirm that this remote role accepts candidates in the selected country."])],
        } : {}),
        ...(locationDistanceStatus ? { locationDistanceStatus } : {}),
        ...(nearestDutyStation ? { nearestDutyStation, nearestDutyStationMiles } : {}) }] : [];
  });
  const titleSearches = summarizeTitleSearches(searchTitles, activeBatches, modeMatches);
  const uniqueJobs = dedupeListings(modeMatches);
  const verifiedDistanceResults = uniqueJobs.filter((job) => job.locationDistanceStatus === "verified").length;
  const unknownDistanceResults = uniqueJobs.filter((job) => job.locationDistanceStatus === "unknown").length;

  if (activeBatches.length > 0 && failedQueries === activeBatches.length) {
    const headers = retryAfterSeconds ? { "Retry-After": String(Math.ceil(retryAfterSeconds)) } : undefined;
    const permissionBlocked = failedBatches.some((failure) => failure.reason === "permission_required");
    const providers = [...new Set(activeBatches.map((batch) => batch.provider))];
    const providerLabel = providers.length === 1 && providers[0] === "adzuna" ? "Adzuna" : providers.join(", ");
    return jsonResponse({
      error: rateLimitedQueries
        ? `${providerLabel} is rate-limited or its shared minute, daily, or monthly request budget is exhausted. Wait for the displayed retry window before searching again.`
        : permissionBlocked ? `${providerLabel} is disabled by provider permission controls.` : `${providerLabel} is temporarily unavailable. Please try again later.`,
      code: rateLimitedQueries ? "rate_limited" : permissionBlocked ? "provider_disabled" : "provider_failure",
      provider: providerLabel,
      providers,
      meta: { providerStatus, failedQueries, totalQueries: activeBatches.length, titleSearches, ...providerDiagnostics, rateLimitedQueries, retryAfterSeconds },
    }, rateLimitedQueries ? 429 : permissionBlocked ? 503 : 502, headers);
  }
  if (failedQueries || hasPartialPagination) context.markPartial();

  const rankingInput = { resume, resumeSkills, profile: candidateProfile, targets: searchTitles, seniority, nearby: mode !== "remote", searchMode: mode as "remote" | "nearby" | "both" };
  const policy = resumeSelectionMode === "automatic"
    ? applyAutomaticResumeRanking(uniqueJobs, rankingInput, automaticResumes)
    : applySearchRankingPolicy(uniqueJobs, rankingInput, { titleFairness: true, separateNotRecommended: true, limit: 20 });
  const ranked = policy.primary;
  const excludedRanked = policy.excludedSeniority;
  const extraNotRecommendedToPersist = policy.notRecommended.slice(0, Math.max(0, 20 - ranked.length));
  const toPersist = [...ranked, ...extraNotRecommendedToPersist];
  const saved = toPersist.length ? await context.rpc("record_job_search_with_resume_selection", {
    p_resume_id: resumeId ?? null,
    p_matches: toPersist.map(withoutCandidateEvidence),
    p_selection_mode: resumeSelectionMode,
  }) : [];
  const persisted = parsePersistedMatches(saved, toPersist);
  if (!persisted) throw new Error("Search results could not be fully persisted");

  const retryHeaders = failedQueries && retryAfterSeconds ? { "Retry-After": String(Math.ceil(retryAfterSeconds)) } : undefined;
  return jsonResponse({
    jobs: ranked.flatMap((job) => persistedJob(job, persisted.get(persistenceKey(job)))),
    recommendedJobs: policy.recommended.flatMap((job) => persistedJob(job, persisted.get(persistenceKey(job)))),
    reviewRequiredJobs: policy.reviewRequired.flatMap((job) => persistedJob(job, persisted.get(persistenceKey(job)))),
    notRecommendedJobs: policy.notRecommended.flatMap((job) => {
      if (isClosedUsaJobsRecord(job)) return [];
      const match = persisted.get(persistenceKey(job));
      // Himalayas listing material must pass the tombstone-aware persistence
      // check before it is returned, including the secondary result section.
      if (job.source === "Himalayas" && !match) return [];
      return match ? persistedJob(job, match) : [{ ...job, url: job.url ?? undefined }];
    }),
    // Excluded Himalayas candidates are not persisted in this bounded batch;
    // do not expose a raw cached record outside the tombstone check.
    excludedJobs: excludedRanked.filter((job) => job.source !== "Himalayas").map((job) => ({ ...job, url: job.url ?? undefined })),
    meta: {
      providerStatus, providers: [...new Set(activeBatches.map((batch) => batch.provider))], inferredTitles: searchTitles, autoInferredTitles, expandedTitles: searchTitles,
      resumeSelectionMode,
      comparedResumeCount: resumeSelectionMode === "automatic" ? automaticResumes.length : 1,
      titleSearches, seniority, resumeSkills,
      providerBlocks: [...new Map(blockedBatches.map((batch) => {
        const reason = batch.result.status === "rejected" && batch.result.reason instanceof JobProviderError
          ? batch.result.reason.reason : "disabled";
        return [batch.provider, reason] as const;
      })).entries()].map(([provider, reason]) => ({ provider, reason })),
      totalFetched: allJobs.length, totalDeduped: uniqueJobs.length,
      excludedIncompatibleCount: policy.excludedSeniorityCount,
      notRecommendedCount: policy.notRecommendedCount,
      suitableRecommendationCount: policy.recommended.length,
      reviewRequiredCount: policy.reviewRequired.length,
      experienceRequirementAnalysisApplied: true,
      experienceFilterApplied: seniority === "entry" || seniority === "mid",
      titleFairnessTieBreakPoints: 3,
      location: mode === "remote" ? null : {
        original: preferredLocation, radiusMiles,
        providerLocation: geography?.primaryLocation ?? preferredLocation,
        providerRadiusKm: geography?.primaryRadiusKm ?? geography?.radiusKm ?? null,
        verifiedDistanceResults, unknownDistanceResults,
      },
      failedQueries, totalQueries: activeBatches.length, ...providerDiagnostics, rateLimitedQueries, retryAfterSeconds,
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
  const compensationDetails = resolveCompensation({ title: record.title, description, salaryMin: null, salaryMax: null, salaryCurrency: null, salaryPeriod: null });
  record.compensationDetails = compensationDetails;
  record.providerMetadata = { compensationDetails };
  const seniority = body.seniority === "entry" || body.seniority === "mid" || body.seniority === "senior"
    ? body.seniority : inferSeniority(resume);
  const profile = normalizeCandidateProfile(await context.readCandidateProfile());
  const resumeSkills = extractSkills(resume);
  const targets = parseTargetTitles(body.targetTitles, body.targetJobTitles);
  const policy = applySearchRankingPolicy([record], {
    resume, resumeSkills, profile, targets: targets.length ? targets : inferTitles(resumeSkills), seniority, nearby: false,
  }, { titleFairness: true, separateNotRecommended: true, excludeExplicitSeniority: false, limit: 1 });
  const ranked = policy.primary.length ? policy.primary : policy.notRecommended.slice(0, 1);
  const saved = await context.rpc("record_job_search", { p_resume_id: resumeId, p_matches: ranked.map(withoutCandidateEvidence) });
  const persisted = parsePersistedMatches(saved, ranked);
  if (!persisted) throw new Error("Manual assessment could not be saved");
  const persistedResult = (job: (typeof ranked)[number]) => persistedJob(job, persisted.get(persistenceKey(job)));
  return jsonResponse({
    jobs: policy.primary.flatMap(persistedResult),
    recommendedJobs: policy.recommended.flatMap(persistedResult),
    reviewRequiredJobs: policy.reviewRequired.flatMap(persistedResult),
    notRecommendedJobs: policy.notRecommended.slice(0, 1).flatMap(persistedResult),
    meta: { providerStatus: "not_used", provider: "User provided", externalProvidersUsed: 0, totalFetched: 1, totalDeduped: 1 },
  });
}

type SearchRecord = {
  externalId: string;
  title: string;
  company: string;
  location: string;
  coordinates?: { latitude: number; longitude: number };
  dutyStations?: NormalizedJobRecord["dutyStations"];
  description: string;
  descriptionIncomplete: boolean;
  descriptionTruncated: boolean;
  descriptionCompleteness: NormalizedJobRecord["descriptionCompleteness"];
  seniority?: string | null;
  employmentType?: string | null;
  geographicEligibility?: string | null;
  geographicEligibilityStatus?: NormalizedJobRecord["geographicEligibilityStatus"];
  locationRestrictions?: string[];
  applicationUrl?: string | null;
  sourceUrl?: string | null;
  salaryCurrency?: string | null;
  salaryPeriod?: string | null;
  expiresAt?: string | null;
  availabilityCheckedAt?: string | null;
  url: string | null;
  source: string;
  sourceAttribution: string;
  recommendation?: "apply" | "maybe" | "skip";
  uncertainties?: string[];
  postedDate: string | null;
  category: string | null;
  workplace: NormalizedJobRecord["workplace"];
  locationDistanceStatus?: "verified" | "unknown";
  nearestDutyStation?: string;
  nearestDutyStationMiles?: number;
  salaryRanges?: NormalizedJobRecord["salaryRanges"];
  salaryMin: number | null;
  salaryMax: number | null;
  area: string[];
  providerMetadata?: Record<string, unknown>;
  compensationDetails?: CompensationDetails;
};

function toSearchRecord(job: NormalizedJobRecord, area: string[]): SearchRecord {
  const compensationDetails = resolveCompensation(job);
  const providerMetadata = providerMetadataForPersistence(job.provider, job.providerMetadata, compensationDetails);
  return {
    externalId: job.providerJobId,
    title: job.title,
    company: job.company,
    location: job.location,
    ...(job.coordinates ? { coordinates: job.coordinates } : {}),
    ...(job.dutyStations ? { dutyStations: job.dutyStations } : {}),
    description: job.description,
    descriptionIncomplete: job.descriptionCompleteness !== "full",
    descriptionTruncated: job.descriptionTruncated ?? false,
    descriptionCompleteness: job.descriptionCompleteness,
    url: job.applicationUrl ?? job.originalUrl,
    applicationUrl: job.applicationUrl,
    sourceUrl: job.originalUrl,
    source: job.provider === "adzuna" ? "Adzuna" : job.provider === "jobicy" ? "Jobicy" : job.provider === "usajobs" ? "USAJOBS" : job.provider === "jsearch" ? "JSearch" : job.provider,
    sourceAttribution: job.sourceAttribution,
    postedDate: job.publishedAt,
    category: job.category,
    workplace: job.workplace,
    seniority: job.seniority ?? null,
    employmentType: job.employmentType ?? null,
    geographicEligibility: job.geographicEligibility ?? null,
    geographicEligibilityStatus: job.geographicEligibilityStatus,
    locationRestrictions: job.locationRestrictions,
    salaryCurrency: job.salaryCurrency ?? null,
    salaryPeriod: job.salaryPeriod ?? null,
    salaryRanges: job.salaryRanges,
    expiresAt: job.expiresAt ?? null,
    availabilityCheckedAt: job.availabilityCheckedAt ?? null,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    area: job.locationAreas ?? area,
    ...(providerMetadata ? { providerMetadata } : {}),
    compensationDetails,
  };
}

function persistedJob<T extends { externalId: string; url: string | null; source?: string; expiresAt?: string | null; providerMetadata?: Record<string, unknown> }>(
  job: T,
  match: { id: string; status: "discovered" | "saved" | "dismissed"; resumeId?: string | null; recommendedResumeId?: string | null; resumeOverrideId?: string | null } | undefined,
) {
  if (job.source && isClosedUsaJobsRecord({ source: job.source, expiresAt: job.expiresAt, providerMetadata: job.providerMetadata })) return [];
  return match && match.status !== "dismissed" ? [{ ...job, ...match, url: job.url ?? undefined }] : [];
}

function withoutCandidateEvidence<T extends object>(match: T): T {
  const safe = { ...match } as T & Record<string, unknown>;
  const safeRecord: Record<string, unknown> = safe;
  delete safe.candidateSkillEvidence;
  delete safe.candidateCapabilityEvidence;
  delete safe.qualificationEvidenceAssessments;
  delete safe.candidateEvidenceCompleteness;
  safeRecord.scoringBreakdown = withoutPrivateEvidence(safeRecord.scoringBreakdown);
  safeRecord.eligibilityAssessment = withoutPrivateEligibilityEvidence(safeRecord.eligibilityAssessment);
  const resumeScores = safeRecord.resumeScores;
  if (Array.isArray(resumeScores)) {
    safeRecord.resumeScores = resumeScores.map((score) => {
      if (!isRecord(score)) return score;
      return {
        ...score,
        scoringBreakdown: withoutPrivateEvidence(score.scoringBreakdown),
        eligibilityAssessment: withoutPrivateEligibilityEvidence(score.eligibilityAssessment),
      };
    });
  }
  return safe;
}

function withoutPrivateEligibilityEvidence(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.checks)) return value;
  // Eligibility status and requirement explanations remain useful in history;
  // evidence can contain résumé excerpts, so keep it only in the live response.
  return { ...value, checks: value.checks.map((check) => isRecord(check) ? { ...check, evidence: [] } : check) };
}

function withoutPrivateEvidence(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.evidence)) return value;
  // Numeric evidence counts remain useful to compare versions. Excerpts stay
  // in the authenticated response only and are not sent to persistence RPCs.
  // Clone nested objects so sanitizing the RPC payload never mutates the live
  // response that will also be returned to this same authenticated user.
  return { ...value, evidence: { ...value.evidence, strongest: [] } };
}

function providerBudget(context: ProviderBudgetContext) {
  return {
    reserve: async (provider: JobProviderId) => {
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
        requestBeforeMs: typeof response.request_before_ms === "number" ? response.request_before_ms : undefined,
      };
    },
    cooldown: async (provider: JobProviderId, seconds: number) => {
      await context.rpc("set_job_provider_cooldown", { p_provider: provider, p_seconds: Math.min(3600, Math.max(1, seconds)) });
    },
    claimSnapshot: async (provider: JobProviderId, cacheKey: string) =>
      await context.rpc("claim_job_provider_snapshot", { p_provider: provider, p_cache_key: cacheKey }),
    completeSnapshot: async (provider: JobProviderId, cacheKey: string, records: NormalizedJobRecord[], leaseId: string, closedProviderJobIds: string[] = []) => {
      const response = await context.rpc("complete_job_provider_snapshot", {
        p_provider: provider, p_cache_key: cacheKey, p_records: records, p_lease_id: leaseId,
        p_closed_external_ids: provider === "himalayas" ? closedProviderJobIds : [],
      });
      return Array.isArray(response) ? response as NormalizedJobRecord[] : undefined;
    },
    releaseSnapshot: async (provider: JobProviderId, cacheKey: string, leaseId: string, closedProviderJobIds: string[] = []) => {
      await context.rpc("release_job_provider_snapshot", {
        p_provider: provider, p_cache_key: cacheKey, p_lease_id: leaseId,
        p_closed_external_ids: provider === "himalayas" ? closedProviderJobIds : [],
      });
    },
    authorizePublishers: async (provider: "jsearch", publishers: string[]) => {
      const response = await context.rpc("authorize_job_provider_sources", { p_provider: provider, p_source_keys: publishers });
      if (!Array.isArray(response)) throw new JobProviderError(provider, "permission_required");
      return response.flatMap((row: unknown) => isRecord(row) && typeof row.source_key === "string" && typeof row.cache_ttl_seconds === "number"
        ? [{ key: row.source_key, cacheTtlSeconds: row.cache_ttl_seconds,
          ...(typeof row.display_name === "string" ? { displayName: row.display_name } : {}) }] : []);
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
  batches: Array<{ provider: string; title: string; scope: "nearby" | "remote"; result: PromiseSettledResult<NormalizedJobRecord[]> }>,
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
    const eligibleResults = new Set(matches.filter((match) => match.queryTitle === title).map((match) => persistenceKey(match))).size;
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

function parsePersistedMatches(value: unknown, expectedRecords: Array<{ externalId: string; source: string; expiresAt?: string | null; providerMetadata?: Record<string, unknown> }>): Map<string, { id: string; status: "discovered" | "saved" | "dismissed"; resumeId?: string | null; recommendedResumeId?: string | null; resumeOverrideId?: string | null }> | null {
  if (!Array.isArray(value)) return null;
  const externalIdCounts = new Map<string, number>();
  for (const record of expectedRecords) externalIdCounts.set(record.externalId, (externalIdCounts.get(record.externalId) ?? 0) + 1);
  const persisted = new Map(value.flatMap((row: unknown) => {
    if (!isRecord(row) || typeof row.externalId !== "string" || !isUuid(row.id) ||
      (row.status !== "discovered" && row.status !== "saved" && row.status !== "dismissed")) return [];
    const source = typeof row.source === "string" ? row.source : externalIdCounts.get(row.externalId) === 1
      ? expectedRecords.find((record) => record.externalId === row.externalId)?.source : undefined;
    return source ? [[`${source}:${row.externalId}`, {
      id: row.id, status: row.status,
      ...(row.resumeId === null || typeof row.resumeId === "string" ? { resumeId: row.resumeId as string | null } : {}),
      ...(row.recommendedResumeId === null || typeof row.recommendedResumeId === "string" ? { recommendedResumeId: row.recommendedResumeId as string | null } : {}),
      ...(row.resumeOverrideId === null || typeof row.resumeOverrideId === "string" ? { resumeOverrideId: row.resumeOverrideId as string | null } : {}),
    }] as const] : [];
  }));
  const allowedMissing = expectedRecords.every((record) => persisted.has(persistenceKey(record)) || isClosedUsaJobsRecord(record));
  return allowedMissing ? persisted : null;
}

function isClosedUsaJobsRecord(record: { source: string; expiresAt?: string | null; providerMetadata?: Record<string, unknown> }): boolean {
  return isClosedUSAJobsListing(record);
}

function persistenceKey(value: { externalId: string; source: string }): `${string}:${string}` {
  return `${value.source}:${value.externalId}`;
}

function parseTargetTitles(titles: unknown, legacy: unknown): string[] {
  const array = isStringArray(titles) ? titles : [];
  const delimited = typeof legacy === "string" ? legacy.split(",") : [];
  return [...array, ...delimited].map((title) => title.trim().slice(0, 100)).filter(Boolean).slice(0, 3);
}

function usRegionForLocation(location: string): string | null {
  const parts = location.split(/[|,;]/).map((part) => part.replace(/\b\d{5}(?:-\d{4})?\b/g, "").trim()).filter(Boolean);
  for (const part of parts.reverse()) {
    const state = normalizeUSAJobsRegion(part);
    if (state) return state;
  }
  return null;
}

function dedupeListings<T extends { externalId: string; source: string }>(listings: T[]): T[] {
  const unique = new Map<string, T>();
  const quality = (listing: T) => {
    const record = listing as T & { workplace?: unknown; locationDistanceStatus?: unknown; workplaceAssessment?: { conflict?: unknown } };
    const remoteConfirmed = record.workplace === "remote" && record.workplaceAssessment?.conflict !== true;
    return remoteConfirmed ? 3
      : record.locationDistanceStatus === "verified" ? 2
      : record.locationDistanceStatus === "unknown" ? 1
      : 0;
  };
  for (const listing of listings) {
    const key = persistenceKey(listing);
    const existing = unique.get(key);
    if (!existing || quality(listing) > quality(existing)) unique.set(key, listing);
  }
  return [...unique.values()];
}

interface ScopedQuery {
  title: string;
  location: string;
  radiusKm?: number;
  radiusMiles?: number;
  workplaceScope?: "remote" | "nearby";
  experienceLevel: "entry" | "mid" | "senior" | null;
  country?: string | null;
  region?: string | null;
  scope: "nearby" | "remote";
  provider?: JobProvider;
}

async function runProviderQueries(
  queries: Array<{ provider: JobProvider; query: Omit<ScopedQuery, "provider"> }>,
  budget: ReturnType<typeof providerBudget>,
) {
  return await Promise.all(queries.map(async ({ provider, query }) => ({
    provider: provider.id,
    scope: query.scope,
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
