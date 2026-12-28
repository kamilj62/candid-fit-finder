import { describe, expect, it, vi } from "vitest";
import { HimalayasProvider, normalizeHimalayasListing } from "../supabase/functions/search-jobs/providers/himalayas";
import type { JobProviderId, NormalizedJobRecord, ProviderBudget, ProviderSearchQuery } from "../supabase/functions/search-jobs/providers/types";

const makeListing = (patch: Record<string, unknown> = {}) => ({
  guid: "https://himalayas.app/companies/example/jobs/synthetic-engineer",
  title: "Junior Software Engineer",
  companyName: "Example Systems",
  description: "<h2>Responsibilities</h2><ul><li>Build secure software</li></ul>",
  applicationLink: "https://jobs.example.test/engineer?source=himalayas",
  pubDate: 1_798_000_000,
  expiryDate: 1_830_000_000,
  minSalary: 80000,
  maxSalary: 110000,
  currency: "USD",
  salaryPeriod: "annual",
  seniority: ["Junior"],
  employmentType: "Full-time",
  locationRestrictions: ["United States"],
  categories: ["Engineering"],
  ...patch,
});

const query = (patch: Partial<ProviderSearchQuery> = {}): ProviderSearchQuery => ({
  title: "Software Engineer", location: "remote", country: "US", experienceLevel: "entry", ...patch,
});

