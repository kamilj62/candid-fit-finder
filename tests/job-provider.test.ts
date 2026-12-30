import { describe, expect, it, vi } from "vitest";
import { AdzunaProvider, normalizeAdzunaListing } from "../supabase/functions/search-jobs/providers/adzuna";
import { JobProviderError, type ProviderBudget } from "../supabase/functions/search-jobs/providers/types";

const listing = {
  id: "synthetic-1",
  title: "Software Engineer",
  company: { display_name: "Synthetic Company" },
  location: { display_name: "Remote" },
  description: "Required: Python and React.",
  redirect_url: "https://jobs.example.test/role",
  created: "2026-01-01T00:00:00Z",
};

describe("job provider foundation", () => {
  it("normalizes provider records with attribution, listing URLs, dates, and excerpt completeness", () => {
    expect(normalizeAdzunaListing({ ...listing, latitude: 34, longitude: -118, description: "C%2B%2B engineer" })).toMatchObject({
      provider: "adzuna",
      providerJobId: "synthetic-1",
      sourceAttribution: "Adzuna",
      coordinates: { latitude: 34, longitude: -118 },
      originalUrl: "https://jobs.example.test/role",
      applicationUrl: "https://jobs.example.test/role",
      publishedAt: "2026-01-01T00:00:00.000Z",
      description: "C++ engineer",
      descriptionCompleteness: "excerpt",
    });
    expect(normalizeAdzunaListing({ ...listing, redirect_url: "javascript:alert(1)" })?.applicationUrl).toBeNull();
  });

  it("preserves Adzuna currency, period, and predicted-estimate provenance when supplied", () => {
    expect(normalizeAdzunaListing({ ...listing, salary_min: 70_000, salary_max: 90_000, salary_currency_code: "EUR", salary_period: "yearly", salary_is_predicted: true }))
      .toMatchObject({ salaryMin: 70_000, salaryMax: 90_000, salaryCurrency: "EUR", salaryPeriod: "annual", providerMetadata: { salaryIsPredicted: true } });
  });

  it("reserves the shared budget before making provider requests", async () => {
    const budget: ProviderBudget = {
      reserve: vi.fn(async () => ({ allowed: false, reason: "permission_required", retryAfterSeconds: 0 })),
      cooldown: vi.fn(async () => {}),
    };
    const fetcher = vi.fn<typeof fetch>();
    const provider = new AdzunaProvider("synthetic-id", "synthetic-key", fetcher);
    await expect(provider.search({ title: "Engineer", location: "Remote" }, budget)).rejects.toBeInstanceOf(JobProviderError);
    expect(budget.reserve).toHaveBeenCalledWith("adzuna");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("records an upstream 429 as a shared cooldown without retrying", async () => {
    const budget: ProviderBudget = {
      reserve: vi.fn(async () => ({ allowed: true })),
      cooldown: vi.fn(async () => {}),
    };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("limited", { status: 429, headers: { "Retry-After": "12" } }));
    const provider = new AdzunaProvider("synthetic-id", "synthetic-key", fetcher);
    await expect(provider.search({ title: "Engineer", location: "Remote" }, budget)).rejects.toMatchObject({ reason: "rate_limited", retryAfterSeconds: 60 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(budget.cooldown).toHaveBeenCalledWith("adzuna", 60);
    expect(provider.diagnostics()).toEqual({ providerRequests: 1, rateLimitedQueries: 1, rateLimitRetries: 0 });
  });

  it("accepts a successful empty response as a valid no-match search", async () => {
    const budget: ProviderBudget = { reserve: vi.fn(async () => ({ allowed: true })), cooldown: vi.fn(async () => {}) };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [] }));
    const provider = new AdzunaProvider("synthetic-id", "synthetic-key", fetcher);
    await expect(provider.search({ title: "Engineer", location: "Remote" }, budget)).resolves.toEqual([]);
    expect(provider.diagnostics().providerRequests).toBe(1);
  });

  it("passes the provider-neutral radius through Adzuna's supported distance parameter", async () => {
    const budget: ProviderBudget = { reserve: vi.fn(async () => ({ allowed: true })), cooldown: vi.fn(async () => {}) };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [] }));
    const provider = new AdzunaProvider("synthetic-id", "synthetic-key", fetcher);
    await provider.search({ title: "Engineer", location: "Marina del Rey, CA", radiusKm: 40 }, budget);
    const requestUrl = new URL(String(fetcher.mock.calls[0][0]));
    expect(requestUrl.searchParams.get("where")).toBe("Marina del Rey, CA");
    expect(requestUrl.searchParams.get("distance")).toBe("40");
  });

  it("uses documented title, alternate-keyword, and relevance parameters for entry-level retrieval", async () => {
    const budget: ProviderBudget = { reserve: vi.fn(async () => ({ allowed: true })), cooldown: vi.fn(async () => {}) };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [] }));
    const provider = new AdzunaProvider("synthetic-id", "synthetic-key", fetcher);
    await provider.search({ title: "Software Engineer", location: "remote", experienceLevel: "entry" }, budget);
    const requestUrl = new URL(String(fetcher.mock.calls[0][0]));
    expect(requestUrl.searchParams.get("what")).toBe("Software Engineer");
    expect(requestUrl.searchParams.get("title_only")).toBe("Software Engineer");
    expect(requestUrl.searchParams.get("what_or")).toBe("Software Engineer junior associate graduate intern entry-level entry");
    // Generic matching titles satisfy the documented OR group even if their
    // descriptions contain none of the entry-level keywords.
    expect(requestUrl.searchParams.get("what_or")).toContain("Software Engineer");
    expect(requestUrl.searchParams.get("sort_by")).toBe("relevance");
    expect(requestUrl.searchParams.get("results_per_page")).toBe("20");
    expect(requestUrl.searchParams.has("what_exclude")).toBe(false);
  });
});
