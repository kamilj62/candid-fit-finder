import { describe, expect, it, vi } from "vitest";
import { USAJobsProvider, normalizeUSAJobsListing } from "../supabase/functions/search-jobs/providers/usajobs";
import type { NormalizedJobRecord, ProviderBudget, ProviderSearchQuery } from "../supabase/functions/search-jobs/providers/types";

const future = () => new Date(Date.now() + 7 * 86400000).toISOString();
const listing = {
  MatchedObjectId: 90001,
  MatchedObjectDescriptor: {
    PositionID: "SYNTHETIC-2210-01",
    PositionTitle: "IT Specialist (Software Engineer)",
    PositionURI: "https://www.usajobs.gov/GetJob/ViewDetails/90001",
    ApplyURI: ["https://www.usajobs.gov/GetJob/ViewDetails/90001?PostingChannelID=RESTAPI"],
    OrganizationName: "Synthetic Federal Agency",
    DepartmentName: "Synthetic Department",
    PositionLocationDisplay: "Los Angeles, California",
    PositionLocation: [{ LocationName: "Los Angeles, California", CountryCode: "United States", Latitude: 34.05, Longitude: -118.24 }],
    JobCategory: [{ Name: "Information Technology", Code: "2210" }],
    JobGrade: [{ Code: "GS" }],
    PositionSchedule: [{ Name: "Full Time", Code: "1" }],
    PositionOfferingType: [{ Name: "Permanent", Code: "15317" }],
    PositionRemuneration: [{ MinimumRange: "80000", MaximumRange: "110000", RateIntervalCode: "PA", Description: "Per Year" }],
    PositionStartDate: "2026-12-01T00:00:00Z",
    PositionEndDate: future(),
    ApplicationCloseDate: future(),
    RemoteIndicator: false,
    QualificationSummary: "Bachelor degree or equivalent experience.",
    UserArea: { Details: {
      JobSummary: "Build and maintain public digital services.",
      MajorDuties: "Design, implement, test, and support software services.",
      Education: "A qualifying degree in computer science or related field may be used.",
      Requirements: "One year of specialized experience may be required.",
      Evaluations: "Applicants are evaluated on stated qualifications.",
      WhoMayApply: { Name: "The Public", Code: "15514" },
      HiringPaths: [{ Name: "The Public" }],
      LowGrade: "07", HighGrade: "09", PromotionPotential: "12",
      TeleworkEligible: "Y", SecurityClearanceRequired: false,
    } },
  },
};

function payload(records: unknown[] = [listing], pageCount = "1") {
  return { SearchResult: { SearchResultCount: records.length, SearchResultCountAll: records.length, SearchResultItems: records,
    UserArea: { NumberOfPages: pageCount } } };
}
function listingWithId(id: number) {
  return { ...listing, MatchedObjectId: id, MatchedObjectDescriptor: {
    ...listing.MatchedObjectDescriptor,
    PositionID: `SYNTHETIC-${id}`,
    PositionURI: `https://www.usajobs.gov/GetJob/ViewDetails/${id}`,
    ApplyURI: [`https://www.usajobs.gov/GetJob/ViewDetails/${id}?PostingChannelID=RESTAPI`],
  } };
}
function budget(overrides: Partial<ProviderBudget> = {}, claim: unknown = {
  allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000013", records: [],
}) {
  const claimSnapshot = vi.fn().mockResolvedValue(claim);
  return {
    reserve: vi.fn(async () => ({ allowed: true as const })),
    cooldown: vi.fn(async () => undefined),
    claimSnapshot,
    completeSnapshot: vi.fn(async (_provider: JobProviderId, _key: string, _records: NormalizedJobRecord[], _lease: string) => undefined),
    releaseSnapshot: vi.fn(async () => undefined),
    ...overrides,
  } satisfies ProviderBudget;
}
const query = (patch: Partial<ProviderSearchQuery> = {}): ProviderSearchQuery => ({
  title: "Software Engineer", location: "Los Angeles, CA", workplaceScope: "nearby", radiusMiles: 25, ...patch,
});

