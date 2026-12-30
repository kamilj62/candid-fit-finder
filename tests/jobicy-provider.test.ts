import { describe, expect, it, vi } from "vitest";
import { htmlToPlainText, JobicyProvider, normalizeJobicyListing } from "../supabase/functions/search-jobs/providers/jobicy";
import type { JobProviderId, NormalizedJobRecord, ProviderBudget, ProviderSearchQuery } from "../supabase/functions/search-jobs/providers/types";

const fixture = {
  id: 87123,
  url: "https://jobicy.com/jobs/example-ml-engineer",
  jobTitle: "Junior Machine Learning Engineer",
  companyName: "Example Research",
  jobIndustry: ["Engineering", "Data Science"],
  jobType: ["Full-Time"],
  jobGeo: "USA",
  jobLevel: "Junior",
  jobLevelSlugs: ["junior"],
  jobTypeSlugs: ["full-time"],
  jobDescription: "<h2>Role</h2><p>Required: Python and machine learning.</p><ul><li>Build models</li></ul>",
  pubDate: "2026-12-20T12:00:00Z",
  salaryMin: 85000,
  salaryMax: 120000,
};

function budget(overrides: Partial<ProviderBudget> = {}, claim: unknown = {
  allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000099", records: [],
}) {
  return {
    reserve: vi.fn(async () => ({ allowed: true as const })),
    cooldown: vi.fn(async () => undefined),
    claimSnapshot: vi.fn(async () => claim),
    completeSnapshot: vi.fn(async (_provider: JobProviderId, _key: string, _records: NormalizedJobRecord[], _lease: string) => undefined),
    releaseSnapshot: vi.fn(async () => undefined),
    ...overrides,
  } satisfies ProviderBudget;
}

const query = (patch: Partial<ProviderSearchQuery> = {}): ProviderSearchQuery => ({
  title: "Machine Learning Engineer", location: "remote", experienceLevel: "entry", ...patch,
});