function makeBudget(
  claim: unknown = { allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000012", records: [] },
  overrides: Partial<ProviderBudget> = {},
) {
  return {
    reserve: vi.fn(async () => ({ allowed: true as const })),
    cooldown: vi.fn(async () => undefined),
    claimSnapshot: vi.fn(async () => claim),
    completeSnapshot: vi.fn(async (_provider: JobProviderId, _key: string, _records: NormalizedJobRecord[], _lease: string, _closed: string[] = []) => undefined),
    releaseSnapshot: vi.fn(async () => undefined),
    ...overrides,
  } satisfies ProviderBudget;
}

describe("Himalayas provider adapter", () => {
  it("preserves complete provider fields and exact employer ATS application URL", () => {
    const result = normalizeHimalayasListing(makeListing(), "US", "2026-12-27T00:00:00Z");
    expect(result).toMatchObject({
      provider: "himalayas", sourceAttribution: "Himalayas", title: "Junior Software Engineer",
      workplace: "remote", geographicEligibility: "United States", geographicEligibilityStatus: "eligible",
      applicationUrl: "https://jobs.example.test/engineer?source=himalayas",
      salaryMin: 80000, salaryMax: 110000, salaryCurrency: "USD", salaryPeriod: "annual",
      seniority: "Junior", employmentType: "Full-time", expiresAt: new Date(1_830_000_000 * 1000).toISOString(),
      descriptionCompleteness: "full",
    });
    expect(result?.description).toContain("Build secure software");
    expect(result?.description).not.toMatch(/<\/?(?:h2|ul|li)>/i);
  });

  it("keeps missing salary period unknown and rejects missing expiry or unsafe apply destinations", () => {
    expect(normalizeHimalayasListing(makeListing({ salaryPeriod: undefined }))?.salaryPeriod).toBeNull();
    expect(normalizeHimalayasListing(makeListing({ expiryDate: undefined }))).toBeNull();
    expect(normalizeHimalayasListing(makeListing({ applicationLink: "javascript:alert(1)" }))).toBeNull();
    expect(normalizeHimalayasListing(makeListing({ applicationLink: "https://user:pass@jobs.example.test/" }))).toBeNull();
  });

  it("applies candidate-specific country restrictions without assuming a US candidate", () => {
    expect(normalizeHimalayasListing(makeListing({ locationRestrictions: ["Canada"] }), "US")).toBeNull();
    expect(normalizeHimalayasListing(makeListing({ locationRestrictions: ["Canada"] }), "CA")?.geographicEligibilityStatus).toBe("eligible");
    expect(normalizeHimalayasListing(makeListing({ locationRestrictions: ["United States"] }), null)?.geographicEligibilityStatus).toBe("unknown");
    expect(normalizeHimalayasListing(makeListing({ locationRestrictions: ["United States"] }), null)?.location)
      .toBe("Remote · restricted to United States");
    expect(normalizeHimalayasListing(makeListing({ locationRestrictions: [] }), null)?.geographicEligibilityStatus).toBe("eligible");
    expect(normalizeHimalayasListing(makeListing({ locationRestrictions: undefined }), null)).toMatchObject({
      geographicEligibilityStatus: "unknown", location: "Remote · geographic eligibility unconfirmed", geographicEligibility: null,
    });
  });

  it("uses independent title queries, candidate country and a server-only API key", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ jobs: [makeListing()] }));
    const quota = makeBudget();
    const provider = new HimalayasProvider(fetcher, "synthetic-server-key");
    await provider.search(query(), quota);
    await provider.search(query({ title: "Python Developer" }), quota);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const first = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(first.searchParams.get("q")).toBe("Software Engineer");
    expect(first.searchParams.get("country")).toBe("US");
    expect(first.searchParams.has("worldwide")).toBe(false);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer synthetic-server-key");
    expect(quota.claimSnapshot).toHaveBeenCalledTimes(2);
    expect(quota.reserve).toHaveBeenCalledTimes(2);
  });

  it("returns no nearby listings and makes no provider or budget requests", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const quota = makeBudget();
    await expect(new HimalayasProvider(fetcher).search(query({ location: "nearby" }), quota)).resolves.toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(quota.reserve).not.toHaveBeenCalled();
  });

  it("reuses fresh shared snapshots without spending a request reservation", async () => {
    const record = normalizeHimalayasListing(makeListing(), "US");
    const fetcher = vi.fn<typeof fetch>();
    const quota = makeBudget({ allowed: true, action: "fresh", records: [record] });
    await expect(new HimalayasProvider(fetcher).search(query(), quota)).resolves.toHaveLength(1);
    expect(fetcher).not.toHaveBeenCalled();
    expect(quota.reserve).not.toHaveBeenCalled();
  });

  it("atomically hands confirmed closures to fenced snapshot completion", async () => {
    const old = normalizeHimalayasListing(makeListing({
      guid: "https://himalayas.app/companies/example/jobs/closed-role",
      title: "Junior Software Engineer",
    }), "US", new Date(Date.now() - 2 * 86400000).toISOString());
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ jobs: [makeListing()] }))
      .mockResolvedValueOnce(new Response("", { status: 410 }));
    const quota = makeBudget({
      allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000012", records: old ? [old] : [],
    });
    const results = await new HimalayasProvider(fetcher).search(query(), quota);
    expect(results.map((record) => record.providerJobId)).toEqual([makeListing().guid]);
    expect(quota.completeSnapshot).toHaveBeenCalledWith("himalayas", expect.any(String), expect.any(Array), expect.any(String),
      ["https://himalayas.app/companies/example/jobs/closed-role"]);
  });

  it("fails closed instead of returning stale cache when confirmed-closure redaction fails", async () => {
    const old = normalizeHimalayasListing(makeListing({ guid: "https://himalayas.app/companies/example/jobs/maybe-closed" }), "US",
      new Date(Date.now() - 2 * 86400000).toISOString());
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ jobs: [] }))
      .mockResolvedValueOnce(new Response("", { status: 410 }));
    const quota = makeBudget({ allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000012", records: old ? [old] : [] }, {
      completeSnapshot: vi.fn(async () => { throw new Error("database unavailable"); }),
    });
    await expect(new HimalayasProvider(fetcher).search(query(), quota)).rejects.toMatchObject({ reason: "unavailable" });
    expect(quota.releaseSnapshot).toHaveBeenCalledWith("himalayas", expect.any(String), expect.any(String),
      ["https://himalayas.app/companies/example/jobs/maybe-closed"]);
  });

  it("rotates attempted unknown availability checks so an older fifth listing is not starved", async () => {
    const checkedTwoDaysAgo = new Date(Date.now() - 2 * 86400000).toISOString();
    const oldRecords = Array.from({ length: 5 }, (_, index) => normalizeHimalayasListing(makeListing({
      guid: `https://himalayas.app/companies/example/jobs/older-${index + 1}`,
    }), "US", checkedTwoDaysAgo)!);
    let cached = oldRecords;
    const fresh = makeListing();
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ jobs: [fresh] }))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ jobs: [fresh] }))
      .mockResolvedValueOnce(new Response("still open", { status: 200 }));
    const quota = makeBudget({ allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000012", records: cached }, {
      claimSnapshot: vi.fn(async () => ({ allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000012", records: cached })),
      completeSnapshot: vi.fn(async (_provider, _key, records) => { cached = records; }),
    });
    const provider = new HimalayasProvider(fetcher);
    await provider.search(query(), quota);
    await provider.search(query(), quota);
    // First refresh spends four checks. The next refresh checks the untouched
    // fifth item; transient failures were timestamped as attempted.
    expect(fetcher).toHaveBeenCalledTimes(7);
    expect(provider.diagnostics().availabilityChecks).toBe(5);
    expect(quota.reserve).toHaveBeenCalledTimes(7);
  });

  it("fails closed on unavailable shared budget/cache operations", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const quota = makeBudget(undefined, { reserve: vi.fn(async () => ({ allowed: false as const, reason: "budget_exhausted" as const })) });
    await expect(new HimalayasProvider(fetcher).search(query(), quota)).rejects.toMatchObject({ reason: "budget_exhausted" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
