import { htmlToPlainText } from "./jobicy.ts";
import { assessCountryEligibility } from "./geography.ts";
import { isRecord } from "../../_shared/http.ts";
import {
  JobProviderError,
  type JobProvider,
  type JobProviderId,
  type NormalizedJobRecord,
  type ProviderBudget,
  type ProviderBudgetDecision,
  type ProviderSearchQuery,
} from "./types.ts";

const API_URL = "https://data.usajobs.gov/api/search";
// Migration 013's shared snapshot RPC accepts at most 100 records. Two pages
// of 50 preserve useful pagination while staying within that contract.
const RESULTS_PER_PAGE = 50;
const MAX_PAGES_PER_QUERY = 2;
const MAX_SNAPSHOT_RECORDS = RESULTS_PER_PAGE * MAX_PAGES_PER_QUERY;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_SOURCE_TEXT = 120_000;
const MAX_DESCRIPTION = 30_000;
const MAX_METADATA_BYTES = 8_000;
const REQUEST_TIMEOUT_MS = 8_000;
// A new query key prevents reuse of snapshots made by the former 100 x 2 plan.
const CACHE_VERSION = 3;

type CacheEnvelope = {
  allowed: boolean;
  action?: "refresh" | "fresh" | "stale" | "refreshing";
  lease_id?: unknown;
  reason?: ProviderBudgetDecision["reason"];
  retry_after?: number;
  records?: unknown;
};

type SearchPayload = Record<string, unknown> & {
  SearchResult?: Record<string, unknown>;
};

/** USAJOBS is off by default at both the Edge Function and database gates. */
export class USAJobsProvider implements JobProvider {
  readonly id = "usajobs" as const;
  private readonly inFlight = new Map<string, Promise<NormalizedJobRecord[]>>();
  private providerRequests = 0;
  private cacheHits = 0;
  private partialQueries = 0;