describe("Jobicy public provider adapter", () => {
  it("normalizes full remote listings while retaining the public source and application URL", () => {
    const result = normalizeJobicyListing(fixture);
    expect(result).toMatchObject({
      provider: "jobicy",
      providerJobId: "87123",
      sourceAttribution: "Jobicy",
      title: "Junior Machine Learning Engineer",
      company: "Example Research",
      workplace: "remote",
      location: "Remote · USA",
      geographicEligibility: "USA",
      seniority: "Junior",
      employmentType: "Full-Time",
      descriptionCompleteness: "full",
      originalUrl: fixture.url,
      applicationUrl: fixture.url,
      publishedAt: "2026-12-20T12:00:00.000Z",
    });
    expect(result?.description).toContain("Required: Python and machine learning.");
  });

  it("preserves explicit salary currency and period without assuming missing values", () => {
    expect(normalizeJobicyListing({ ...fixture, salaryCurrency: "CAD", salaryPeriod: "hourly" }))
      .toMatchObject({ salaryCurrency: "CAD", salaryPeriod: "hourly" });
    expect(normalizeJobicyListing(fixture)?.salaryCurrency).toBeNull();
  });

  it("rejects ambiguous or non-US eligibility and unsafe application links", () => {
    expect(normalizeJobicyListing({ ...fixture, jobGeo: "Europe" })).toMatchObject({ geographicEligibilityStatus: "unknown" });
    expect(normalizeJobicyListing({ ...fixture, jobGeo: "" })).toMatchObject({ geographicEligibilityStatus: "unknown" });
    expect(normalizeJobicyListing({ ...fixture, url: "https://attacker.example/apply" })).toBeNull();
  });

  it("marks a bounded long description incomplete instead of calling it full", () => {
    const result = normalizeJobicyListing({ ...fixture, jobDescription: `<p>${"x".repeat(121_000)}</p>` });
    expect(result?.description.length).toBeLessThanOrEqual(30_000);
    expect(result).toMatchObject({ descriptionCompleteness: "excerpt", descriptionTruncated: true });
  });

  it("strips active HTML and returns text rather than markup", () => {
    const text = htmlToPlainText("<p>Build <strong>safe</strong> tools</p><script>steal()</script><a href='javascript:evil()'>Apply</a>");
    expect(text).toContain("Build safe tools");
    expect(text).toContain("Apply");
    expect(text).not.toContain("steal()");
    expect(text).not.toMatch(/<\/?(?:script|p|a|strong)/i);
  });

  it("does not make a provider request for a nearby search", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const quota = budget();
    await expect(new JobicyProvider(fetcher).search(query({ location: "Los Angeles, CA" }), quota)).resolves.toEqual([]);
    expect(quota.claimSnapshot).not.toHaveBeenCalled();
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses one conservative, full-feed request and filters cached results by selected title", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: true, jobs: [fixture] }));
    const quota = budget();
    const provider = new JobicyProvider(fetcher);
    await expect(provider.search(query(), quota)).resolves.toHaveLength(1);
    await expect(provider.search(query({ title: "Python Developer" }), quota)).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const request = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(request.origin + request.pathname).toBe("https://jobicy.com/api/jobs");
    expect(Object.fromEntries(request.searchParams)).toEqual({
      count: "100", geo: "usa", industry: "engineering,data-science", order: "newest",
    });
    expect(quota.reserve).toHaveBeenCalledTimes(1);
    expect(quota.completeSnapshot).toHaveBeenCalledTimes(1);
  });

  it("coalesces concurrent searches into the same shared snapshot refresh", async () => {
    let finish!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>(() => new Promise((resolve) => { finish = resolve; }));
    const quota = budget();
    const provider = new JobicyProvider(fetcher);
    const one = provider.search(query(), quota);
    const two = provider.search(query({ title: "Software Engineer" }), quota);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    finish(Response.json({ success: true, jobs: [fixture] }));
    await Promise.all([one, two]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(quota.reserve).toHaveBeenCalledTimes(1);
  });

  it("uses the stored fresh snapshot without consuming an outbound request budget", async () => {
    const cached = normalizeJobicyListing(fixture);
    const fetcher = vi.fn<typeof fetch>();
    const quota = budget({}, { allowed: true, action: "fresh", records: cached ? [cached] : [] });
    await expect(new JobicyProvider(fetcher).search(query(), quota)).resolves.toHaveLength(1);
    expect(fetcher).not.toHaveBeenCalled();
    expect(quota.reserve).not.toHaveBeenCalled();
  });

  it("does not reserve or fetch when another instance owns the refresh lease", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const quota = budget({}, { allowed: true, action: "refreshing", records: [] });
    await expect(new JobicyProvider(fetcher).search(query(), quota)).rejects.toMatchObject({ reason: "unavailable" });
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses the prior snapshot while another instance refreshes", async () => {
    const cached = normalizeJobicyListing(fixture);
    const fetcher = vi.fn<typeof fetch>();
    const quota = budget({}, { allowed: true, action: "refreshing", records: cached ? [cached] : [] });
    await expect(new JobicyProvider(fetcher).search(query(), quota)).resolves.toHaveLength(1);
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("excludes explicit senior listings from entry searches but retains unknown seniority", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: true, jobs: [
      fixture,
      { ...fixture, id: 87124, jobTitle: "Machine Learning Engineer", jobLevel: "Senior" },
      { ...fixture, id: 87125, jobTitle: "Machine Learning Engineer", jobLevel: "" },
    ] }));
    const results = await new JobicyProvider(fetcher).search(query(), budget());
    expect(results.map((result) => result.providerJobId)).toEqual(["87123", "87125"]);
  });

  it("uses shared cooldowns on 429 and does not retry automatically", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 429, headers: { "Retry-After": "120" } }));
    const quota = budget();
    await expect(new JobicyProvider(fetcher).search(query(), quota)).rejects.toMatchObject({ reason: "rate_limited", retryAfterSeconds: 120 });
    expect(quota.cooldown).toHaveBeenCalledWith("jobicy", 120);
    expect(quota.releaseSnapshot).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed provider envelopes without accepting partial records", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: true, results: [fixture] }));
    await expect(new JobicyProvider(fetcher).search(query(), budget())).rejects.toMatchObject({ reason: "invalid_response" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("fails closed if the shared reservation or cache persistence is unavailable", async () => {
    const noReservation = budget({ reserve: vi.fn(async () => ({ allowed: false as const, reason: "budget_exhausted" as const })) });
    await expect(new JobicyProvider(vi.fn<typeof fetch>()).search(query(), noReservation)).rejects.toMatchObject({ reason: "budget_exhausted" });
    const cacheFailure = budget({ completeSnapshot: vi.fn(async () => { throw new Error("database unavailable"); }) });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: true, jobs: [fixture] }));
    await expect(new JobicyProvider(fetcher).search(query(), cacheFailure)).rejects.toMatchObject({ reason: "unavailable" });
    expect(cacheFailure.releaseSnapshot).toHaveBeenCalledTimes(1);
  });
});
