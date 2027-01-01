import { describe, expect, it, vi } from "vitest";
import { JSearchProvider, normalizeJSearchListing } from "../supabase/functions/search-jobs/providers/jsearch";
import type { JobProviderId, NormalizedJobRecord, ProviderBudget, ProviderSearchQuery } from "../supabase/functions/search-jobs/providers/types";

const allowed = () => ({ allowed: true, requestBeforeMs: Date.now() + 30_000 });

const listing = (patch: Record<string, unknown> = {}) => ({
  job_id: "stable-source-id-1",
  job_uid: "fallback-id-1",
  job_title: "Synthetic Operations Analyst",
  employer_name: "Example Systems",
  job_publisher: "Reviewed Publisher",
  job_apply_link: "https://careers.example.test/apply/1",
  job_google_link: "https://jobs.example.test/listing/1",
  job_description: "Synthetic job description with duties and qualifications.",
  job_is_remote: false,
  work_arrangement: "onsite",
  job_location: "Portland, OR",
  job_country: "US",
  job_posted_at_datetime_utc: "2026-12-29T10:00:00Z",
  job_min_salary: 85000,
  job_max_salary: 110000,
  job_salary_period: "YEAR",
  job_employment_type: "Full-time",
  job_employment_types: ["FULLTIME"],
  ...patch,
});

const query = (patch: Partial<ProviderSearchQuery> = {}): ProviderSearchQuery => ({
  title: "Operations Analyst", location: "Portland, OR", workplaceScope: "nearby", country: "US", ...patch,
});

function budget(overrides: Partial<ProviderBudget> = {}, claim: unknown = {
  allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000099", records: [],
}): ProviderBudget {
  return {
    reserve: vi.fn(async () => allowed()),
    cooldown: vi.fn(async () => undefined),
    claimSnapshot: vi.fn(async () => claim),
    completeSnapshot: vi.fn(async (_provider: JobProviderId, _key: string, records: NormalizedJobRecord[]) => records),
    releaseSnapshot: vi.fn(async () => undefined),
    authorizePublishers: vi.fn(async (_provider: JobProviderId, keys: string[]) => keys.map((key) => ({ key, cacheTtlSeconds: 3600 }))),
    ...overrides,
  };
}

function response(jobs: unknown[], cursor: string | null = null) {
  return Response.json({ status: "success", request_id: "synthetic-request", parameters: {}, data: { jobs, cursor } });
}