  constructor(
    private readonly apiKey: string,
    private readonly userAgent: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  diagnostics() {
    return { providerRequests: this.providerRequests, cacheHits: this.cacheHits, partialQueries: this.partialQueries };
  }

  async search(query: ProviderSearchQuery, budget: ProviderBudget): Promise<NormalizedJobRecord[]> {
    const key = await cacheKey(query);
    const inFlight = this.inFlight.get(key);
    if (inFlight) return (await inFlight).filter((record) => matchesTitle(query.title, record.title));
    const request = this.loadSnapshot(query, key, budget);
    this.inFlight.set(key, request);
    try {
      return (await request).filter((record) => matchesTitle(query.title, record.title));
    } finally {
      if (this.inFlight.get(key) === request) this.inFlight.delete(key);
    }
  }

  private async loadSnapshot(query: ProviderSearchQuery, key: string, budget: ProviderBudget): Promise<NormalizedJobRecord[]> {
    if (!this.apiKey.trim() || !this.userAgent.trim() || !budget.claimSnapshot || !budget.completeSnapshot || !budget.releaseSnapshot) {
      throw new JobProviderError(this.id, "unavailable");
    }

    let envelope: CacheEnvelope;
    try {
      const value: unknown = await budget.claimSnapshot(this.id, key);
      if (!isRecord(value) || typeof value.allowed !== "boolean") throw new Error("Invalid USAJOBS snapshot response");
      envelope = value as CacheEnvelope;
    } catch (error) {
      console.warn("USAJOBS cache claim failed", { errorType: error instanceof Error ? error.name : typeof error });
      throw new JobProviderError(this.id, "unavailable");
    }
    if (!envelope.allowed) {
      const reason = isBlockReason(envelope.reason) ? envelope.reason : "unavailable";
      throw new JobProviderError(this.id, reason, finiteNonnegative(envelope.retry_after));
    }
    const cached = parseCachedRecords(envelope.records).filter((item) => !isExpired(item, Date.now()));
    if (envelope.action === "fresh" || envelope.action === "stale") {
      this.cacheHits += 1;
      return applyGeographicEligibility(cached, query);
    }
    if (envelope.action === "refreshing") {
      if (cached.length) {
        this.cacheHits += 1;
        return applyGeographicEligibility(cached, query);
      }
      throw new JobProviderError(this.id, "unavailable", 2);
    }
    if (envelope.action !== "refresh") throw new JobProviderError(this.id, "invalid_response");
    const leaseId = validUuid(envelope.lease_id);
    if (!leaseId) throw new JobProviderError(this.id, "invalid_response");

    const firstReservation = await reserve(budget, this.id);
    if (!firstReservation.allowed) {
      await release(budget, this.id, key, leaseId);
      if (cached.length) {
        this.cacheHits += 1;
        return applyGeographicEligibility(cached, query);
      }
      throw new JobProviderError(this.id, firstReservation.reason ?? "budget_exhausted", firstReservation.retryAfterSeconds);
    }

    let records: NormalizedJobRecord[] = [];
    let failedAfterFirstPage = false;
    let coverageIncomplete = false;
    try {
      let page = 1;
      let numberOfPages = 1;
      while (page <= Math.min(MAX_PAGES_PER_QUERY, numberOfPages)) {
        if (page > 1) {
          const pageReservation = await reserve(budget, this.id);
          if (!pageReservation.allowed) {
            failedAfterFirstPage = true;
            break;
          }
        }
        let response: Response;
        try {
          response = await this.fetchPage(query, page);
        } catch {
          if (page === 1) throw new JobProviderError(this.id, "unavailable", 0, true);
          failedAfterFirstPage = true;
          break;
        }
        if (response.status === 429) {
          const retryAfter = retryAfterSeconds(response.headers.get("Retry-After"));
          await budget.cooldown(this.id, retryAfter);
          if (page === 1) throw new JobProviderError(this.id, "rate_limited", retryAfter, true);
          failedAfterFirstPage = true;
          break;
        }
        if (!response.ok) {
          if (page === 1) throw new JobProviderError(this.id, "unavailable", 0, true);
          failedAfterFirstPage = true;
          break;
        }
        const payload = await parseResponse(response);
        const searchResult = record(payload?.SearchResult);
        const items = searchResult && Array.isArray(searchResult.SearchResultItems) ? searchResult.SearchResultItems : null;
        if (!searchResult || !items || items.length > RESULTS_PER_PAGE) {
          if (page === 1) throw new JobProviderError(this.id, "invalid_response", 0, true);
          failedAfterFirstPage = true;
          break;
        }
        const pageRecords = items.flatMap((item) => {
          const descriptor = record(record(item)?.MatchedObjectDescriptor);
          if (!descriptor) return [];
          const normalized = normalizeUSAJobsListing(record(item), descriptor);
          return normalized && !isExpired(normalized, Date.now()) ? [normalized] : [];
        });
        records = dedupeRecords([...records, ...pageRecords]);
        const reportedPages = parseBoundedInteger(record(searchResult.UserArea)?.NumberOfPages, 1, 10_000);
        if (reportedPages === null) coverageIncomplete = true;
        else {
          numberOfPages = reportedPages;
          if (reportedPages > MAX_PAGES_PER_QUERY) coverageIncomplete = true;
        }
        page += 1;
      }
      const partialSnapshot = failedAfterFirstPage || coverageIncomplete;
      if (partialSnapshot) this.partialQueries += 1;
      if (records.length > MAX_SNAPSHOT_RECORDS) {
        throw new JobProviderError(this.id, "invalid_response", 0, true);
      }
      if (partialSnapshot) {
        // The shared cache contract stores records only, not query coverage
        // metadata. Persisting a truncated page set would make a later cache
        // hit look exhaustive. Return these records as explicitly partial for
        // this request and release the lease without replacing the snapshot.
        await release(budget, this.id, key, leaseId);
        return applyGeographicEligibility(records, query);
      }
      try {
        await budget.completeSnapshot(this.id, key, records, leaseId);
      } catch {
        throw new JobProviderError(this.id, "unavailable", 0, true);
      }
      return applyGeographicEligibility(records, query);
    } catch (error) {
      await release(budget, this.id, key, leaseId);
      if (error instanceof JobProviderError) throw error;
      throw new JobProviderError(this.id, "invalid_response", 0, true);
    }
  }

  private async fetchPage(query: ProviderSearchQuery, page: number): Promise<Response> {
    const url = new URL(API_URL);
    url.searchParams.set("PositionTitle", query.title.trim().slice(0, 100));
    // Keep all announced hiring paths; user-confirmed eligibility is assessed
    // locally instead of narrowing retrieval to public-only positions.
    url.searchParams.set("Fields", "Full");
    url.searchParams.set("ResultsPerPage", String(RESULTS_PER_PAGE));
    url.searchParams.set("Page", String(page));
    if (query.workplaceScope === "remote") url.searchParams.set("RemoteIndicator", "True");
    if (query.workplaceScope === "nearby") {
      url.searchParams.set("RemoteIndicator", "False");
      if (query.location.trim()) url.searchParams.set("LocationName", query.location.trim().slice(0, 180));
      if (query.radiusMiles) url.searchParams.set("Radius", String(query.radiusMiles));
    }
    this.providerRequests += 1;
    return await this.fetcher(url, {
      headers: {
        accept: "application/json",
        // Fetch supplies Host from the fixed official API URL.
        "User-Agent": this.userAgent.trim().slice(0, 254),
        "Authorization-Key": this.apiKey,
      },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }
}

/** Normalize a synthetic or USAJOBS Search API row without retaining unbounded input. */
export function normalizeUSAJobsListing(itemValue: unknown, descriptorValue?: unknown): NormalizedJobRecord | null {
  const item = record(itemValue);
  const descriptor = record(descriptorValue) ?? record(item?.MatchedObjectDescriptor);
  if (!item || !descriptor) return null;
  const rawId = item.MatchedObjectId;
  const id = typeof rawId === "number" && Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId)
    : typeof rawId === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(rawId) ? rawId : null;
  const title = clean(descriptor.PositionTitle, 300);
  const company = clean(descriptor.OrganizationName, 300) || clean(descriptor.DepartmentName, 300);
  const listingUrl = safeListingUrl(descriptor.PositionURI);
  if (!id || !title || !company || !listingUrl) return null;

  const details = record(record(descriptor.UserArea)?.Details) ?? {};
  const locations = records(descriptor.PositionLocation, 20);
  const locationNames = uniqueStrings([
    clean(descriptor.PositionLocationDisplay, 300),
    ...locations.map((location) => clean(location.LocationName ?? location.CityName, 300)),
  ]).slice(0, 20);
  const location = locationNames.join("; ") || "Location not stated";
  const dutyStations = locations.flatMap((entry) => {
    const name = clean(entry.LocationName ?? entry.CityName, 300);
    const stationCoordinates = coordinatesFor(entry);
    return name || stationCoordinates ? [{ name: name || "Location not stated", ...(stationCoordinates ? { coordinates: stationCoordinates } : {}) }] : [];
  });
  const coordinates = dutyStations.find((station) => station.coordinates)?.coordinates;
  // Only ApplicationCloseDate proves when applications stop being accepted.
  // PositionEndDate is retained as posting metadata, never used as a fallback.
  const applicationCloseDate = validUSAJobsDeadline(descriptor.ApplicationCloseDate);
  const positionEndDate = validUSAJobsDeadline(descriptor.PositionEndDate);
  // A missing or malformed authoritative application deadline is not proof
  // that an announcement remains open. An invalid close date cannot be
  // replaced by an unrelated posting end date.
  if (!applicationCloseDate || Date.parse(applicationCloseDate) <= Date.now()) return null;

  const remoteFlag = booleanValue(descriptor.RemoteIndicator) ?? booleanValue(record(descriptor.UserArea)?.RemoteIndicator);
  const teleworkRaw = descriptor.TeleworkEligible ?? details.TeleworkEligible ?? record(descriptor.UserArea)?.TeleworkEligible;
  const teleworkEligible = booleanValue(teleworkRaw) ?? (typeof teleworkRaw === "string" && /^(?:y|yes|true)$/i.test(teleworkRaw.trim()));
  const appointment = fieldNames(descriptor.PositionOfferingType, 12);
  const schedules = fieldNames(descriptor.PositionSchedule, 12);
  const sectionValues = {
    jobSummary: sectionText(details.JobSummary),
    majorDuties: sectionText(details.MajorDuties),
    education: sectionText(details.Education),
    requirements: sectionText(details.Requirements),
    qualifications: sectionText(details.Qualifications),
    keyRequirements: sectionText(details.KeyRequirements, true),
    evaluations: sectionText(details.Evaluations),
    qualificationSummary: sectionText(details.QualificationSummary ?? descriptor.QualificationSummary),
    otherInformation: sectionText(details.OtherInformation),
    requiredDocuments: sectionText(details.RequiredDocuments),
    howToApply: sectionText(details.HowToApply),
    benefits: sectionText(details.Benefits),
  };
  const malformedSectionData = Object.values(sectionValues).some((value) => value.malformed);
  const explicitDescription = [
    sectionValues.jobSummary.text, sectionValues.majorDuties.text, sectionValues.education.text,
    sectionValues.requirements.text, sectionValues.qualifications.text, sectionValues.keyRequirements.text,
    sectionValues.evaluations.text, sectionValues.qualificationSummary.text,
  ].filter(Boolean);
  const whoMayApply = objectName(details.WhoMayApply ?? record(descriptor.UserArea)?.WhoMayApply ?? descriptor.WhoMayApply);
  const hiringPaths = uniqueStrings([
    ...fieldNames(details.HiringPath, 20), ...fieldNames(details.HiringPaths, 20), ...fieldNames(details.HiringPathCodes, 20),
  ]).slice(0, 20);
  const clearance = clean(details.SecurityClearance ?? descriptor.SecurityClearance, 180);
  const clearanceRequired = booleanValue(details.SecurityClearanceRequired ?? descriptor.SecurityClearanceRequired);
  const jobGrades = records(descriptor.JobGrade, 12).map((grade) => clean(grade.Code ?? grade.Name, 80)).filter(Boolean);
  const payPlan = uniqueStrings(jobGrades.map((grade) => grade.match(/^[A-Za-z]+/)?.[0] ?? "")).join(", ") || null;
  const lowGrade = clean(details.LowGrade ?? descriptor.LowGrade, 30) || null;
  const highGrade = clean(details.HighGrade ?? descriptor.HighGrade, 30) || null;
  const promotionPotential = clean(details.PromotionPotential ?? descriptor.PromotionPotential, 60) || null;
  const formatted = records(descriptor.PositionFormattedDescription, 20)
    .map((entry) => textField(entry.Content)).filter(Boolean);
  const descriptionSections = [
    section("Job summary", sectionValues.jobSummary.text || sectionValues.qualificationSummary.text),
    section("Major duties", sectionValues.majorDuties.text),
    section("Education", sectionValues.education.text),
    section("Requirements", sectionValues.requirements.text),
    section("Qualifications", sectionValues.qualifications.text),
    section("Key requirements", sectionValues.keyRequirements.text),
    section("Qualifications and evaluation", sectionValues.evaluations.text),
    section("Additional announcement information", sectionValues.otherInformation.text),
    section("Required documents", sectionValues.requiredDocuments.text),
    section("How to apply", sectionValues.howToApply.text),
    section("Benefits", sectionValues.benefits.text),
    section("Who may apply", whoMayApply),
    section("Hiring paths", hiringPaths.join("; ")),
    section("Security clearance", clearance || (clearanceRequired === true ? "Required; level not stated" : clearanceRequired === false ? "Not required" : "")),
    section("Appointment type", appointment.join("; ")),
    section("Work schedule", schedules.join("; ")),
    section("Pay plan and grade", [payPlan, lowGrade, highGrade].filter(Boolean).join(" · ")),
    section("Telework", teleworkEligible ? "Telework eligible; the announcement controls location and schedule." : ""),
    ...formatted.map((value) => value),
  ].filter(Boolean);
  const rawDescription = uniqueStrings(descriptionSections).join("\n\n");
  const truncated = rawDescription.length > MAX_SOURCE_TEXT || rawDescription.length > MAX_DESCRIPTION;
  const description = rawDescription.slice(0, Math.min(MAX_SOURCE_TEXT, MAX_DESCRIPTION));
  if (!description.trim()) return null;
  const hasDuties = Boolean(sectionValues.majorDuties.text);
  const hasQualificationSections = Boolean(sectionValues.education.text || sectionValues.requirements.text ||
    sectionValues.qualifications.text || sectionValues.keyRequirements.text || sectionValues.evaluations.text ||
    sectionValues.qualificationSummary.text);
  const hasEligibilityContext = Boolean(whoMayApply || hiringPaths.length || clearanceRequired !== null || clearance);
  const completenessAssessment = malformedSectionData ? "malformed_section_data"
    : truncated ? "truncated"
    : hasDuties && hasQualificationSections && hasEligibilityContext ? "substantive_complete"
    : hasEligibilityContext && !hasDuties && !hasQualificationSections ? "eligibility_only"
    : hasDuties && !hasQualificationSections ? "duties_without_qualifications"
    : hasQualificationSections && !hasDuties ? "qualifications_without_duties"
    : hasDuties && hasQualificationSections ? "substantive_sections_without_explicit_eligibility"
    : explicitDescription.length ? "summary_only" : "no_relevant_sections";
  const descriptionRemote = /\bremote\s+(?:position|work|role)\b/i.test(description);
  const descriptionHybrid = /\bhybrid\b/i.test(description);
  const descriptionOnsite = /\b(?:on[ -]?site|in[ -]?office|office[ -]based)\b/i.test(description);
  const workplaceMetadataConflict = remoteFlag === false && descriptionRemote ||
    remoteFlag === true && (descriptionHybrid || descriptionOnsite);
  const remote = remoteFlag === true || remoteFlag === null && descriptionRemote;
  const workplace: NormalizedJobRecord["workplace"] = workplaceMetadataConflict ? "unknown" : remote ? "remote"
    : descriptionHybrid ? "hybrid"
    : descriptionOnsite ? "onsite" : "unknown";
  // Physical announcement locations do not establish where remote work is
  // legally/geographically permitted. Only explicit remote-region language is
  // used for country eligibility; missing scope remains unknown after caching.
  const locationRestrictions = extractRemoteRegions(`${description}\n${locationNames.join("\n")}`).slice(0, 20);
  const eligibility = remote ? assessCountryEligibility(locationRestrictions.length ? locationRestrictions : undefined, null) : "unknown";
  const remuneration = records(descriptor.PositionRemuneration, 12);
  const salaryRanges = remuneration.map((entry) => ({
    minimum: numberOrNull(entry.MinimumRange), maximum: numberOrNull(entry.MaximumRange),
    currency: clean(entry.Currency ?? "USD", 12).toUpperCase() || "USD",
    period: clean(entry.Description ?? entry.RateIntervalCode, 80) || null,
  })).filter((entry) => entry.minimum !== null || entry.maximum !== null);
  const remunerationKinds = new Set(salaryRanges.map((entry) => `${entry.currency}:${normalizePayPeriod(entry.period)}`));
  const compatibleSalaryRanges = remunerationKinds.size <= 1 ? salaryRanges : [];
  const salaryMin = minNumber(compatibleSalaryRanges.map((entry) => entry.minimum));
  const salaryMax = maxNumber(compatibleSalaryRanges.map((entry) => entry.maximum));
  const salaryPeriod = compatibleSalaryRanges.length ? compatibleSalaryRanges[0].period : null;
  const remoteStateRestrictions = extractRemoteStateRestrictions(description);
  const publishedAt = validDate(descriptor.PublicationStartDate ?? descriptor.PositionStartDate);
  const metadata = boundedMetadata({
    provider: "usajobs",
    announcementNumber: clean(descriptor.PositionID, 200) || null,
    department: clean(descriptor.DepartmentName, 300) || null,
    agency: company,
    whoMayApply: whoMayApply || null,
    hiringPaths,
    securityClearanceRequired: clearanceRequired,
    securityClearance: clearance || null,
    payPlan,
    lowGrade,
    highGrade,
    jobGrades,
    promotionPotential,
    appointmentTypes: appointment,
    schedules,
    teleworkEligible,
    remoteIndicator: remoteFlag,
    workplaceMetadataConflict,
    workplaceArrangement: workplace === "hybrid" ? "hybrid" : remote ? "remote" : teleworkEligible ? "telework" : workplace,
    listingCountryCodes: locationRestrictions,
    remoteStateRestrictions,
    remoteStateRestrictionDetected: hasExplicitRemoteStateScope(description),
    applicationCloseDate,
    positionEndDate,
    salaryRanges,
    dutyStations,
    descriptionSectionsPresent: ["JobSummary", "MajorDuties", "Education", "Requirements", "Qualifications", "KeyRequirements", "Evaluations"]
      .filter((key) => sectionText(details[key], key === "KeyRequirements").text.length > 0),
    descriptionCompletenessAssessment: completenessAssessment,
    applicantEligibilityContextPresent: hasEligibilityContext,
  });
  const applyValues = Array.isArray(descriptor.ApplyURI) ? descriptor.ApplyURI : descriptor.ApplyURI ? [descriptor.ApplyURI] : [];
  const applicationUrl = applyValues.map(safeApplicationUrl).find((value): value is string => value !== null) ?? listingUrl;

  return {
    provider: "usajobs",
    providerJobId: id,
    sourceAttribution: "USAJOBS",
    title,
    company,
    location: remote ? `Remote · ${location}` : location,
    ...(coordinates ? { coordinates } : {}),
    dutyStations,
    locationAreas: locationNames,
    description,
    descriptionCompleteness: completenessAssessment === "substantive_complete" ? "full"
      : malformedSectionData || !rawDescription.trim() ? "unknown" : "excerpt",
    descriptionTruncated: truncated,
    originalUrl: listingUrl,
    applicationUrl,
    publishedAt,
    expiresAt: applicationCloseDate,
    salaryMin,
    salaryMax,
    salaryCurrency: salaryMin !== null || salaryMax !== null ? "USD" : null,
    salaryPeriod,
    salaryRanges,
    category: fieldNames(descriptor.JobCategory, 20).join(", ") || null,
    workplace,
    seniority: null,
    employmentType: uniqueStrings([...appointment, ...schedules]).join(", ") || null,
    geographicEligibility: locationRestrictions.join(", ") || null,
    geographicEligibilityStatus: remote ? eligibility : undefined,
    ...(locationRestrictions.length ? { locationRestrictions } : {}),
    providerMetadata: metadata,
  };
}

function applyGeographicEligibility(recordsToCheck: NormalizedJobRecord[], query: ProviderSearchQuery): NormalizedJobRecord[] {
  return recordsToCheck.flatMap((record) => {
    if (record.workplace !== "remote") return [record];
    const countryStatus = assessCountryEligibility(record.locationRestrictions, query.country);
    const stateRestrictions = Array.isArray(record.providerMetadata?.remoteStateRestrictions)
      ? record.providerMetadata.remoteStateRestrictions.filter((value): value is string => typeof value === "string") : [];
    const state = normalizeUSAJobsRegion(query.region);
    const stateStatus = stateRestrictions.length
      ? state ? stateRestrictions.some((value) => normalizeUSAJobsRegion(value) === state) ? "eligible" : "ineligible" : "unknown"
      : record.providerMetadata?.remoteStateRestrictionDetected === true ? "unknown" : "eligible";
    if (countryStatus === "ineligible" || stateStatus === "ineligible") return [];
    return [{ ...record, geographicEligibilityStatus: countryStatus === "unknown" || stateStatus === "unknown" ? "unknown" : "eligible" }];
  });
}

async function parseResponse(response: Response): Promise<SearchPayload | null> {
  let raw: string;
  try { raw = await response.text(); } catch { return null; }
  if (new TextEncoder().encode(raw).byteLength > MAX_RESPONSE_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed as SearchPayload : null;
  } catch { return null; }
}

function parseCachedRecords(value: unknown): NormalizedJobRecord[] {
  if (!Array.isArray(value) || value.length > MAX_PAGES_PER_QUERY * RESULTS_PER_PAGE) return [];
  return value.filter((item): item is NormalizedJobRecord => isRecord(item) && item.provider === "usajobs" &&
    typeof item.providerJobId === "string" && typeof item.title === "string" && typeof item.company === "string" &&
    typeof item.description === "string" && item.description.length <= MAX_DESCRIPTION &&
    item.sourceAttribution === "USAJOBS" && typeof item.originalUrl === "string" && safeListingUrl(item.originalUrl) !== null &&
    typeof item.applicationUrl === "string" && safeApplicationUrl(item.applicationUrl) !== null &&
    (item.descriptionCompleteness === "full" || item.descriptionCompleteness === "excerpt" || item.descriptionCompleteness === "unknown") &&
    (item.workplace === "remote" || item.workplace === "hybrid" || item.workplace === "onsite" || item.workplace === "unknown") &&
    (!item.providerMetadata || (isRecord(item.providerMetadata) && metadataBytes(item.providerMetadata) <= MAX_METADATA_BYTES)));
}

function boundedMetadata(value: Record<string, unknown>): Record<string, unknown> {
  const result = value;
  while (metadataBytes(result) > MAX_METADATA_BYTES) {
    const key = Object.keys(result).at(-1);
    if (!key) return { provider: "usajobs" };
    delete result[key];
  }
  return result;
}
function metadataBytes(value: Record<string, unknown>): number { return new TextEncoder().encode(JSON.stringify(value)).byteLength; }
function section(title: string, value: string): string { return value ? `${title}:\n${value}` : ""; }
function sectionText(value: unknown, allowArray = false): { text: string; malformed: boolean } {
  if (value === undefined || value === null || value === "") return { text: "", malformed: false };
  if (typeof value === "string") return { text: textField(value), malformed: false };
  if (!allowArray || !Array.isArray(value)) return { text: "", malformed: true };
  let malformed = false;
  const text = value.slice(0, 100).flatMap((entry) => {
    if (typeof entry === "string") return [textField(entry)].filter(Boolean);
    const item = record(entry);
    const candidate = item?.Content ?? item?.Text ?? item?.Description ?? item?.Name ?? item?.Value;
    if (typeof candidate !== "string") { malformed = true; return []; }
    return [textField(candidate)].filter(Boolean);
  }).join("\n");
  if (value.length > 100) malformed = true;
  return { text, malformed };
}
function textField(value: unknown): string {
  return typeof value === "string" ? htmlToPlainText(value.slice(0, MAX_SOURCE_TEXT)).slice(0, MAX_SOURCE_TEXT) : "";
}
function clean(value: unknown, limit: number): string { return textField(value).replace(/\s+/g, " ").trim().slice(0, limit); }
function objectName(value: unknown): string { return clean(record(value)?.Name ?? record(value)?.name ?? value, 500); }
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function records(value: unknown, limit: number): Record<string, unknown>[] {
  return Array.isArray(value) ? value.slice(0, limit).map(record).filter((item): item is Record<string, unknown> => item !== null) : [];
}
function fieldNames(value: unknown, limit: number): string[] {
  if (typeof value === "string") return uniqueStrings([value]).slice(0, limit);
  if (!Array.isArray(value)) return [];
  return uniqueStrings(value.slice(0, limit).flatMap((entry) => {
    if (typeof entry === "string") return [entry];
    const item = record(entry);
    return item ? [clean(item.Name ?? item.Description ?? item.Code, 120)].filter(Boolean) : [];
  })).slice(0, limit);
}
function uniqueStrings(values: string[]): string[] { return [...new Set(values.map((value) => value.trim()).filter(Boolean))]; }
function booleanValue(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && /^(?:true|false|y|n|yes|no)$/i.test(value.trim())) return /^(?:true|y|yes)$/i.test(value.trim());
  return null;
}
function validDate(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const timestamp = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}
/** Parse only an unambiguous USAJOBS deadline. Date-only and zone-less values
 * have no provider timezone and are treated as unverifiable rather than
 * allowing an arbitrary runtime timezone to keep a closed listing active. */
function validUSAJobsDeadline(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const input = value.trim();
  if (!input) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return null;
  const match = input.match(/^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/i);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return null;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day < 1 || day > monthDays[month - 1]!) return null;
  const timestamp = Date.parse(input);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}