describe("USAJOBS provider adapter", () => {
  it("normalizes full official listing fields and preserves attribution and exact apply URL", () => {
    const normalized = normalizeUSAJobsListing(listing);
    expect(normalized).toMatchObject({
      provider: "usajobs", providerJobId: "90001", sourceAttribution: "USAJOBS",
      originalUrl: listing.MatchedObjectDescriptor.PositionURI,
      applicationUrl: listing.MatchedObjectDescriptor.ApplyURI[0],
      descriptionCompleteness: "full", workplace: "unknown", salaryCurrency: "USD", salaryPeriod: "Per Year",
      providerMetadata: { provider: "usajobs", whoMayApply: "The Public", hiringPaths: ["The Public"],
        lowGrade: "07", highGrade: "09", jobGrades: ["GS"], teleworkEligible: true, workplaceArrangement: "telework" },
    });
    expect(normalized?.description).toContain("Major duties:");
    expect(normalized?.description).toContain("Education:");
    expect(normalized?.description).toContain("Requirements:");
    expect(normalized?.coordinates).toEqual({ latitude: 34.05, longitude: -118.24 });
  });

  it("keeps remote, telework, hybrid, onsite and unknown distinct without inferring onsite from a location", () => {
    expect(normalizeUSAJobsListing(listing)?.providerMetadata?.workplaceArrangement).toBe("telework");
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: { ...listing.MatchedObjectDescriptor, RemoteIndicator: true } })?.workplace).toBe("remote");
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: { ...listing.MatchedObjectDescriptor,
      RemoteIndicator: null, UserArea: { Details: { JobSummary: "Hybrid schedule is available." } } } })?.workplace).toBe("hybrid");
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: { ...listing.MatchedObjectDescriptor,
      RemoteIndicator: null, UserArea: { Details: { JobSummary: "Work onsite in the office." } } } })?.workplace).toBe("onsite");
    const disagreement = normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: { ...listing.MatchedObjectDescriptor,
      RemoteIndicator: false, UserArea: { Details: { JobSummary: "Remote position is described in the announcement." } } } });
    expect(disagreement?.workplace).toBe("unknown");
    expect(disagreement?.providerMetadata).toMatchObject({ remoteIndicator: false, workplaceMetadataConflict: true });
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: { ...listing.MatchedObjectDescriptor,
      RemoteIndicator: null, UserArea: { Details: {} } } })?.workplace).toBe("unknown");
  });

  it("rejects malformed and unsafe listings and filters relative expired announcements", () => {
    expect(normalizeUSAJobsListing({ MatchedObjectId: 1 })).toBeNull();
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: { ...listing.MatchedObjectDescriptor, PositionURI: "javascript:alert(1)" } })).toBeNull();
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: { ...listing.MatchedObjectDescriptor, ApplyURI: ["https://user:pass@example.test/apply"] } })?.applicationUrl)
      .toBe(listing.MatchedObjectDescriptor.PositionURI);
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: { ...listing.MatchedObjectDescriptor,
      ApplicationCloseDate: new Date(Date.now() - 86400000).toISOString() } })).toBeNull();
  });

  it("uses only ApplicationCloseDate as the deadline and keeps PositionEndDate separately", () => {
    const descriptor = listing.MatchedObjectDescriptor;
    const normalized = normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...descriptor,
      ApplicationCloseDate: "2027-02-01T00:00:00Z",
      PositionEndDate: "2027-01-10T00:00:00Z",
    } });
    expect(normalized?.expiresAt).toBe("2027-02-01T00:00:00.000Z");
    expect(normalized?.providerMetadata).toMatchObject({
      applicationCloseDate: "2027-02-01T00:00:00.000Z",
      positionEndDate: "2027-01-10T00:00:00.000Z",
    });
    const malformedClose = normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...descriptor, ApplicationCloseDate: "not-a-date", PositionEndDate: "2027-02-01T00:00:00Z",
    } });
    expect(malformedClose).toBeNull();
  });

  it("rejects missing, malformed, impossible-calendar, date-only, and zone-less application deadlines", () => {
    const descriptor = listing.MatchedObjectDescriptor;
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...descriptor, ApplicationCloseDate: undefined, PositionEndDate: undefined,
    } })).toBeNull();
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...descriptor, ApplicationCloseDate: "not-a-date", PositionEndDate: "also-not-a-date",
    } })).toBeNull();
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...descriptor, ApplicationCloseDate: "2027-02-30T23:59:00Z", PositionEndDate: undefined,
    } })).toBeNull();
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...descriptor, ApplicationCloseDate: "2027-02-01", PositionEndDate: undefined,
    } })).toBeNull();
    expect(normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...descriptor, ApplicationCloseDate: "2027-02-01T00:00:00", PositionEndDate: undefined,
    } })).toBeNull();
    const fallbackDate = future();
    const malformedClose = normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...descriptor, ApplicationCloseDate: "not-a-date", PositionEndDate: fallbackDate,
    } });
    expect(malformedClose).toBeNull();
    const expired = normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...descriptor, ApplicationCloseDate: new Date(Date.now() - 60_000).toISOString(), PositionEndDate: future(),
    } });
    expect(expired).toBeNull();
  });

  it("classifies summary-only, duties-only, qualification-only, eligibility-only, complete and malformed descriptions conservatively", () => {
    const base = listing.MatchedObjectDescriptor;
    const normalizeDetails = (details: Record<string, unknown>) => normalizeUSAJobsListing({
      ...listing, MatchedObjectDescriptor: { ...base, QualificationSummary: undefined, UserArea: { Details: details } },
    });
    const summary = normalizeDetails({ JobSummary: "A concise role summary." });
    expect(summary).toMatchObject({ descriptionCompleteness: "excerpt", providerMetadata: { descriptionCompletenessAssessment: "summary_only" } });
    const duties = normalizeDetails({ JobSummary: "Summary.", MajorDuties: "Perform engineering duties.", WhoMayApply: { Name: "Public" } });
    expect(duties).toMatchObject({ descriptionCompleteness: "excerpt", providerMetadata: { descriptionCompletenessAssessment: "duties_without_qualifications" } });
    const qualifications = normalizeDetails({ Education: "A degree is required.", HiringPaths: [{ Name: "Public" }] });
    expect(qualifications).toMatchObject({ descriptionCompleteness: "excerpt", providerMetadata: { descriptionCompletenessAssessment: "qualifications_without_duties" } });
    const eligibilityOnly = normalizeDetails({ WhoMayApply: { Name: "United States Citizens" }, HiringPaths: [{ Name: "Public" }] });
    expect(eligibilityOnly).toMatchObject({ descriptionCompleteness: "excerpt", providerMetadata: { descriptionCompletenessAssessment: "eligibility_only" } });
    const complete = normalizeDetails({
      MajorDuties: "Design and support systems.", Education: "A degree or equivalent experience.",
      KeyRequirements: ["Citizenship requirements are in the announcement."],
      WhoMayApply: { Name: "United States Citizens" }, HiringPaths: [{ Name: "Public" }],
    });
    expect(complete).toMatchObject({ descriptionCompleteness: "full", providerMetadata: {
      descriptionCompletenessAssessment: "substantive_complete", applicantEligibilityContextPresent: true,
    } });
    expect(complete?.description).toContain("Key requirements:\nCitizenship requirements are in the announcement.");
    const malformed = normalizeDetails({ MajorDuties: "Duties are present.", Education: { unexpected: true } });
    expect(malformed).toMatchObject({ descriptionCompleteness: "unknown", providerMetadata: { descriptionCompletenessAssessment: "malformed_section_data" } });
  });

  it("preserves each duty station and does not combine incompatible salary periods", () => {
    const normalized = normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...listing.MatchedObjectDescriptor,
      PositionLocation: [
        { LocationName: "Los Angeles, California", Latitude: 34.05, Longitude: -118.24 },
        { LocationName: "Washington, DC", Latitude: 38.9, Longitude: -77.03 },
        { LocationName: "Unknown station" },
      ],
      PositionRemuneration: [
        { MinimumRange: "80000", MaximumRange: "110000", Currency: "USD", RateIntervalCode: "PA", Description: "Per Year" },
        { MinimumRange: "50", MaximumRange: "70", Currency: "USD", RateIntervalCode: "PH", Description: "Per Hour" },
      ],
    } });
    expect(normalized?.dutyStations).toEqual([
      { name: "Los Angeles, California", coordinates: { latitude: 34.05, longitude: -118.24 } },
      { name: "Washington, DC", coordinates: { latitude: 38.9, longitude: -77.03 } },
      { name: "Unknown station" },
    ]);
    expect(normalized?.salaryRanges).toEqual([
      { minimum: 80000, maximum: 110000, currency: "USD", period: "Per Year" },
      { minimum: 50, maximum: 70, currency: "USD", period: "Per Hour" },
    ]);
    expect(normalized?.salaryMin).toBeNull();
    expect(normalized?.salaryMax).toBeNull();
  });

  it("filters expired records from fresh and stale shared cache reads", async () => {
    const open = normalizeUSAJobsListing(listing);
    const closed = normalizeUSAJobsListing({ ...listing, MatchedObjectId: 90002, MatchedObjectDescriptor: {
      ...listing.MatchedObjectDescriptor,
      PositionID: "SYNTHETIC-CLOSED",
      PositionURI: "https://www.usajobs.gov/GetJob/ViewDetails/90002",
      ApplicationCloseDate: new Date(Date.now() - 60_000).toISOString(),
    } });
    const fetcher = vi.fn<typeof fetch>();
    for (const action of ["fresh", "stale"] as const) {
      const cached = budget({}, { allowed: true, action, records: [open, closed] });
      const result = await new USAJobsProvider("key", "integration@example.test", fetcher).search(query(), cached);
      expect(result.map((record) => record.providerJobId)).toEqual(["90001"]);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("filters legacy cached records without verifiable deadlines on every cache read", async () => {
    const cachedWithoutDeadline = { ...normalizeUSAJobsListing(listing)!, expiresAt: null };
    const cachedWithDateOnlyDeadline = { ...normalizeUSAJobsListing(listing)!, expiresAt: "2027-02-01" };
    const cachedWithPositionEndFallback = { ...normalizeUSAJobsListing(listing)!,
      providerMetadata: { ...normalizeUSAJobsListing(listing)!.providerMetadata,
        applicationCloseDate: undefined, expirationDateFallback: "position_end_date" } };
    const fetcher = vi.fn<typeof fetch>();
    for (const action of ["fresh", "stale"] as const) {
      const cached = budget({}, { allowed: true, action, records: [cachedWithoutDeadline, cachedWithDateOnlyDeadline, cachedWithPositionEndFallback] });
      const result = await new USAJobsProvider("key", "integration@example.test", fetcher).search(query(), cached);
      expect(result).toEqual([]);
      expect(fetcher).not.toHaveBeenCalled();
    }
  });

  it("requires persisted applicationCloseDate to match the cache expiry", async () => {
    const normalized = normalizeUSAJobsListing(listing)!;
    const cachedWithMismatchedCloseDate = { ...normalized,
      providerMetadata: { ...normalized.providerMetadata, applicationCloseDate: new Date(Date.now() + 2 * 86_400_000).toISOString() } };
    const fetcher = vi.fn<typeof fetch>();
    const cached = budget({}, { allowed: true, action: "fresh", records: [cachedWithMismatchedCloseDate] });
    await expect(new USAJobsProvider("key", "integration@example.test", fetcher).search(query(), cached)).resolves.toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("enforces explicit state-level remote eligibility and keeps uncertain scope unresolved", async () => {
    const remoteBase = { ...listing.MatchedObjectDescriptor, RemoteIndicator: true, PositionLocation: [] };
    const restricted = normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...remoteBase, UserArea: { Details: { JobSummary: "Remote employees must reside in California." } },
    } });
    const unknown = normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...remoteBase, UserArea: { Details: { JobSummary: "Remote employees must reside in one approved state." } },
    } });
    const provider = new USAJobsProvider("key", "integration@example.test", vi.fn<typeof fetch>());
    const cache = (record: NormalizedJobRecord) => budget({}, { allowed: true, action: "fresh", records: [record] });
    await expect(provider.search(query({ workplaceScope: "remote", country: "US", region: "California" }), cache(restricted))).resolves.toHaveLength(1);
    await expect(provider.search(query({ workplaceScope: "remote", country: "US", region: "New York" }), cache(restricted))).resolves.toHaveLength(0);
    const unresolved = await provider.search(query({ workplaceScope: "remote", country: "US", region: "California" }), cache(unknown));
    expect(unresolved[0]?.geographicEligibilityStatus).toBe("unknown");
  });

  it("sends server-only authentication, Fields=Full, preserves all hiring paths, and applies remote/nearby filters", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(payload()));
    const provider = new USAJobsProvider("synthetic-api-key", "integration@example.test", fetcher);
    const nearbyBudget = budget();
    await provider.search(query(), nearbyBudget);
    await provider.search(query({ workplaceScope: "remote", location: "remote" }), budget());
    expect(fetcher).toHaveBeenCalledTimes(2);
    const firstUrl = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(firstUrl.hostname).toBe("data.usajobs.gov");
    expect(firstUrl.searchParams.get("Fields")).toBe("Full");
    expect(firstUrl.searchParams.has("WhoMayApply")).toBe(false);
    expect(firstUrl.searchParams.get("PositionTitle")).toBe("Software Engineer");
    expect(firstUrl.searchParams.get("LocationName")).toBe("Los Angeles, CA");
    expect(firstUrl.searchParams.get("Radius")).toBe("25");
    expect(firstUrl.searchParams.get("RemoteIndicator")).toBe("False");
    const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    expect(headers.get("Authorization-Key")).toBe("synthetic-api-key");
    expect(headers.get("User-Agent")).toBe("integration@example.test");
    const remoteUrl = new URL(String(fetcher.mock.calls[1]?.[0]));
    expect(remoteUrl.searchParams.get("RemoteIndicator")).toBe("True");
    expect(remoteUrl.searchParams.has("LocationName")).toBe(false);
  });

  it("uses shared snapshot leases and applies candidate-country filtering after cache reuse", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload()));
    const provider = new USAJobsProvider("key", "integration@example.test", fetcher);
    const shared = budget();
    await provider.search(query({ workplaceScope: "remote", country: "US" }), shared);
    expect(shared.claimSnapshot).toHaveBeenCalledWith("usajobs", expect.stringMatching(/^[a-f0-9]{64}$/));
    expect(shared.reserve).toHaveBeenCalledTimes(1);
    expect(shared.completeSnapshot).toHaveBeenCalledWith("usajobs", expect.any(String), expect.any(Array), expect.any(String));
    const cachedRecord = normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: { ...listing.MatchedObjectDescriptor,
      RemoteIndicator: true, PositionLocation: [{ CountryCode: "United States" }],
      UserArea: { Details: { JobSummary: "Remote position from United States." } } } });
    const cached = budget({}, { allowed: true, action: "fresh", records: [cachedRecord] });
    await expect(provider.search(query({ workplaceScope: "remote", country: "CA" }), cached)).resolves.toEqual([]);
    expect(cached.reserve).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not treat a remote listing's physical location as proof of country eligibility after caching", async () => {
    const remote = normalizeUSAJobsListing({ ...listing, MatchedObjectDescriptor: {
      ...listing.MatchedObjectDescriptor, RemoteIndicator: true,
      PositionLocation: [{ LocationName: "Washington, DC", CountryCode: "United States" }],
      UserArea: { Details: { JobSummary: "Remote role. Country eligibility not stated." } },
    } });
    expect(remote?.locationAreas).toContain("Washington, DC");
    expect(remote?.locationRestrictions).toBeUndefined();
    expect(remote?.geographicEligibilityStatus).toBe("unknown");
    const quota = budget({}, { allowed: true, action: "fresh", records: [remote] });
    const result = await new USAJobsProvider("key", "integration@example.test", vi.fn<typeof fetch>())
      .search(query({ workplaceScope: "remote", country: "CA" }), quota);
    expect(result[0]?.geographicEligibilityStatus).toBe("unknown");
  });

  it("paginates within shared budget and stops at its bounded page ceiling", async () => {
    const second = { ...listing, MatchedObjectId: 90002, MatchedObjectDescriptor: { ...listing.MatchedObjectDescriptor,
      PositionURI: "https://www.usajobs.gov/GetJob/ViewDetails/90002", ApplyURI: ["https://www.usajobs.gov/GetJob/ViewDetails/90002?PostingChannelID=RESTAPI"] } };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(payload([listing], "3")))
      .mockResolvedValueOnce(Response.json(payload([second], "3")));
    const quota = budget();
    const result = await new USAJobsProvider("key", "integration@example.test", fetcher).search(query(), quota);
    expect(result.map((item) => item.providerJobId)).toEqual(["90001", "90002"]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(quota.reserve).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get("Page")).toBe("2");
  });

  it("keeps two realistic full pages under the 100-record RPC limit, deduplicates across pages, and marks 150 upstream results partial", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => listingWithId(91000 + index));
    const secondPage = [
      ...Array.from({ length: 5 }, (_, index) => listingWithId(91045 + index)),
      ...Array.from({ length: 45 }, (_, index) => listingWithId(91050 + index)),
    ];
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ SearchResult: { ...payload(firstPage, "3").SearchResult, SearchResultCountAll: 150 } }))
      .mockResolvedValueOnce(Response.json({ SearchResult: { ...payload(secondPage, "3").SearchResult, SearchResultCountAll: 150 } }));
    const quota = budget();
    const provider = new USAJobsProvider("key", "integration@example.test", fetcher);
    const result = await provider.search(query(), quota);
    expect(result).toHaveLength(95);
    expect(result.slice(0, 2).map((item) => item.providerJobId)).toEqual(["91000", "91001"]);
    expect(result.slice(-2).map((item) => item.providerJobId)).toEqual(["91093", "91094"]);
    expect(new Set(result.map((item) => item.providerJobId)).size).toBe(95);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(quota.reserve).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetcher.mock.calls[0]?.[0])).searchParams.get("ResultsPerPage")).toBe("50");
    expect(new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get("ResultsPerPage")).toBe("50");
    // The cache stores records but no coverage marker. Do not cache a partial
    // first-100 snapshot as if it represented the full upstream result set.
    expect(quota.completeSnapshot).not.toHaveBeenCalled();
    expect(quota.releaseSnapshot).toHaveBeenCalledOnce();
    expect(provider.diagnostics()).toMatchObject({ providerRequests: 2, partialQueries: 1 });
  });

  it("does not cache a first page as exhaustive when pagination metadata is missing", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ SearchResult: {
      SearchResultItems: [listing], UserArea: {},
    } }));
    const quota = budget();
    const provider = new USAJobsProvider("key", "integration@example.test", fetcher);
    const result = await provider.search(query(), quota);
    expect(result).toHaveLength(1);
    expect(quota.completeSnapshot).not.toHaveBeenCalled();
    expect(quota.releaseSnapshot).toHaveBeenCalledOnce();
    expect(provider.diagnostics()).toMatchObject({ providerRequests: 1, partialQueries: 1 });
  });

  it("reuses cached snapshots without an external request or budget reservation", async () => {
    const normalized = normalizeUSAJobsListing(listing);
    const fetcher = vi.fn<typeof fetch>();
    const quota = budget({}, { allowed: true, action: "fresh", records: [normalized] });
    const result = await new USAJobsProvider("key", "integration@example.test", fetcher).search(query(), quota);
    expect(result).toHaveLength(1);
    expect(fetcher).not.toHaveBeenCalled();
    expect(quota.reserve).not.toHaveBeenCalled();
  });

  it("honors provider rate-limit cooldown and returns no credential diagnostics", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 429, headers: { "Retry-After": "17" } }));
    const quota = budget();
    const provider = new USAJobsProvider("private-key-fixture", "private-email@example.test", fetcher);
    await expect(provider.search(query(), quota)).rejects.toMatchObject({ reason: "rate_limited", retryAfterSeconds: 17 });
    expect(quota.cooldown).toHaveBeenCalledWith("usajobs", 17);
    expect(provider.diagnostics()).not.toHaveProperty("apiKey");
  });
});