describe("JSearch provider adapter", () => {
  it("parses nested v2 pages, bills each page reservation, paginates by cursor, and deduplicates stable publisher IDs", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response([listing(), listing({ job_id: "stable-source-id-2" })], "cursor-2"))
      .mockResolvedValueOnce(response([listing(), listing({ job_id: "stable-source-id-3" })], null));
    const quota = budget();
    const provider = new JSearchProvider("server-test-key", fetcher);
    const result = await provider.search(query(), quota);

    expect(result).toHaveLength(3);
    expect(new Set(result.map((item) => item.providerJobId)).size).toBe(3);
    expect(quota.reserve).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get("country")).toBe("us");
    expect(new URL(String(fetcher.mock.calls[1][0])).searchParams.get("cursor")).toBe("cursor-2");
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get("x-api-key")).toBe("server-test-key");
    expect(result[0]).toMatchObject({ provider: "jsearch", sourceAttribution: "JSearch via Reviewed Publisher", workplace: "onsite" });
    expect(result[0].providerMetadata?.jsearchPublisherKey).toBe("reviewed publisher");
  });

  it("keeps same upstream IDs distinct across separately authorized publishers", async () => {
    const rows = [
      listing({ job_id: "shared-id", job_publisher: "Reviewed Publisher" }),
      listing({ job_id: "shared-id", job_publisher: "Second Reviewed Publisher" }),
    ];
    const quota = budget({ authorizePublishers: vi.fn(async (_provider, keys) => keys.map((key) => ({
      key, cacheTtlSeconds: 3600, displayName: key === "reviewed publisher" ? "Reviewed Publisher" : "Second Reviewed Publisher",
    }))) });
    const provider = new JSearchProvider("key", vi.fn<typeof fetch>().mockResolvedValue(response(rows)));
    const results = await provider.search(query(), quota);
    expect(results).toHaveLength(2);
    expect(new Set(results.map((record) => record.providerJobId)).size).toBe(2);
    expect(results.map((record) => record.sourceAttribution)).toEqual([
      "JSearch via Reviewed Publisher", "JSearch via Second Reviewed Publisher",
    ]);
  });

  it("uses remote and nearby query scopes without sending résumé or profile text", async () => {
    const remote = vi.fn<typeof fetch>().mockResolvedValue(response([listing({ job_id: "remote", job_is_remote: true, work_arrangement: "remote" })]));
    const provider = new JSearchProvider("server-test-key", remote);
    await provider.search(query({ location: "remote", workplaceScope: "remote", country: "US" }), budget());
    const url = new URL(String(remote.mock.calls[0][0]));
    expect(url.searchParams.get("work_from_home")).toBe("true");
    expect(url.searchParams.get("country")).toBe("us");
    expect(url.searchParams.get("query")).toBe("Operations Analyst remote");
    expect(url.searchParams.get("query")).not.toContain("résumé");
  });

  it("marks bounded and repeated-cursor pagination as partial rather than exhaustive", async () => {
    const repeated = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response([listing()], "loop"))
      .mockResolvedValueOnce(response([listing({ job_id: "other" })], "loop"));
    const quota = budget();
    const provider = new JSearchProvider("server-test-key", repeated);
    const results = await provider.search(query(), quota);
    expect(results).toHaveLength(2);
    expect(provider.diagnostics().partialQueries).toBe(1);
    expect(results.every((record) => record.providerMetadata?.jsearchPaginationIncomplete === true)).toBe(true);
    expect(quota.reserve).toHaveBeenCalledTimes(2);
  });

  it("returns an explicit partial snapshot when page budget is exhausted and does not retry", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response([listing()], "next"));
    const quota = budget({ reserve: vi.fn().mockResolvedValueOnce(allowed()).mockResolvedValueOnce({ allowed: false, reason: "budget_exhausted" }) });
    const provider = new JSearchProvider("server-test-key", fetcher);
    const results = await provider.search(query(), quota);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(quota.reserve).toHaveBeenCalledTimes(2);
    expect(results[0].providerMetadata?.jsearchPaginationIncomplete).toBe(true);
    expect(provider.diagnostics().partialQueries).toBe(1);
  });

  it("rejects malformed, empty-envelope, bad-status, and empty valid responses distinctly", async () => {
    const malformed = new JSearchProvider("key", vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: { jobs: {} } })));
    await expect(malformed.search(query(), budget())).rejects.toMatchObject({ reason: "invalid_response" });
    const badStatus = new JSearchProvider("key", vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: "error", data: { jobs: [], cursor: null } })));
    await expect(badStatus.search(query(), budget())).rejects.toMatchObject({ reason: "invalid_response" });
    const empty = new JSearchProvider("key", vi.fn<typeof fetch>().mockResolvedValue(response([])));
    await expect(empty.search(query(), budget())).resolves.toEqual([]);
  });

  it("fails closed for restricted and unknown publishers before cache persistence", async () => {
    const rows = [listing({ job_publisher: "Unknown Source" }), listing({ job_id: "2", job_publisher: "Restricted Source" })];
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(rows));
    const complete = vi.fn(async () => []);
    const authorizePublishers = vi.fn(async () => []);
    const quota = budget({ completeSnapshot: complete, authorizePublishers });
    const provider = new JSearchProvider("key", fetcher);
    await expect(provider.search(query(), quota)).resolves.toEqual([]);
    expect(authorizePublishers).toHaveBeenCalledWith("jsearch", ["unknown source", "restricted source"]);
    expect(complete).toHaveBeenCalledWith("jsearch", expect.any(String), [], expect.any(String));
  });

  it("does not search, return, or match source rows without an explicit current publisher authorization", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response([listing()]));
    const quota = budget({ authorizePublishers: vi.fn(async () => []) });
    const provider = new JSearchProvider("key", fetcher);
    await expect(provider.search(query(), quota)).resolves.toEqual([]);
  });

  it("uses the shared snapshot lease for cross-instance cache reuse and deduplicates concurrent same-instance searches", async () => {
    let resolveFetch: ((value: Response) => void) | undefined;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise((resolve) => { resolveFetch = resolve; }));
    const quota = budget();
    const provider = new JSearchProvider("key", fetcher);
    const one = provider.search(query(), quota);
    const two = provider.search(query(), quota);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    resolveFetch?.(response([listing()]));
    await expect(Promise.all([one, two])).resolves.toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(quota.claimSnapshot).toHaveBeenCalledTimes(1);

    const cached = new JSearchProvider("key", vi.fn<typeof fetch>());
    const cacheBudget = budget({}, { allowed: true, action: "fresh", records: [await normalizeJSearchListing(listing(), "reviewed publisher")] });
    await expect(cached.search(query(), cacheBudget)).resolves.toHaveLength(1);
    expect(cacheBudget.reserve).not.toHaveBeenCalled();
  });

  it("respects disabled, permission, budget, and subscription-expiry gates before upstream requests", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response([listing()]));
    const disabled = new JSearchProvider("key", fetcher);
    await expect(disabled.search(query(), budget({}, { allowed: false, reason: "disabled" }))).rejects.toMatchObject({ reason: "disabled" });
    const expired = new JSearchProvider("key", fetcher);
    await expect(expired.search(query(), budget({}, { allowed: false, reason: "permission_required" }))).rejects.toMatchObject({ reason: "permission_required" });
    const exhausted = new JSearchProvider("key", fetcher);
    await expect(exhausted.search(query(), budget({ reserve: vi.fn(async () => ({ allowed: false, reason: "budget_exhausted" })) })))
      .rejects.toMatchObject({ reason: "budget_exhausted" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("requires a fresh dispatch deadline and a confirmed database snapshot", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response([listing()]));
    const provider = new JSearchProvider("key", fetcher);
    const stale = budget({ reserve: vi.fn(async () => ({ allowed: true, requestBeforeMs: Date.now() - 1 })) });
    await expect(provider.search(query(), stale)).rejects.toMatchObject({ reason: "unavailable" });
    expect(fetcher).not.toHaveBeenCalled();
    const unconfirmed = budget({ completeSnapshot: vi.fn(async () => undefined) });
    await expect(provider.search(query(), unconfirmed)).rejects.toMatchObject({ reason: "unavailable" });
    expect(unconfirmed.releaseSnapshot).toHaveBeenCalledTimes(1);
  });

  it("records cooldowns for upstream 429 and fails closed on authentication errors without retrying", async () => {
    const cooldown = vi.fn(async () => undefined);
    const quota = budget({ cooldown });
    const rateLimited = new JSearchProvider("key", vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 429, headers: { "Retry-After": "12" } })));
    await expect(rateLimited.search(query(), quota)).rejects.toMatchObject({ reason: "rate_limited", requestAttempted: true });
    expect(cooldown).toHaveBeenCalledWith("jsearch", 60);
    const unauthorized = new JSearchProvider("key", vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 401 })));
    await expect(unauthorized.search(query(), budget())).rejects.toMatchObject({ reason: "permission_required", requestAttempted: true });
  });

  it("uses stable publisher-scoped IDs and never invents currency, expiry, or remote eligibility", async () => {
    const first = await normalizeJSearchListing(listing({ job_is_remote: undefined, work_arrangement: "unknown", job_min_salary: 92000,
      job_max_salary: null, job_salary_period: "YEAR", job_country: "US" }), "reviewed publisher");
    const same = await normalizeJSearchListing(listing({ job_is_remote: undefined, work_arrangement: "unknown", job_min_salary: 92000,
      job_max_salary: null, job_salary_period: "YEAR", job_country: "US" }), "reviewed publisher");
    expect(first?.providerJobId).toBe(same?.providerJobId);
    expect(first).toMatchObject({ workplace: "unknown", salaryMin: 92000, salaryMax: null, salaryCurrency: null, salaryPeriod: "annual", expiresAt: null });
    expect(first?.geographicEligibilityStatus).toBeUndefined();
    expect(await normalizeJSearchListing(listing({ job_country: "CA" }), "reviewed publisher")).toBeNull();
  });

  it("drops invalid, credential-bearing, and local application URLs without inventing replacements", async () => {
    for (const unsafe of ["javascript:alert(1)", "https://user:pass@careers.example.test/apply", "http://127.0.0.1/apply", "http://[::1]/apply", "http://localhost./apply", "not a url"]) {
      const record = await normalizeJSearchListing(listing({ job_apply_link: unsafe }), "reviewed publisher");
      expect(record?.applicationUrl).toBeNull();
    }
  });

  it("filters remote rows conservatively and classifies only structured provider evidence", async () => {
    const remoteRows = [listing({ job_id: "remote", job_is_remote: true, work_arrangement: "remote" }),
      listing({ job_id: "unspecified", job_is_remote: false, work_arrangement: "unknown" })];
    const provider = new JSearchProvider("key", vi.fn<typeof fetch>().mockResolvedValue(response(remoteRows)));
    await expect(provider.search(query({ location: "remote", workplaceScope: "remote" }), budget())).resolves.toMatchObject([
      { workplace: "remote", geographicEligibilityStatus: "unknown" },
    ]);
  });
});