function minNumber(values: unknown[]): number | null {
  const numbers = values.filter((value) => value !== null && value !== undefined && value !== "").map(Number)
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= 10_000_000);
  return numbers.length ? Math.min(...numbers) : null;
}
function maxNumber(values: unknown[]): number | null {
  const numbers = values.filter((value) => value !== null && value !== undefined && value !== "").map(Number)
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= 10_000_000);
  return numbers.length ? Math.max(...numbers) : null;
}
function coordinatesFor(item: Record<string, unknown>): { latitude: number; longitude: number } | undefined {
  const latitude = Number(item.Latitude);
  const longitude = Number(item.Longitude);
  return Number.isFinite(latitude) && Number.isFinite(longitude) && latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180
    ? { latitude, longitude } : undefined;
}
const usStates: Record<string, string> = {
  alabama:"AL", alaska:"AK", arizona:"AZ", arkansas:"AR", california:"CA", colorado:"CO", connecticut:"CT", delaware:"DE", florida:"FL", georgia:"GA", hawaii:"HI", idaho:"ID", illinois:"IL", indiana:"IN", iowa:"IA", kansas:"KS", kentucky:"KY", louisiana:"LA", maine:"ME", maryland:"MD", massachusetts:"MA", michigan:"MI", minnesota:"MN", mississippi:"MS", missouri:"MO", montana:"MT", nebraska:"NE", nevada:"NV", "new hampshire":"NH", "new jersey":"NJ", "new mexico":"NM", "new york":"NY", "north carolina":"NC", "north dakota":"ND", ohio:"OH", oklahoma:"OK", oregon:"OR", pennsylvania:"PA", "rhode island":"RI", "south carolina":"SC", "south dakota":"SD", tennessee:"TN", texas:"TX", utah:"UT", vermont:"VT", virginia:"VA", washington:"WA", "west virginia":"WV", wisconsin:"WI", wyoming:"WY", "district of columbia":"DC",
};
export function normalizeUSAJobsRegion(value?: string | null): string | null {
  if (!value) return null;
  const token = value.trim().toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ");
  if (/^[a-z]{2}$/.test(token)) return Object.values(usStates).includes(token.toUpperCase()) ? token.toUpperCase() : null;
  return usStates[token] ?? null;
}
function remoteStateSentences(description: string): string[] {
  return description.split(/[\n.!?;]+/).filter((sentence) => /\bremote\b/i.test(sentence) &&
    /\b(?:resid(?:e|es|ing)|residents?|live|located|based|work from|within|only|limited to|eligible in|available in|must be in|state restrictions?)\b/i.test(sentence));
}
function hasExplicitRemoteStateScope(description: string): boolean { return remoteStateSentences(description).length > 0; }
function extractRemoteStateRestrictions(description: string): string[] {
  const states = new Set<string>();
  for (const sentence of remoteStateSentences(description)) {
    for (const [name, code] of Object.entries(usStates)) {
      const pattern = new RegExp(`\\b${name.replaceAll(" ", "\\s+")}\\b`, name.length > 2 ? "i" : "");
      if (pattern.test(sentence)) states.add(code);
    }
    for (const code of Object.values(usStates)) if (new RegExp(`\\b${code}\\b`).test(sentence)) states.add(code);
  }
  return [...states];
}
function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 10_000_000 ? number : null;
}
function normalizePayPeriod(value: string | null): string { return (value ?? "unspecified").toLowerCase().replace(/[^a-z]/g, ""); }
function extractRemoteRegions(description: string): string[] {
  const matches = [...description.matchAll(/\b(?:remote work|remote position|remote eligible)\b[^.\n]{0,100}\b(?:from|within|in)\s+(the\s+)?(United States|U\.S\.|USA|Canada|United Kingdom|Australia)\b/gi)];
  return uniqueStrings(matches.map((match) => (match[2] ?? "").replace(/\bU\.S\.\b/i, "United States")));
}
function safeListingUrl(value: unknown): string | null {
  const url = safeHttpsUrl(value);
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "usajobs.gov" || host.endsWith(".usajobs.gov") ? url : null;
  } catch { return null; }
}
function safeApplicationUrl(value: unknown): string | null { return safeHttpsUrl(value); }
function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim() || value.length > 2_000 || value !== value.trim() || [...value].some((char) => char.charCodeAt(0) < 32)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? value : null;
  } catch { return null; }
}
function isExpired(record: NormalizedJobRecord, now: number): boolean {
  if (!record.expiresAt) return true;
  const normalizedDeadline = validUSAJobsDeadline(record.expiresAt);
  if (!normalizedDeadline) return true;
  const authoritativeDeadline = validUSAJobsDeadline(record.providerMetadata?.applicationCloseDate);
  return !authoritativeDeadline || Date.parse(authoritativeDeadline) !== Date.parse(normalizedDeadline) ||
    Date.parse(normalizedDeadline) <= now;
}
function dedupeRecords(recordsToDedupe: NormalizedJobRecord[]): NormalizedJobRecord[] {
  return [...new Map(recordsToDedupe.map((record) => [record.providerJobId, record])).values()];
}
function parseBoundedInteger(value: unknown, minimum: number, maximum: number): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(number) && number >= minimum && number <= maximum ? number : null;
}
function matchesTitle(query: string, title: string): boolean {
  const words = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const wanted = words(query);
  const offered = words(title);
  return wanted.length > 0 && (wanted.every((word) => offered.includes(word)) ||
    (wanted.includes("software") && /software developer|application developer/i.test(title)) ||
    ((wanted.includes("ai") || wanted.includes("machine")) && /machine learning|\bml\b/i.test(title)));
}
function isBlockReason(value: unknown): value is "disabled" | "permission_required" | "rate_limited" | "budget_exhausted" {
  return value === "disabled" || value === "permission_required" || value === "rate_limited" || value === "budget_exhausted";
}
function finiteNonnegative(value: unknown): number { return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0; }
function validUuid(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : null;
}
function retryAfterSeconds(value: string | null): number {
  if (!value) return 60;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(value) - Date.now();
  return Math.min(3_600, Math.max(1, Math.ceil(ms / 1_000)));
}
async function reserve(budget: ProviderBudget, provider: JobProviderId): Promise<ProviderBudgetDecision> {
  try { return await budget.reserve(provider); }
  catch { throw new JobProviderError(provider, "unavailable"); }
}
async function release(budget: ProviderBudget, provider: JobProviderId, key: string, lease: string): Promise<void> {
  try { await budget.releaseSnapshot?.(provider, key, lease); } catch { /* Lease expires automatically. */ }
}
async function cacheKey(query: ProviderSearchQuery): Promise<string> {
  const value = JSON.stringify({ provider: "usajobs", schema: CACHE_VERSION,
    title: query.title.trim().toLowerCase(), location: query.location.trim().toLowerCase(),
    radiusMiles: query.radiusMiles ?? null, workplaceScope: query.workplaceScope ?? null, pageSize: RESULTS_PER_PAGE });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
