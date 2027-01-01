// @vitest-environment node

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (request: Request) => Promise<Response>;

const serve = vi.fn<(handler: Handler) => void>();
const fetchMock = vi.fn<typeof fetch>();
const providerFetch = vi.fn<typeof fetch>();
const userId = "81639c92-e478-48b8-9db5-8c6492793030";
const otherUserId = "81639c92-e478-48b8-9db5-8c6492793040";
const runId = "3dfdf0d0-c37d-4e27-9204-6aa90bc5ceb2";
const authHeader = { authorization: "Bearer fixture-user-jwt" };
const otherAuthHeader = { authorization: "Bearer fixture-other-jwt" };
let quotaResponse: unknown;
let matchStatus: "discovered" | "saved" | "dismissed";
let storedIds: Map<string, string>;
let authStatus: number;
let storedResume: string | null;
let storedActiveResumes: Array<{ id: string; label: string; category: string; version: number; is_default: boolean; resume_text: string }>;
let storedProfile: Record<string, unknown> | null;
let storedJobSource: string | null;
let storedJobDescription: string;
let storedJobMetadata: unknown | null;
let storedJobSourceUrl: string | null;
let storedJobApplicationUrl: string | null;
let storedJobExpiresAt: string | null;
let storedJobClosedAt: string | null;
let storedJobRedactedAt: string | null;
let storedJobPermissionExpiresAt: string | null;
let storedJobTombstoned: boolean;
let storedJobMatch: { fit_score: number; original_fit_score: number; recommendation: "apply" | "maybe" | "skip" } | null;
let authUser: unknown;
let providerBudgetDecision: unknown;
let providerBudgetRpcFails: boolean;
let jobicySnapshot: unknown;
let himalayasSnapshot: unknown;
let usaJobsSnapshot: unknown;
let jsearchSnapshot: unknown;

const env = new Map<string, string>();

let searchJobs: Handler;
let tailorApplication: Handler;
let assessFit: Handler;
let runAgent: Handler;

async function captureHandler(load: () => Promise<unknown>): Promise<Handler> {
  serve.mockClear();
  await load();
  const handler = serve.mock.lastCall?.[0];
  if (!handler) throw new Error("Expected the function to register a Deno handler");
  return handler;
}

beforeAll(async () => {
  vi.stubGlobal("Deno", { serve, env: { get: (name: string) => env.get(name) } });
  vi.stubGlobal("fetch", fetchMock);
  searchJobs = await captureHandler(() => import("../supabase/functions/search-jobs/index.ts"));
  tailorApplication = await captureHandler(() => import("../supabase/functions/tailor-application/index.ts"));
  assessFit = await captureHandler(() => import("../supabase/functions/assess-fit/index.ts"));
  runAgent = await captureHandler(() => import("../supabase/functions/run-agent/index.ts"));
});

beforeEach(() => {
  env.clear();
  env.set("CFF_ZERO_COST_MODE", "false");
  env.set("SUPABASE_URL", "https://db.example.test");
  env.set("SUPABASE_ANON_KEY", "fixture-public-key");
  env.set("SUPABASE_SERVICE_ROLE_KEY", "fixture-server-key");
  env.set("ADZUNA_ENABLED", "true");
  quotaResponse = { run_id: runId };
  matchStatus = "discovered";
  authStatus = 200;
  authUser = { id: userId, role: "authenticated" };
  providerBudgetDecision = { allowed: true, retry_after: 0 };
  providerBudgetRpcFails = false;
  jobicySnapshot = { allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000099", records: [] };
  himalayasSnapshot = { allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000098", records: [] };
  usaJobsSnapshot = { allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000097", records: [] };
  jsearchSnapshot = { allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000096", records: [] };
  storedResume = null;
  storedActiveResumes = [
    { id: "81639c92-e478-48b8-9db5-8c6492793031", label: "Software", category: "Software Engineer", version: 1, is_default: true, resume_text: "Python React JavaScript SQL FastAPI software engineer." },
    { id: "81639c92-e478-48b8-9db5-8c6492793032", label: "AI ML", category: "AI/ML Engineer", version: 1, is_default: false, resume_text: "Python machine learning PyTorch computer vision LLM independent AI projects." },
  ];
  storedProfile = null;
  storedJobSource = "Adzuna";
  storedJobDescription = "Maintain distributed services.";
  storedJobMetadata = null;
  storedJobSourceUrl = null;
  storedJobApplicationUrl = null;
  storedJobExpiresAt = null;
  storedJobClosedAt = null;
  storedJobRedactedAt = null;
  storedJobPermissionExpiresAt = null;
  storedJobTombstoned = false;
  storedJobMatch = null;
  storedIds = new Map();
  providerFetch.mockReset().mockRejectedValue(new Error("Unexpected provider call in test"));
  fetchMock.mockReset().mockImplementation(async (input, init) => {
    expect(init?.redirect).toBe("error");
    const url = new URL(String(input));
    if (url.origin !== "https://db.example.test") return providerFetch(input, init);
    const authorization = new Headers(init?.headers).get("authorization");
    const otherAccount = authorization === otherAuthHeader.authorization;
    const ownerId = otherAccount ? otherUserId : userId;
    if (url.pathname === "/auth/v1/user") {
      if (otherAccount) return Response.json({ id: otherUserId, role: "authenticated", email: "other.account@example.test" });
      expect(authorization).toBe(authHeader.authorization);
      return Response.json(authUser, { status: authStatus });
    }
    if (url.pathname === "/rest/v1/resumes") {
      expect(new Headers(init?.headers).get("authorization")).toBe(authHeader.authorization);
      expect(url.searchParams.get("user_id")).toBe(`eq.${userId}`);
      if (url.searchParams.get("select")?.includes("label")) {
        const requested = url.searchParams.get("id");
        const ids = requested?.startsWith("in.(") ? requested.slice(4, -1).split(",") : null;
        return Response.json(ids ? storedActiveResumes.filter((item) => ids.includes(item.id)) : storedActiveResumes.slice(0, Number(url.searchParams.get("limit") ?? 5)));
      }
      return Response.json(storedResume === null ? [] : [{ resume_text: storedResume }]);
    }
    if (url.pathname === "/rest/v1/candidate_profiles") {
      expect(authorization).toBe(otherAccount ? otherAuthHeader.authorization : authHeader.authorization);
      expect(url.searchParams.get("user_id")).toBe(`eq.${ownerId}`);
      const columns = url.searchParams.get("select")?.split(",") ?? [];
      expect(columns).toContain("user_id");
      const profile = otherAccount ? { full_name: "林小梅" } : storedProfile;
      return Response.json(profile === null ? [] : [
        Object.fromEntries(Object.entries({ user_id: ownerId, ...profile }).filter(([column]) => columns.includes(column))),
      ]);
    }
    if (url.pathname === "/rest/v1/jobs") {
      expect(new Headers(init?.headers).get("apikey")).toBe("fixture-server-key");
      return Response.json(storedJobSource ? [{ source: storedJobSource, external_id: "synthetic-provider-id", title: "Backend Engineer", company: "Example Labs",
        location: "Remote", description: storedJobDescription,
        ...(storedJobSourceUrl ? { source_url: storedJobSourceUrl } : {}),
        ...(storedJobApplicationUrl ? { application_url: storedJobApplicationUrl } : {}),
        ...(storedJobExpiresAt ? { provider_expires_at: storedJobExpiresAt } : {}),
        ...(storedJobClosedAt ? { provider_closed_at: storedJobClosedAt } : {}),
        ...(storedJobRedactedAt ? { provider_redacted_at: storedJobRedactedAt } : {}),
        ...(storedJobPermissionExpiresAt ? { provider_permission_expires_at: storedJobPermissionExpiresAt } : {}),
        ...(storedJobMetadata ? { provider_metadata: storedJobMetadata } : {}) }] : []);
    }
    if (url.pathname === "/rest/v1/himalayas_listing_tombstones") {
      expect(new Headers(init?.headers).get("apikey")).toBe("fixture-server-key");
      return Response.json(storedJobTombstoned ? [{ external_id_hash: "0".repeat(64) }] : []);
    }
    if (url.pathname === "/rest/v1/job_matches") {
      expect(new Headers(init?.headers).get("authorization")).toBe(authHeader.authorization);
      expect(url.searchParams.get("user_id")).toBe(`eq.${userId}`);
      return Response.json(storedJobMatch ? [storedJobMatch] : []);
    }
    const body = JSON.parse(String(init?.body));
    expect([userId, otherUserId]).toContain(body.p_user_id);
    if (url.pathname.endsWith("/reserve_agent_run")) return Response.json(quotaResponse);
    if (url.pathname.endsWith("/finish_agent_run")) return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/reserve_job_provider_request")) {
      if (providerBudgetRpcFails) return Response.json({ message: "synthetic database unavailable" }, { status: 503 });
      return Response.json(providerBudgetDecision);
    }
    if (url.pathname.endsWith("/set_job_provider_cooldown")) return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/claim_job_provider_snapshot")) return Response.json(body.p_provider === "himalayas" ? himalayasSnapshot : body.p_provider === "usajobs" ? usaJobsSnapshot : body.p_provider === "jsearch" ? jsearchSnapshot : jobicySnapshot);
    if (url.pathname.endsWith("/complete_job_provider_snapshot")) return Response.json(body.p_records);
    if (url.pathname.endsWith("/authorize_job_provider_sources")) return Response.json((body.p_source_keys as string[]).map((source_key) => ({ source_key, cache_ttl_seconds: 3600 })));
    if (url.pathname.endsWith("/release_job_provider_snapshot")) return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/claim_jobicy_snapshot")) return Response.json(jobicySnapshot);
    if (url.pathname.endsWith("/complete_jobicy_snapshot") || url.pathname.endsWith("/release_jobicy_snapshot")) return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/record_job_search_with_resume_selection") || url.pathname.endsWith("/record_job_search")) {
      return Response.json(body.p_matches.map(({ externalId, source }: { externalId: string; source: string }) => {
        let id = storedIds.get(externalId);
        if (!id) {
          id = `81639c92-e478-48b8-9db5-${String(storedIds.size + 1).padStart(12, "0")}`;
          storedIds.set(externalId, id);
        }
        const listing = (body.p_matches as Array<Record<string, unknown>>).find((item) => item.externalId === externalId);
        return { source, externalId, id, status: matchStatus, resumeId: listing?.resumeId ?? body.p_resume_id ?? null,
          recommendedResumeId: listing?.recommendedResumeId ?? null, resumeOverrideId: null };
      }));
    }
    throw new Error("Unexpected Supabase request in test");
  });
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => vi.unstubAllGlobals());

function post(handler: Handler, body: unknown, headers = authHeader): Promise<Response> {
  return handler(new Request("https://edge.example.test", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  }));
}

function mockAdzunaCredentials() {
  env.set("ADZUNA_APP_ID", "fixture-app-id");
  env.set("ADZUNA_APP_KEY", "fixture-app-key");
}

function allVisibleJobs(data: { jobs?: unknown[]; notRecommendedJobs?: unknown[] }) {
  return [...(data.jobs ?? []), ...(data.notRecommendedJobs ?? [])];
}

const sampleListing = {
  id: "adzuna-example-1",
  title: "Software Engineer",
  company: { display_name: "Example Labs" },
  location: { display_name: "Remote" },
  description: "Required: Python, React and SQL. Preferred: Docker. Work with peers on testing and application reliability.",
  redirect_url: "https://jobs.example.test/software",
  created: "2026-01-10T00:00:00Z",
  salary_min: 100000,
  salary_max: 130000,
  category: { label: "IT Jobs" },
};

describe("search-jobs", () => {
  it("keeps JSearch off by default and never contacts it when only a client requests provider selection", async () => {
    env.set("ADZUNA_ENABLED", "false");
    const response = await post(searchJobs, { resumeText: "Private résumé marker 9412.", targetTitles: ["Analyst"], searchMode: "remote", provider: "jsearch" });
    expect(response.status).toBe(503);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("skips JSearch for titles inferred from a résumé even when the provider is enabled", async () => {
    env.set("ADZUNA_ENABLED", "false");
    env.set("JSEARCH_ENABLED", "true");
    env.set("JSEARCH_API_KEY", "synthetic-key");
    await post(searchJobs, { resumeText: "Python React JavaScript SQL FastAPI software engineer.", searchMode: "remote" });
    expect(providerFetch).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/claim_job_provider_snapshot"))).toBe(false);
  });

  it("uses only explicit job-search intent for JSearch and keeps credentials server-side", async () => {
    env.set("ADZUNA_ENABLED", "false");
    env.set("JSEARCH_ENABLED", "true");
    env.set("JSEARCH_API_KEY", "server-only-synthetic-jsearch-key");
    providerBudgetDecision = { allowed: true, request_before_ms: Date.now() + 30_000 };
    providerFetch.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      expect(url.hostname).toBe("api.openwebninja.com");
      expect(new Headers(init?.headers).get("x-api-key")).toBe("server-only-synthetic-jsearch-key");
      expect(url.searchParams.get("country")).toBe("us");
      expect(url.searchParams.get("work_from_home")).toBe("true");
      expect(url.searchParams.get("query")).toBe("Data Analyst remote");
      return Response.json({ status: "success", request_id: "synthetic", parameters: {}, data: { jobs: [{
        job_id: "synthetic-jsearch-id", job_title: "Data Analyst", employer_name: "Synthetic Labs",
        job_publisher: "Reviewed Publisher", job_apply_link: "https://careers.example.test/apply",
        job_google_link: "https://jobs.example.test/source", job_description: "Analyze synthetic reports and explain methods.",
        job_is_remote: true, job_country: "US", job_posted_at_datetime_utc: "2026-12-29T00:00:00Z",
        job_min_salary: 90000, job_max_salary: 110000, job_salary_period: "YEAR",
      }], cursor: null } });
    });
    const response = await post(searchJobs, {
      resumeText: "PRIVATE_RESUME_MARKER_7281 Python and data analysis.",
      targetTitles: ["Data Analyst"], searchMode: "remote", seniority: "mid",
    });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(allVisibleJobs(data)[0]).toMatchObject({ source: "JSearch", sourceAttribution: "JSearch via Reviewed Publisher" });
    expect(JSON.stringify(data)).not.toContain("server-only-synthetic-jsearch-key");
    expect(providerFetch).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/authorize_job_provider_sources"))).toBe(true);
  });

  it("compares up to five active owned résumés after one provider retrieval and persists the selected per-job result", async () => {
    mockAdzunaCredentials();
    storedActiveResumes = [
      { id: "81639c92-e478-48b8-9db5-8c6492793031", label: "General", category: "Software Engineer", version: 1, is_default: true, resume_text: "Bachelor of Science in Computer Science. Python React SQL general software development." },
      { id: "81639c92-e478-48b8-9db5-8c6492793032", label: "Machine Learning", category: "AI/ML Engineer", version: 2, is_default: false, resume_text: "Python PyTorch machine learning model evaluation computer vision." },
    ];
    providerFetch.mockImplementation(async () => Response.json({ results: [{
      ...sampleListing, title: "Machine Learning Software Engineer",
      description: "A bachelor's degree in computer science is required. Required: Python and PyTorch. Build machine learning model evaluation tools. Preferred: SQL.",
    }] }));
    const response = await post(searchJobs, {
      resumeSelectionMode: "automatic", resumeId: storedActiveResumes[0].id,
      resumeCandidateIds: storedActiveResumes.map((item) => item.id),
      targetTitles: ["Machine Learning Software Engineer"], searchMode: "remote", seniority: "entry",
    });
    expect(response.status).toBe(200);
    const data = await response.json();
    const job = data.jobs[0];
    expect(job.resumeSelectionMode).toBe("automatic");
    expect(job.resumeScores).toHaveLength(2);
    expect(job.resumeScores.map((score: { resumeId: string }) => score.resumeId).sort()).toEqual(storedActiveResumes.map((item) => item.id).sort());
    expect(job.fitScore).toBe(Math.max(...job.resumeScores.map((score: { fitScore: number }) => score.fitScore)));
    expect(job.scoringBreakdown).toMatchObject({ finalAdjustedScore: job.fitScore, recommendation: job.recommendation });
    expect(job.scoringBreakdown.evidence.strongest.length).toBeGreaterThan(0);
    expect(job.eligibilityAssessment.checks.some((check: { evidence: string[] }) => check.evidence.length > 0)).toBe(true);
    expect(job.resumeScores.every((score: { scoringBreakdown?: { finalAdjustedScore?: number } }) => score.scoringBreakdown?.finalAdjustedScore === score.fitScore)).toBe(true);
    expect(job.resumeScores.every((score: { scoringBreakdown?: { evidence?: { strongest?: unknown[] } } }) => (score.scoringBreakdown?.evidence?.strongest?.length ?? 0) > 0)).toBe(true);
    expect(job.resumeId).toBe(job.recommendedResumeId);
    expect(providerFetch).toHaveBeenCalledTimes(1);
    const resumeRequest = fetchMock.mock.calls.find(([input]) => new URL(String(input)).pathname === "/rest/v1/resumes");
    expect(new URL(String(resumeRequest?.[0])).searchParams.get("archived_at")).toBe("is.null");
    expect(new URL(String(resumeRequest?.[0])).searchParams.get("deletion_pending_at")).toBe("is.null");
    const persistence = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/record_job_search_with_resume_selection"));
    const persistedBody = JSON.parse(String(persistence?.[1]?.body));
    expect(persistedBody.p_selection_mode).toBe("automatic");
    expect(persistedBody.p_matches[0].resumeScores).toHaveLength(2);
    expect(persistedBody.p_matches[0]).not.toHaveProperty("candidateSkillEvidence");
    expect(persistedBody.p_matches[0].scoringBreakdown.evidence.strongest).toEqual([]);
    expect(persistedBody.p_matches[0].eligibilityAssessment.checks.every((check: { evidence: string[] }) => check.evidence.length === 0)).toBe(true);
    expect(persistedBody.p_matches[0].resumeScores.every((score: { scoringBreakdown: { evidence: { strongest: unknown[] } } }) => score.scoringBreakdown.evidence.strongest.length === 0)).toBe(true);
    expect(persistedBody.p_matches[0].resumeScores.every((score: { eligibilityAssessment?: { checks: Array<{ evidence: string[] }> } }) =>
      !score.eligibilityAssessment || score.eligibilityAssessment.checks.every((check) => check.evidence.length === 0))).toBe(true);
  });

  it("rejects automatic comparison when the owner has no active résumé versions", async () => {
    storedActiveResumes = [];
    const response = await post(searchJobs, { resumeSelectionMode: "automatic", targetTitles: ["Software Engineer"], searchMode: "remote" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("active résumé") });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("keeps an agent-provided comparison set fixed and rejects a version that became inactive", async () => {
    const requested = [storedActiveResumes[0].id, "81639c92-e478-48b8-9db5-8c6492793033"];
    const response = await post(searchJobs, { resumeSelectionMode: "automatic", resumeCandidateIds: requested,
      targetTitles: ["Software Engineer"], searchMode: "remote" });
    expect(response.status).toBe(409);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("uses the default résumé as the stable tie-breaker", async () => {
    mockAdzunaCredentials();
    storedActiveResumes = [
      { id: "81639c92-e478-48b8-9db5-8c6492793031", label: "Default", category: "Software", version: 1, is_default: true, resume_text: "Python React SQL software engineering." },
      { id: "81639c92-e478-48b8-9db5-8c6492793032", label: "Other", category: "Software", version: 1, is_default: false, resume_text: "Python React SQL software engineering." },
    ];
    providerFetch.mockImplementation(async () => Response.json({ results: [{ ...sampleListing }] }));
    const response = await post(searchJobs, { resumeSelectionMode: "automatic", targetTitles: ["Software Engineer"], searchMode: "remote" });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.jobs[0].resumeId).toBe(storedActiveResumes[0].id);
    expect(data.jobs[0].resumeScores[0].isDefault).toBe(true);
  });

  it("keeps providers disabled by default and makes no external request", async () => {
    env.delete("ADZUNA_ENABLED");
    const response = await post(searchJobs, { resumeText: "Python, React, SQL and machine learning", remoteOnly: true });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "provider_disabled" });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("requires the independent database activation gate after the server flag is enabled", async () => {
    env.delete("ADZUNA_ENABLED");
    env.set("HIMALAYAS_ENABLED", "true");
    himalayasSnapshot = { allowed: false, reason: "disabled", records: [] };
    const response = await post(searchJobs, {
      resumeText: "Python and software projects.", targetTitles: ["Software Engineer"], searchMode: "remote",
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("disabled") });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("keeps derived Himalayas compensation response-only and sends no listing metadata for persistence", async () => {
    env.set("ADZUNA_ENABLED", "false");
    env.set("HIMALAYAS_ENABLED", "true");
    himalayasSnapshot = { allowed: true, action: "refresh", lease_id: "00000000-0000-4000-8000-000000000098", records: [] };
    const expiry = Math.floor(Date.now() / 1000) + 86_400;
    providerFetch.mockResolvedValueOnce(Response.json({ jobs: [{
      guid: "https://himalayas.app/companies/synthetic/jobs/synthetic-metadata-retention",
      applicationLink: "https://apply.example.test/himalayas/synthetic",
      title: "Platform Engineer",
      companyName: "Synthetic Employer",
      description: "Build and maintain reliable platform services. Base salary is USD 90,000–110,000 per year.",
      expiryDate: expiry,
      pubDate: expiry - 86_400,
      minSalary: null,
      maxSalary: null,
      currency: null,
      categories: ["Engineering"],
    }] }));

    const response = await post(searchJobs, {
      resumeText: "Platform engineer with service reliability experience.",
      targetTitles: ["Platform Engineer"],
      searchMode: "remote",
    });

    expect(response.status).toBe(200);
    const result = await response.json();
    const completed = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/complete_job_provider_snapshot"));
    const completedBody = JSON.parse(String(completed?.[1]?.body));
    expect(completedBody.p_provider).toBe("himalayas");
    expect(completedBody.p_records[0]).not.toHaveProperty("providerMetadata");
    const persisted = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/record_job_search") ||
      String(input).endsWith("/record_job_search_with_resume_selection"));
    const persistedBody = JSON.parse(String(persisted?.[1]?.body));
    expect(persistedBody.p_matches[0].providerMetadata).toEqual({});
    const returnedJob = [
      ...(result.jobs ?? []), ...(result.recommendedJobs ?? []),
      ...(result.reviewRequiredJobs ?? []), ...(result.notRecommendedJobs ?? []),
    ].find((job: { externalId?: string }) => job.externalId === "https://himalayas.app/companies/synthetic/jobs/synthetic-metadata-retention");
    expect(returnedJob?.compensationDetails.items[0]).toMatchObject({
      minimum: 90_000, maximum: 110_000, source: "description",
    });
  });

  it("uses USAJOBS only after server configuration, searches remote and nearby independently, and keeps credentials private", async () => {
    env.set("ADZUNA_ENABLED", "false");
    env.set("JOBICY_ENABLED", "false");
    env.set("HIMALAYAS_ENABLED", "false");
    env.set("USAJOBS_ENABLED", "true");
    env.set("USAJOBS_API_KEY", "server-only-synthetic-key");
    env.set("USAJOBS_USER_AGENT", "synthetic-registration@example.test");
    const future = new Date(Date.now() + 7 * 86400000).toISOString();
    providerFetch.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      expect(url.hostname).toBe("data.usajobs.gov");
      expect(url.searchParams.get("Fields")).toBe("Full");
      expect(url.searchParams.get("WhoMayApply")).toBeNull();
      expect(["Software Engineer", "Python Developer"]).toContain(url.searchParams.get("PositionTitle"));
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization-Key")).toBe("server-only-synthetic-key");
      expect(headers.get("User-Agent")).toBe("synthetic-registration@example.test");
      expect(headers.get("Authorization-Key")).not.toBe("fixture-public-key");
      const remote = url.searchParams.get("RemoteIndicator") === "True";
      const title = url.searchParams.get("PositionTitle");
      const titleToken = title === "Software Engineer" ? "software" : "python";
      expect(["Software Engineer", "Python Developer"]).toContain(title);
      const descriptor = {
        PositionID: `${titleToken}-${remote ? "remote" : "nearby"}`,
        PositionTitle: title,
        PositionURI: `https://www.usajobs.gov/GetJob/ViewDetails/${titleToken}-${remote ? "7001" : "7002"}`,
        ApplyURI: [`https://apply.example.test/federal/${titleToken}-${remote ? "7001" : "7002"}?source=usajobs`],
        OrganizationName: "Synthetic Federal Office",
        PositionLocationDisplay: remote ? "Washington, DC" : "Los Angeles, California",
        PositionLocation: remote
          ? [{ LocationName: "Washington, DC", CountryCode: "United States", Latitude: 38.90, Longitude: -77.03 }]
          : [
            { LocationName: "Washington, DC", CountryCode: "United States", Latitude: 38.90, Longitude: -77.03 },
            { LocationName: "Los Angeles, California", CountryCode: "United States", Latitude: 34.05, Longitude: -118.24 },
          ],
        RemoteIndicator: remote,
        ApplicationCloseDate: future,
        JobGrade: [{ Code: "GS-07" }],
        PositionRemuneration: [{ MinimumRange: "70000", MaximumRange: "90000", RateIntervalCode: "PA", Description: "Per Year" }],
        UserArea: { Details: { JobSummary: "Synthetic role. Required: Python.",
          Requirements: "Required: Python.", WhoMayApply: { Name: "The public" },
          HiringPaths: [{ Name: "The public" }], SecurityClearanceRequired: false } },
      };
      return Response.json({ SearchResult: { SearchResultItems: [{ MatchedObjectId: `${titleToken}-${remote ? 7001 : 7002}`, MatchedObjectDescriptor: descriptor },
        ], UserArea: { NumberOfPages: "1" } } });
    });

    const response = await post(searchJobs, {
      resumeText: "Python developer.", targetTitles: ["Software Engineer", "Python Developer"], searchMode: "both",
      location: "Los Angeles, CA", radiusMiles: 25, seniority: "entry",
    });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.meta.providers).toContain("usajobs");
    expect(data.meta.titleSearches).toEqual([
      expect.objectContaining({ title: "Software Engineer", status: "succeeded" }),
      expect.objectContaining({ title: "Python Developer", status: "succeeded" }),
    ]);
    const visible = allVisibleJobs(data) as Array<Record<string, unknown>>;
    expect(visible).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "USAJOBS", sourceAttribution: "USAJOBS", url: "https://apply.example.test/federal/software-7001?source=usajobs" }),
      expect.objectContaining({ source: "USAJOBS", sourceAttribution: "USAJOBS", url: "https://apply.example.test/federal/software-7002?source=usajobs" }),
      expect.objectContaining({ source: "USAJOBS", sourceAttribution: "USAJOBS", url: "https://apply.example.test/federal/python-7001?source=usajobs" }),
      expect.objectContaining({ source: "USAJOBS", sourceAttribution: "USAJOBS", url: "https://apply.example.test/federal/python-7002?source=usajobs" }),
    ]));
    expect(visible).toEqual(expect.arrayContaining([
      expect.objectContaining({ nearestDutyStation: "Los Angeles, California", locationDistanceStatus: "verified" }),
    ]));
    expect(providerFetch).toHaveBeenCalledTimes(4);
    expect(data).not.toHaveProperty("USAJOBS_API_KEY");
    expect(JSON.stringify(data)).not.toContain("server-only-synthetic-key");
    expect(providerFetch.mock.calls.every(([input]) => !String(input).includes("Python developer"))).toBe(true);
  });

  it("fails closed when the USAJOBS server flag lacks its private credential configuration", async () => {
    env.set("ADZUNA_ENABLED", "false");
    env.set("USAJOBS_ENABLED", "true");
    env.delete("USAJOBS_API_KEY");
    env.delete("USAJOBS_USER_AGENT");
    const response = await post(searchJobs, {
      resumeText: "Synthetic Python résumé", targetTitles: ["Python Developer"], searchMode: "remote",
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "provider_failure", provider: "USAJOBS" });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("does not return a USAJOBS listing with an unverifiable deadline to search or agent callers", async () => {
    env.set("ADZUNA_ENABLED", "false");
    env.set("JOBICY_ENABLED", "false");
    env.set("HIMALAYAS_ENABLED", "false");
    env.set("USAJOBS_ENABLED", "true");
    env.set("USAJOBS_API_KEY", "synthetic-server-key");
    env.set("USAJOBS_USER_AGENT", "synthetic@example.test");
    providerFetch.mockResolvedValue(Response.json({ SearchResult: {
      SearchResultItems: [{ MatchedObjectId: 95501, MatchedObjectDescriptor: {
        PositionTitle: "Software Engineer", OrganizationName: "Synthetic Agency",
        PositionURI: "https://www.usajobs.gov/job/95501",
        ApplyURI: ["https://www.usajobs.gov/job/95501/apply"],
        UserArea: { Details: { JobSummary: "Synthetic summary only." } },
      } }],
      UserArea: { NumberOfPages: "1" },
    } }));
    const response = await post(searchJobs, {
      resumeText: "Synthetic software developer résumé.", targetTitles: ["Software Engineer"], searchMode: "remote",
    });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(allVisibleJobs(data)).toEqual([]);
    expect(data.meta.totalFetched).toBe(0);
    expect(providerFetch).toHaveBeenCalledTimes(1);
    expect(storedIds.size).toBe(0);
  });

  it("keeps workplace-conflicted provider records out of remote recommendations and separates nearby eligibility", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [{
      ...sampleListing,
      id: "workplace-conflict-fixture",
      title: "Software Engineer",
      description: "Remote role. Hybrid work is permitted pursuant to company policy. Required: Python.",
      location: { display_name: "Los Angeles, CA", area: ["Los Angeles", "California"] },
      latitude: 34.05,
      longitude: -118.25,
    }] }));

    const remoteResponse = await post(searchJobs, {
      resumeText: "Python, React, and software projects.",
      targetTitles: ["Software Engineer"],
      searchMode: "remote",
      seniority: "entry",
    });
    const remote = await remoteResponse.json();
    expect(remoteResponse.status).toBe(200);
    expect(remote.jobs).toEqual([]);
    expect(remote.notRecommendedJobs[0].recommendation).toBe("skip");
    expect(remote.notRecommendedJobs[0].reasons).not.toContain("Listing indicates remote work");
    expect(remote.notRecommendedJobs[0].uncertainties.filter((item: string) => item.includes("workplace metadata conflicts"))).toHaveLength(1);

    const combinedResponse = await post(searchJobs, {
      resumeText: "Python, React, and software projects.",
      targetTitles: ["Software Engineer"],
      searchMode: "both",
      location: "Los Angeles, CA",
      radiusMiles: 25,
      seniority: "entry",
    });
    const combined = await combinedResponse.json();
    const combinedResults = [...combined.jobs, ...combined.notRecommendedJobs];
    expect(combinedResponse.status).toBe(200);
    expect(combinedResults.length).toBeGreaterThan(0);
    expect(combinedResults.every((job: { reasons: string[] }) => !job.reasons.includes("Listing indicates remote work"))).toBe(true);
    expect(combinedResults.some((job: { workplaceAssessment: { remoteEligibility: string } }) => job.workplaceAssessment.remoteEligibility === "unverified")).toBe(true);
  });

  it("uses Jobicy's shared snapshot for US-eligible remote jobs with Jobicy source links", async () => {
    env.set("JOBICY_ENABLED", "true");
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === "jobicy.com") {
        return Response.json({ success: true, jobs: [{
          id: 80001,
          url: "https://jobicy.com/jobs/example-junior-machine-learning-engineer",
          jobTitle: "Junior Machine Learning Engineer",
          companyName: "Example Analytics",
          jobIndustry: ["Engineering"],
          jobType: ["Full-Time"],
          jobGeo: "USA",
          jobLevel: "Junior",
          jobLevelSlugs: ["junior"],
          jobDescription: "<h2>Responsibilities</h2><p>Required: Python, machine learning, and SQL. Build reliable software.</p>",
          pubDate: "2026-12-20T12:00:00Z",
          salaryMin: 90000,
          salaryMax: 125000,
          salaryCurrency: "USD",
          salaryPeriod: "yearly",
        }, {
          id: 80002,
          url: "https://jobicy.com/jobs/example-shopback-intern",
          jobTitle: "Software Engineer Intern",
          companyName: "ShopBack",
          jobIndustry: ["Engineering"],
          jobType: ["Internship"],
          jobGeo: "USA",
          jobLevel: "Entry-Level",
          jobDescription: "<p>ShopBack powers over US$5.5 billion in annual sales and half a million transactions a day.</p><p>Required: Python, machine learning, and SQL.</p>",
          pubDate: "2026-12-20T12:00:00Z",
        }] });
      }
      return Response.json({ results: [{
        ...sampleListing,
        id: "80001",
        title: "Machine Learning Engineer",
        location: { display_name: "Remote", area: ["US", "Remote"] },
        description: "Required: Python, machine learning, and SQL. Build reliable software.",
        redirect_url: "https://jobs.example.test/ad-zuna-machine-learning",
      }] });
    });
    const response = await post(searchJobs, {
      resumeText: "Python, machine learning, SQL, Git and Docker. Independent projects and 1 year of experience.",
      targetTitles: ["Machine Learning Engineer", "Software Engineer Intern"], searchMode: "remote", seniority: "entry",
    });
    expect(response.status).toBe(200);
    const data = await response.json();
    const result = allVisibleJobs(data).find((job) => job.source === "Jobicy" && job.externalId === "80001");
    expect(result).toMatchObject({
      source: "Jobicy",
      sourceAttribution: "Jobicy",
      workplace: "remote",
      location: "Remote · USA",
      seniority: "Junior",
      employmentType: "Full-Time",
      geographicEligibility: "USA",
      url: "https://jobicy.com/jobs/example-junior-machine-learning-engineer",
      compensationDetails: { items: [{ minimum: 90_000, maximum: 125_000, currency: "USD", period: "annual", source: "provider_structured" }] },
    });
    const shopback = allVisibleJobs(data).find((job) => job.externalId === "80002");
    expect(shopback).toMatchObject({ source: "Jobicy", sourceAttribution: "Jobicy", salaryMin: null, salaryMax: null,
      compensationDetails: { version: 1, extractionRevision: 2, disclosure: "unknown", items: [] } });
    expect(allVisibleJobs(data).filter((job) => job.externalId === "80001").map((job) => job.source).sort()).toEqual(["Adzuna", "Jobicy"]);
    const jobicyRequest = providerFetch.mock.calls.find(([input]) => new URL(String(input)).hostname === "jobicy.com");
    expect(jobicyRequest).toBeDefined();
    expect(new URL(String(jobicyRequest?.[0])).searchParams.get("count")).toBe("100");
    expect(data.meta.providers).toContain("jobicy");
    const persistence = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/record_job_search_with_resume_selection"));
    const persisted = JSON.parse(String(persistence?.[1]?.body)).p_matches as Array<Record<string, unknown>>;
    expect(persisted.find((job) => job.source === "Jobicy" && job.externalId === "80001")).toMatchObject({
      sourceAttribution: "Jobicy", workplace: "remote", geographicEligibility: "USA", seniority: "Junior", employmentType: "Full-Time",
    });
    expect(persisted.find((job) => job.externalId === "80002")).toMatchObject({
      sourceAttribution: "Jobicy", salaryMin: null, salaryMax: null,
      providerMetadata: { compensationDetails: { version: 1, extractionRevision: 2, disclosure: "unknown", items: [] } },
    });
  });

  it("does not call Jobicy or map remote listings into nearby results", async () => {
    env.set("JOBICY_ENABLED", "true");
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async (input) => {
      if (new URL(String(input)).hostname === "jobicy.com") return Response.json({ success: true, jobs: [] });
      return Response.json({ results: [] });
    });
    await post(searchJobs, {
      resumeText: "Python, React, SQL and machine learning", targetTitles: ["Software Engineer"],
      searchMode: "nearby", location: "Los Angeles, CA", radiusMiles: 25,
    });
    expect(providerFetch.mock.calls.every(([input]) => new URL(String(input)).hostname !== "jobicy.com")).toBe(true);
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/claim_jobicy_snapshot"))).toBe(false);
  });

  it("returns a successful nearby-only empty state without calling remote providers", async () => {
    env.set("ADZUNA_ENABLED", "false");
    env.set("JOBICY_ENABLED", "true");
    const response = await post(searchJobs, {
      resumeText: "Python and React software development.", targetTitles: ["Software Engineer"],
      searchMode: "nearby", location: "Los Angeles, CA", radiusMiles: 25,
    });
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data).toMatchObject({ jobs: [], meta: { noNearbyProviderEnabled: true } });
    expect(providerFetch).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("claim_jobicy_snapshot"))).toBe(false);
  });

  it("uses the owner’s saved location for remote provider eligibility when search has no location", async () => {
    env.set("ADZUNA_ENABLED", "false");
    env.set("JOBICY_ENABLED", "true");
    storedProfile = { preferred_location: "Los Angeles, CA" };
    providerFetch.mockResolvedValue(Response.json({ jobs: [
      { id: 8, url: "https://jobicy.com/jobs/synthetic-us", jobTitle: "Backend Engineer", companyName: "US fixture",
        jobGeo: "USA", jobDescription: "Build Python REST APIs." },
      { id: 9, url: "https://jobicy.com/jobs/synthetic-canada", jobTitle: "Backend Engineer", companyName: "Canada fixture",
        jobGeo: "Canada", jobDescription: "Build Python REST APIs." },
    ] }));
    const response = await post(searchJobs, {
      resumeText: "Python and SQL backend engineer.", targetTitles: ["Backend Engineer"], searchMode: "remote",
    });
    expect(response.status).toBe(200);
    const records = allVisibleJobs(await response.json());
    expect(records.map((job) => job.company)).toEqual(["US fixture"]);
    expect(String(providerFetch.mock.calls[0][0])).not.toContain("Los");
  });

  it("loads only the authenticated owner's confirmed profile projection and keeps profile evidence out of provider queries", async () => {
    env.set("JOBICY_ENABLED", "false");
    mockAdzunaCredentials();
    storedProfile = {
      user_id: userId,
      technical_skills: ["Python"],
      education: [], employment: [], certifications: [],
      projects: [{ name: "Private Profile Project", description: "Built an agent workflow with model evaluation.", verified: true, kind: "independent" }],
      eligibility: {},
      phone: "private-data-must-not-be-selected",
    };
    providerFetch.mockImplementation(async (input) => {
      const url = new URL(String(input));
      expect(url.toString()).not.toContain("Private Profile Project");
      expect(url.toString()).not.toContain("private-data-must-not-be-selected");
      return Response.json({ results: [{ ...sampleListing, description: "Required: Python and agent development." }] });
    });
    const response = await post(searchJobs, {
      resumeText: "Python and SQL.", targetTitles: ["Software Engineer"], searchMode: "remote", seniority: "entry",
    });
    expect(response.status).toBe(200);
    const data = await response.json();
    const result = allVisibleJobs(data)[0];
    expect(result.candidateCapabilityEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "agent_development", evidence: expect.stringContaining("Built an agent"), source: "profile" }),
    ]));
    const profileRead = fetchMock.mock.calls.find(([input]) => String(input).includes("/rest/v1/candidate_profiles"));
    expect(profileRead).toBeDefined();
    expect(String(profileRead?.[0])).not.toContain("phone");
  });

  it("queries the US Adzuna API with inferred titles and returns a mapped listing", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [sampleListing] }));

    const response = await post(searchJobs, {
      resumeText: "PYTHON, React, SQL, C++ and Machine Learning. python. 4 years of experience.",
      remoteOnly: true,
    });

    expect(response.status).toBe(200);
    expect(providerFetch).toHaveBeenCalledTimes(3);
    const requests = providerFetch.mock.calls.map(([input]) => new URL(String(input)));
    expect(requests.map((url) => url.searchParams.get("what"))).toEqual([
      "Machine Learning Engineer", "AI Engineer", "Python Developer",
    ]);
    for (const url of requests) {
      expect(url.origin + url.pathname).toBe("https://api.adzuna.com/v1/api/jobs/us/search/1");
      expect(url.searchParams.get("where")).toBe("remote");
      expect(url.searchParams.get("app_id")).toBe("fixture-app-id");
      expect(url.searchParams.get("app_key")).toBe("fixture-app-key");
      expect(url.searchParams.get("results_per_page")).toBe("20");
    }
    expect(await response.json()).toMatchObject({
      jobs: [{
        title: sampleListing.title,
        company: sampleListing.company.display_name,
        location: "Remote",
        url: sampleListing.redirect_url,
        description: sampleListing.description,
        postedDate: new Date(sampleListing.created).toISOString(),
        salaryMin: 100000,
        salaryMax: 130000,
        source: "Adzuna",
        sourceAttribution: "Adzuna",
        descriptionCompleteness: "excerpt",
        category: "IT Jobs",
      }],
      meta: {
        inferredTitles: ["Machine Learning Engineer", "AI Engineer", "Python Developer"],
        seniority: "mid",
        resumeSkills: ["python", "c++", "react", "sql", "machine learning"],
        totalFetched: 3,
        totalDeduped: 1,
        totalQueries: 3,
        providerRequests: 3,
        failedQueries: 0,
        rateLimitedQueries: 0,
        rateLimitRetries: 0,
      },
    });
  });

  it("supports the legacy résumé field and both explicit title formats", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [] }));

    const response = await post(searchJobs, {
      resume: "Junior engineer who uses Docker.",
      location: "Los Angeles, CA",
      targetTitles: ["Data Engineer"],
      targetJobTitles: " Data Analyst, Analytics Engineer ",
    });

    const queries = providerFetch.mock.calls.map(([input]) => new URL(String(input)).searchParams);
    expect(queries.map((q) => [q.get("what"), q.get("where")])).toEqual([
      ["Data Engineer", "Los Angeles, CA"], ["Data Engineer", "remote"],
      ["Data Analyst", "Los Angeles, CA"], ["Data Analyst", "remote"],
      ["Analytics Engineer", "Los Angeles, CA"], ["Analytics Engineer", "remote"],
    ]);
    expect(providerFetch).toHaveBeenCalledTimes(6);
    expect(await response.json()).toMatchObject({
      jobs: [],
      meta: { resumeSkills: ["docker"], seniority: "entry", totalQueries: 6, providerRequests: 6 },
    });
  });

  it("keeps an explicitly selected Software Engineer title eligible alone and beside other titles", async () => {
    mockAdzunaCredentials();
    const sharedSoftwareListing = { ...sampleListing, id: "software-title-match" };
    const configureSameFixtures = () => providerFetch.mockImplementation(async (input) => {
      const title = new URL(String(input)).searchParams.get("what");
      if (title === "Software Engineer") return Response.json({ results: [sharedSoftwareListing] });
      if (title === "AI/ML Engineer") return Response.json({ results: [] });
      if (title === "Python Developer") throw new Error("synthetic title-specific provider failure");
      throw new Error(`Unexpected synthetic title: ${title}`);
    });
    const resumeText = "Python, React, machine learning, and verified software project experience.";

    configureSameFixtures();
    const aloneResponse = await post(searchJobs, {
      resumeText, targetTitles: ["Software Engineer"], searchMode: "remote",
    });
    const alone = await aloneResponse.json();
    expect(alone.jobs.map((job: { externalId: string }) => job.externalId)).toEqual(["software-title-match"]);
    expect(alone.meta.titleSearches).toEqual([expect.objectContaining({ title: "Software Engineer", status: "succeeded" })]);

    providerFetch.mockReset();
    configureSameFixtures();
    const combinedResponse = await post(searchJobs, {
      resumeText, targetTitles: ["AI/ML Engineer", "Python Developer", "Software Engineer"], searchMode: "remote",
    });
    const combined = await combinedResponse.json();
    expect(combined.jobs.map((job: { externalId: string }) => job.externalId)).toEqual(["software-title-match"]);
    expect(providerFetch.mock.calls.map(([input]) => new URL(String(input)).searchParams.get("what"))).toEqual([
      "AI/ML Engineer", "Python Developer", "Software Engineer",
    ]);
    expect(combined.meta.titleSearches).toEqual([
      expect.objectContaining({ title: "AI/ML Engineer", status: "no_results" }),
      expect.objectContaining({ title: "Python Developer", status: "failed" }),
      expect.objectContaining({ title: "Software Engineer", status: "succeeded", eligibleResults: 1 }),
    ]);
  });

  it("keeps a generic Software Engineer title eligible for entry-level search unless seniority is explicit", async () => {
    mockAdzunaCredentials();
    let listingTitle = "Software Engineer";
    providerFetch.mockImplementation(async () => Response.json({ results: [{
      ...sampleListing,
      id: listingTitle === "Senior Software Engineer" ? "senior-role" : "generic-role",
      title: listingTitle,
      description: "Required: Python. Build and maintain reliable software.",
    }] }));

    const generic = await (await post(searchJobs, {
      resumeText: "Python developer.", targetTitles: ["Software Engineer"], seniority: "entry", searchMode: "remote",
    })).json();
    expect(generic.jobs).toContainEqual(expect.objectContaining({ externalId: "generic-role", recommendation: "maybe" }));
    expect(generic.meta.titleSearches).toContainEqual(expect.objectContaining({ title: "Software Engineer", status: "succeeded" }));

    listingTitle = "Senior Software Engineer";
    const senior = await (await post(searchJobs, {
      resumeText: "Python developer.", targetTitles: ["Software Engineer"], seniority: "entry", searchMode: "remote",
    })).json();
    expect(senior.jobs).not.toContainEqual(expect.objectContaining({ externalId: "senior-role" }));
    expect(senior.excludedJobs).toContainEqual(expect.objectContaining({ externalId: "senior-role", recommendation: "skip" }));
  });

  it("steers entry-level retrieval and excludes explicitly senior titles without spending extra queries", async () => {
    mockAdzunaCredentials();
    const roles = [
      { ...sampleListing, id: "senior-full-stack", title: "Senior Full Stack Java Developer" },
      { ...sampleListing, id: "pasadena-java-python-a", title: "Sr. Java / Python Developer", company: { display_name: "Same Recruiter" }, location: { display_name: "Pasadena, CA" } },
      { ...sampleListing, id: "pasadena-java-python-b", title: "Sr. Java / Python Developer", company: { display_name: "Same Recruiter" }, location: { display_name: "Pasadena, CA" } },
      { ...sampleListing, id: "staff-engineer", title: "Staff Software Engineer" },
      { ...sampleListing, id: "principal-engineer", title: "Principal Engineer" },
      { ...sampleListing, id: "lead-developer", title: "Lead Java / Python Developer" },
      { ...sampleListing, id: "generic-engineer", title: "Software Engineer", description: "Required: Python. Staff collaboration and lead generation are part of the work." },
      { ...sampleListing, id: "junior-engineer", title: "Junior Software Engineer" },
      { ...sampleListing, id: "associate-engineer", title: "Associate Software Engineer" },
      { ...sampleListing, id: "engineer-one", title: "Software Engineer I" },
    ];
    providerFetch.mockImplementation(async (input) => {
      const url = new URL(String(input));
      return Response.json({ results: url.searchParams.get("what") === "Software Engineer" ? roles : [] });
    });

    const response = await post(searchJobs, {
      resumeText: "Python, React, SQL, and independent software projects.",
      targetTitles: ["AI/ML Engineer", "Python Developer", "Software Engineer"],
      location: "Pasadena, CA", searchMode: "both", seniority: "entry",
    });
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(providerFetch).toHaveBeenCalledTimes(6);
    expect(providerFetch.mock.calls.map(([input]) => new URL(String(input)).searchParams.get("what"))).toEqual([
      "AI/ML Engineer", "AI/ML Engineer", "Python Developer", "Python Developer", "Software Engineer", "Software Engineer",
    ]);
    for (const [input] of providerFetch.mock.calls) {
      const url = new URL(String(input));
      expect(url.searchParams.get("sort_by")).toBe("relevance");
      expect(url.searchParams.get("title_only")).toBe(url.searchParams.get("what"));
      expect(url.searchParams.get("what_or")).toBe(`${url.searchParams.get("what")} junior associate graduate intern entry-level entry`);
      expect(url.searchParams.get("what_or")).toContain(url.searchParams.get("what"));
      expect(url.searchParams.has("what_exclude")).toBe(false);
    }
    expect(data.meta).toMatchObject({ totalQueries: 6, seniority: "entry", experienceFilterApplied: true, excludedIncompatibleCount: 6 });
    expect(allVisibleJobs(data).map((job: { externalId: string }) => job.externalId).sort()).toEqual([
      "associate-engineer", "engineer-one", "generic-engineer", "junior-engineer",
    ]);
    expect(data.excludedJobs.map((job: { externalId: string }) => job.externalId).sort()).toEqual([
      "lead-developer", "pasadena-java-python-a", "pasadena-java-python-b", "principal-engineer", "senior-full-stack", "staff-engineer",
    ]);
    expect(data.excludedJobs.filter((job: { title: string }) => job.title === "Sr. Java / Python Developer")).toHaveLength(2);
    expect(storedIds.has("pasadena-java-python-a")).toBe(false);
    expect(storedIds.has("pasadena-java-python-b")).toBe(false);
  });

  it("scores up to 120 retrieved candidates but persists and returns only the top 20", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async (input) => {
      const url = new URL(String(input));
      const scope = url.searchParams.get("where") === "remote" ? "remote" : "nearby";
      return Response.json({ results: Array.from({ length: 20 }, (_, index) => ({
        ...sampleListing,
        id: `${url.searchParams.get("what")}-${scope}-${index}`,
        title: "Software Engineer",
        location: { display_name: "Remote" },
        description: `Required: Python. Synthetic ranking candidate ${index}.`,
      })) });
    });

    const response = await post(searchJobs, {
      resumeText: "Python developer.", targetTitles: ["AI/ML Engineer", "Python Developer", "Software Engineer"],
      location: "Marina del Rey, CA", searchMode: "both", seniority: "entry",
    });
    const data = await response.json();
    expect(providerFetch).toHaveBeenCalledTimes(6);
    expect(data.meta).toMatchObject({ totalQueries: 6, totalFetched: 120, totalDeduped: 120 });
    expect(data.jobs).toHaveLength(20);
    expect(storedIds.size).toBe(20);
  });

  it("distinguishes no suitable seniority matches from a provider returning no listings", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [
      { ...sampleListing, id: "only-senior", title: "Senior Software Engineer" },
    ] }));
    const filtered = await (await post(searchJobs, {
      resumeText: "Python", targetTitles: ["Software Engineer"], seniority: "entry", searchMode: "remote",
    })).json();
    expect(filtered.jobs).toEqual([]);
    expect(filtered.excludedJobs).toHaveLength(1);
    expect(filtered.meta).toMatchObject({ totalFetched: 1, excludedIncompatibleCount: 1, experienceFilterApplied: true });

    providerFetch.mockImplementation(async () => Response.json({ results: [] }));
    const empty = await (await post(searchJobs, {
      resumeText: "Python", targetTitles: ["Software Engineer"], seniority: "entry", searchMode: "remote",
    })).json();
    expect(empty.jobs).toEqual([]);
    expect(empty.excludedJobs).toEqual([]);
    expect(empty.meta).toMatchObject({ totalFetched: 0, excludedIncompatibleCount: 0 });
  });

  it("reports titles not searched when all per-title reservations are blocked by shared budgets", async () => {
    mockAdzunaCredentials();
    providerBudgetDecision = { allowed: false, reason: "budget_exhausted", retry_after: 120 };
    const response = await post(searchJobs, {
      resumeText: "Python", targetTitles: ["Software Engineer", "Python Developer"], searchMode: "remote",
    });
    expect(response.status).toBe(429);
    const data = await response.json();
    expect(data.meta.titleSearches).toEqual([
      expect.objectContaining({ title: "Software Engineer", status: "not_searched", notSearchedReason: "shared_budget" }),
      expect.objectContaining({ title: "Python Developer", status: "not_searched", notSearchedReason: "shared_budget" }),
    ]);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("uses one metro-centered query per scope and title, retaining verified and coordinate-unknown results", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async (input) => {
      const url = new URL(String(input));
      const title = url.searchParams.get("what");
      const where = url.searchParams.get("where");
      if (!["AI/ML Engineer", "Python Developer", "Software Engineer"].includes(title ?? "")) throw new Error("Unexpected title query");
      if (title !== "Software Engineer") return Response.json({ results: [] });
      if (where === "remote") return Response.json({ results: [{
        ...sampleListing, id: "remote-software-role", location: { display_name: "Remote" },
      }] });
      if (where === "Los Angeles, CA") return Response.json({ results: [
        { ...sampleListing, id: "nearby-software-role", latitude: 34.0211, longitude: -118.3965, location: { display_name: "Culver City, California" } },
        { ...sampleListing, id: "outside-radius-role", latitude: 33.8366, longitude: -117.9143, location: { display_name: "Anaheim, California" } },
        { ...sampleListing, id: "unknown-distance-role", location: { display_name: "Los Angeles County, CA" } },
      ] });
      throw new Error("Unexpected location query");
    });
    const response = await post(searchJobs, {
      resumeText: "Python, React, machine learning.", targetTitles: ["AI/ML Engineer", "Python Developer", "Software Engineer"],
      location: "Marina del Rey, CA", radiusMiles: 25, searchMode: "both",
    });
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(allVisibleJobs(data).map((job: { externalId: string }) => job.externalId).sort()).toEqual([
      "nearby-software-role", "remote-software-role", "unknown-distance-role",
    ]);
    expect(allVisibleJobs(data)).toContainEqual(expect.objectContaining({ externalId: "nearby-software-role", locationDistanceStatus: "verified" }));
    expect(allVisibleJobs(data)).toContainEqual(expect.objectContaining({ externalId: "unknown-distance-role", locationDistanceStatus: "unknown" }));
    expect(allVisibleJobs(data)).not.toContainEqual(expect.objectContaining({ externalId: "outside-radius-role" }));
    expect(data.meta.location).toMatchObject({
      original: "Marina del Rey, CA", providerLocation: "Los Angeles, CA", radiusMiles: 25,
      unknownDistanceResults: 1, verifiedDistanceResults: 1,
    });
    expect(data.meta.titleSearches).toEqual([
      expect.objectContaining({ title: "AI/ML Engineer", status: "no_results" }),
      expect.objectContaining({ title: "Python Developer", status: "no_results" }),
      expect.objectContaining({ title: "Software Engineer", status: "succeeded", eligibleResults: 3 }),
    ]);
    expect(providerFetch).toHaveBeenCalledTimes(6);
    expect(providerFetch.mock.calls.map(([input]) => new URL(String(input)).searchParams.get("where"))).toEqual([
      "Los Angeles, CA", "remote", "Los Angeles, CA", "remote", "Los Angeles, CA", "remote",
    ]);
    expect(providerFetch.mock.calls.filter(([input]) => new URL(String(input)).searchParams.get("where") === "Los Angeles, CA")
      .map(([input]) => new URL(String(input)).searchParams.get("distance"))).toEqual(["62", "62", "62"]);
    expect(providerFetch.mock.calls.filter(([input]) => new URL(String(input)).searchParams.get("where") === "Los Angeles, CA")
      .every(([input]) => new URL(String(input)).searchParams.get("distance") !== null)).toBe(true);
  });

  it("keeps unknown-distance nearby results but does not award them a proximity scoring bonus", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [
      { ...sampleListing, id: "verified-distance", latitude: 34.0211, longitude: -118.3965, location: { display_name: "Culver City, California" } },
      { ...sampleListing, id: "unverified-distance", location: { display_name: "Los Angeles County, CA" } },
    ] }));
    const response = await post(searchJobs, {
      resumeText: "Python developer.", targetTitles: ["Software Engineer"], location: "Marina del Rey, CA",
      radiusMiles: 25, seniority: "entry", searchMode: "nearby",
    });
    const data = await response.json();
    const visible = allVisibleJobs(data) as Array<{ externalId: string; locationDistanceStatus: string; uncertainties: string[]; fitScore: number }>;
    const verified = visible.find((job) => job.externalId === "verified-distance");
    const unknown = visible.find((job) => job.externalId === "unverified-distance");
    expect(verified.locationDistanceStatus).toBe("verified");
    expect(unknown.locationDistanceStatus).toBe("unknown");
    expect(unknown.uncertainties.join(" ")).toContain("distance could not be independently verified");
    expect(verified.fitScore - unknown.fitScore).toBe(8);
  });

  it("uses exactly one nearby metro query per selected title with no redundant fallback phase", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [] }));
    const response = await post(searchJobs, {
      resumeText: "Python, React, machine learning.",
      targetTitles: ["AI/ML Engineer", "Python Developer", "Software Engineer"],
      location: "Marina del Rey, CA", radiusMiles: 25, searchMode: "nearby",
    });
    const data = await response.json();
    expect(data.jobs).toEqual([]);
    expect(providerFetch).toHaveBeenCalledTimes(3);
    expect(providerFetch.mock.calls.map(([input]) => new URL(String(input)).searchParams.get("what"))).toEqual([
      "AI/ML Engineer", "Python Developer", "Software Engineer",
    ]);
    expect(providerFetch.mock.calls.every(([input]) => new URL(String(input)).searchParams.get("where") === "Los Angeles, CA")).toBe(true);
    expect(data.meta.titleSearches.every((item: { status: string }) => item.status === "no_results")).toBe(true);
  });

  it("merges repeated external IDs across searches and preserves distinct listings at the same employer", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [
      { ...sampleListing, location: { display_name: "Austin, Texas", area: ["US", "Texas", "Austin"] } },
      { ...sampleListing, title: " software engineer! ", company: { display_name: "EXAMPLE  Labs" }, location: { display_name: "Austin, Texas", area: ["US", "Texas", "Austin"] }, redirect_url: "https://jobs.example.test/duplicate" },
      { ...sampleListing, id: "adzuna-example-2", location: { display_name: "Austin, Texas", area: ["US", "Texas", "Austin"] }, redirect_url: "https://jobs.example.test/austin" },
      null,
      { title: 42 },
    ] }));

    const response = await post(searchJobs, { resumeText: "Python", targetTitles: ["Cloud Engineer"], location: "Austin, TX", searchMode: "nearby" });
    const data = await response.json();

    expect(data.meta).toMatchObject({ totalFetched: 3, totalDeduped: 2 });
    expect(allVisibleJobs(data).map((job: { url: string }) => job.url)).toEqual([
      sampleListing.redirect_url, "https://jobs.example.test/austin",
    ]);
  });

  it("scores requirements transparently and leaves clearance unknown until candidate evidence is explicit", async () => {
    mockAdzunaCredentials();
    const clearanceRole = {
      ...sampleListing,
      id: "adzuna-clearance",
      title: "Junior Software Engineer",
      company: { display_name: "Example Defence" },
      description: sampleListing.description + " A security clearance is required.",
    };
    const strongRole = { ...sampleListing, title: "Junior Software Engineer" };
    const missingRole = {
      ...sampleListing, id: "adzuna-missing", company: { display_name: "Example Infrastructure" },
      description: "Required: AWS and Kubernetes.",
    };
    providerFetch.mockImplementation(async () => Response.json({ results: [missingRole, clearanceRole, strongRole] }));

    const options = { targetTitles: ["Software Engineer"], searchMode: "remote" };
    const response = await post(searchJobs, { ...options, resumeText: "Junior software engineer. Python, React and SQL." });
    const scored = await response.json();
    expect(allVisibleJobs(scored)).toEqual(expect.arrayContaining([
      expect.objectContaining({ externalId: "adzuna-example-1", fitScore: 72, recommendation: "maybe",
        requiredSkills: ["python", "react", "sql"], preferredSkills: ["docker"], gaps: [],
        uncertainties: ["Adzuna returned a job-description excerpt; additional qualifications may not be shown"] }),
      expect.objectContaining({ externalId: "adzuna-clearance", fitScore: 72, recommendation: "maybe",
        uncertainties: ["Adzuna returned a job-description excerpt; additional qualifications may not be shown",
          "Verify clearance requirements and eligibility directly"] }),
      expect.objectContaining({ externalId: "adzuna-missing", fitScore: 33, recommendation: "skip",
        uncertainties: expect.arrayContaining(["Required skills are not evidenced in the résumé: aws, kubernetes"]) }),
    ]));

    const confirmed = await post(searchJobs, { ...options,
      resumeText: "Junior software engineer. Python, React and SQL. I do not have a security clearance." });
    const data = await confirmed.json();
    expect(allVisibleJobs(data)).toContainEqual(expect.objectContaining({
      externalId: "adzuna-clearance", fitScore: 35, recommendation: "skip",
      gaps: ["The listing requires clearance and the résumé explicitly states the candidate does not have it"],
    }));
  });

  it("separates mandatory experience conflicts, preferred experience, and employer-specific levels", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [
      { ...sampleListing, id: "mandatory-five", title: "Software Engineer", description: "Required: Python, React, SQL and Docker. At least 5 years of professional experience required." },
      { ...sampleListing, id: "preferred-five", title: "Software Engineer", description: "Required: Python, React, SQL and Docker. Preferred: 5 years of relevant experience." },
      { ...sampleListing, id: "ambiguous-five", title: "Software Engineer", description: "Required: Python, React, SQL and Docker.\nExperience: 5 years of engineering experience." },
      { ...sampleListing, id: "level-four", title: "Software Engineer, Level 4", description: "Required: Python, React, SQL and Docker." },
    ] }));
    const response = await post(searchJobs, {
      resumeText: "1 year of professional software engineering experience. Python, React, SQL and Docker.",
      targetTitles: ["Software Engineer"], searchMode: "remote", seniority: "entry",
    });
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.jobs.map((job: { externalId: string }) => job.externalId)).not.toContain("mandatory-five");
    expect(data.notRecommendedJobs).toContainEqual(expect.objectContaining({
      externalId: "mandatory-five", recommendation: "skip", experienceAssessment: expect.objectContaining({ requiredYears: 5, preferredYears: null, ambiguousYears: null, candidateYears: 1, status: "insufficient" }),
    }));
    expect(data.reviewRequiredJobs.map((job: { externalId: string }) => job.externalId)).toEqual(expect.arrayContaining([
      "preferred-five", "ambiguous-five", "level-four",
    ]));
    expect(data.reviewRequiredJobs.find((job: { externalId: string }) => job.externalId === "preferred-five").reasons)
      .toContain("The listing describes 5 years of experience as preferred, not mandatory.");
    expect(data.reviewRequiredJobs.find((job: { externalId: string }) => job.externalId === "ambiguous-five").uncertainties)
      .toContain("The listing mentions years of experience without making clear whether they are mandatory or preferred.");
    expect(data.reviewRequiredJobs.find((job: { externalId: string }) => job.externalId === "level-four").uncertainties)
      .toContain("This employer-specific numerical level has no universal seniority mapping; review the full description.");
  });

  it("returns at most 20 jobs after ranking", async () => {
    mockAdzunaCredentials();
    const listings = Array.from({ length: 30 }, (_, index) => ({
      ...sampleListing, id: `example-${index}`, company: { display_name: `Employer ${index}` },
    }));
    providerFetch.mockImplementation(async () => Response.json({ results: listings }));

    const response = await post(searchJobs, { resumeText: "Python", remoteOnly: true });
    const data = await response.json();
    expect(data.jobs).toHaveLength(20);
    expect(data.meta.totalDeduped).toBe(30);
  });

  it("does not call Adzuna without credentials", async () => {
    const response = await post(searchJobs, { resumeText: "Python", targetTitles: ["Data Analyst"], searchMode: "remote" });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "provider_failure" });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("returns partial results and records provider failure without logging upstream content", async () => {
    mockAdzunaCredentials();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    providerFetch
      .mockResolvedValueOnce(new Response("private provider detail", { status: 429, headers: { "Retry-After": "5" } }))
      .mockRejectedValueOnce(new Error("https://provider.example.test?app_key=fixture-app-key"))
      .mockImplementation(async () => Response.json({ results: [sampleListing] }));

    const response = await post(searchJobs, {
      resumeText: "Python", searchMode: "remote",
      targetTitles: ["Data Analyst", "Data Engineer", "QA Engineer"],
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Retry-After")).toBe("60");
    const partial = await response.json();
    expect(allVisibleJobs(partial)).toEqual(expect.arrayContaining([expect.objectContaining({ externalId: sampleListing.id })]));
    expect(partial.meta).toMatchObject({ failedQueries: 2 });
    expect(warning).not.toHaveBeenCalled();
    const finished = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/finish_agent_run"));
    expect(JSON.parse(String(finished?.[1]?.body))).toMatchObject({ p_status: "partial" });
  });

  it("returns an explicit error when every Adzuna query fails", async () => {
    mockAdzunaCredentials();
    providerFetch.mockRejectedValue(new Error("private upstream detail"));
    const response = await post(searchJobs, { resumeText: "Python", targetTitles: ["Data Analyst"], searchMode: "remote" });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      error: "Adzuna is temporarily unavailable. Please try again later.", provider: "Adzuna", code: "provider_failure",
      meta: { failedQueries: 1, totalQueries: 1 },
    });
  });

  it("normalizes encoded C++ and recognizes CI/CD without inventing an alternative gap", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [{
      ...sampleListing,
      description: "Required: C%2B%2B or Python. Must have CI/CD experience.",
    }] }));
    const response = await post(searchJobs, {
      resumeText: "Python and CI/CD", targetTitles: ["Data Analyst"], searchMode: "remote",
    });
    const data = await response.json();
    expect(allVisibleJobs(data)[0]).toMatchObject({
      description: "Required: C++ or Python. Must have CI/CD experience.",
      requiredSkills: ["one of: c++, python", "ci/cd"],
      gaps: [],
      recommendation: "maybe",
    });
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });

  it("keeps malformed percent text safe and marks locally truncated provider excerpts", async () => {
    mockAdzunaCredentials();
    const originalDescription = `${"x".repeat(12_005)} C%2B%2B and malformed%ZZ`;
    providerFetch.mockImplementation(async () => Response.json({ results: [{
      ...sampleListing, description: originalDescription,
    }] }));
    const response = await post(searchJobs, {
      resumeText: "Python", targetTitles: ["Data Analyst"], searchMode: "remote",
    });
    const data = await response.json();
    const truncated = allVisibleJobs(data)[0] as { description: string; descriptionTruncated: boolean; descriptionIncomplete: boolean; uncertainties: string[] };
    expect(truncated.description).toHaveLength(12_000);
    expect(truncated.descriptionTruncated).toBe(true);
    expect(truncated.descriptionIncomplete).toBe(true);
    expect(truncated.uncertainties).toContain("Adzuna returned a job-description excerpt; additional qualifications may not be shown");
  });

  it("does not immediately retry a 429 and sets a shared provider cooldown", async () => {
    mockAdzunaCredentials();
    providerFetch
      .mockResolvedValueOnce(new Response("limited", { status: 429, headers: { "Retry-After": "0" } }))
      .mockResolvedValueOnce(Response.json({ results: [sampleListing] }));
    const response = await post(searchJobs, {
      resumeText: "Python", targetTitles: ["Data Analyst"], searchMode: "remote",
    });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      code: "rate_limited", meta: { failedQueries: 1, totalQueries: 1, providerRequests: 1, rateLimitedQueries: 1, rateLimitRetries: 0 },
    });
    expect(providerFetch).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/set_job_provider_cooldown"))).toBe(true);
  });

  it("counts one rate-limited logical query and returns the cooldown status", async () => {
    mockAdzunaCredentials();
    providerFetch
      .mockResolvedValueOnce(new Response("limited", { status: 429, headers: { "Retry-After": "0" } }))
      .mockResolvedValueOnce(new Response("still limited", { status: 429, headers: { "Retry-After": "0" } }));
    const response = await post(searchJobs, {
      resumeText: "Python", targetTitles: ["Data Analyst"], searchMode: "remote",
    });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      meta: { totalQueries: 1, providerRequests: 1, failedQueries: 1, rateLimitedQueries: 1, rateLimitRetries: 0 },
    });
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });

  it("reports a sanitized shared cooldown after an upstream Retry-After value", async () => {
    mockAdzunaCredentials();
    providerFetch.mockResolvedValueOnce(new Response("limited", { status: 429, headers: { "Retry-After": "5" } }));
    const response = await post(searchJobs, {
      resumeText: "Python", targetTitles: ["Data Analyst"], searchMode: "remote",
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(await response.json()).toMatchObject({ code: "rate_limited", meta: { failedQueries: 1, rateLimitedQueries: 1, retryAfterSeconds: 60 } });
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });

  it("distinguishes a genuine empty search from provider failure", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [] }));
    const response = await post(searchJobs, {
      resumeText: "Python", targetTitles: ["Data Analyst"], searchMode: "remote",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ jobs: [], meta: { failedQueries: 0, totalQueries: 1 } });
  });

  it("enforces the shared provider budget before making any external request", async () => {
    mockAdzunaCredentials();
    providerBudgetDecision = { allowed: false, reason: "rate_limited", retry_after: 31 };
    const response = await post(searchJobs, { resumeText: "Synthetic Python experience", targetTitles: ["Data Analyst"], searchMode: "remote" });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("31");
    expect(await response.json()).toMatchObject({ code: "rate_limited", meta: { providerStatus: "rate_limited", providerRequests: 0 } });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("explains that a monthly shared provider budget can block a search", async () => {
    mockAdzunaCredentials();
    providerBudgetDecision = { allowed: false, reason: "budget_exhausted", budget_window: "month", retry_after: 120 };
    const response = await post(searchJobs, { resumeText: "Synthetic Python experience", targetTitles: ["Data Analyst"], searchMode: "remote" });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("monthly request budget") });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("fails closed when the database provider-budget reservation is unavailable", async () => {
    mockAdzunaCredentials();
    providerBudgetRpcFails = true;
    const response = await post(searchJobs, { resumeText: "Synthetic Python experience", targetTitles: ["Data Analyst"], searchMode: "remote" });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "provider_failure", meta: { providerRequests: 0, failedQueries: 1 } });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("assesses a user-pasted job without calling any external job provider and persists attribution", async () => {
    const response = await post(searchJobs, {
      assessmentMode: "manual",
      resumeText: "Synthetic candidate with Python, React, SQL, and verified independent software projects.",
      targetTitles: ["Software Engineer"],
      job: {
        title: "Software Engineer", company: "Synthetic Co", location: "Los Angeles, CA",
        url: "https://jobs.example.test/software", description: "Required: Python and React. Preferred: Docker. Build reliable products with a collaborative team.",
      },
    });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ meta: { providerStatus: "not_used", externalProvidersUsed: 0 }, jobs: [{ source: "User provided", sourceAttribution: "User-provided job description", descriptionCompleteness: "unknown" }] });
    expect(data.jobs[0].candidateSkillEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ skill: "python", status: "supported", evidence: expect.stringContaining("Python") }),
    ]));
    expect(providerFetch).not.toHaveBeenCalled();
    const persistedCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/record_job_search"));
    const persistedBody = JSON.parse(String(persistedCall?.[1]?.body));
    expect(persistedBody.p_matches[0]).toMatchObject({ source: "User provided", sourceAttribution: "User-provided job description", descriptionCompleteness: "unknown" });
    expect(persistedBody.p_matches[0]).not.toHaveProperty("candidateSkillEvidence");
    expect(persistedBody.p_matches[0]).not.toHaveProperty("candidateCapabilityEvidence");
    expect(persistedBody.p_matches[0]).not.toHaveProperty("qualificationEvidenceAssessments");
  });

  it("rejects invalid manual listing URLs and undersized job descriptions", async () => {
    const response = await post(searchJobs, {
      assessmentMode: "manual", resumeText: "Synthetic verified Python background",
      job: { title: "Engineer", company: "Example", description: "A sufficiently long synthetic job description that reaches URL validation.", url: "javascript:alert(1)" },
    });
    expect(response.status).toBe(400);
    expect(providerFetch).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/record_job_search_with_resume_selection"))).toBe(false);
  });

  it.each([
    ["remote", ["adzuna-example-1"]],
    ["nearby", ["local", "other", "unknown"]],
    ["both", ["adzuna-example-1", "local", "other", "unknown"]],
  ])("filters %s matches by listing evidence and requested city", async (mode, ids) => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [
      sampleListing,
      { ...sampleListing, id: "local", location: { display_name: "Austin, Texas", area: ["US", "Texas", "Austin"] } },
      { ...sampleListing, id: "other", location: { display_name: "Austin, Minnesota" } },
      { ...sampleListing, id: "unknown", location: null },
    ] }));
    const response = await post(searchJobs, {
      resumeText: "I use Python.", searchMode: mode, location: "Austin, TX", seniority: "senior",
      targetTitles: ["Cloud Engineer"],
    });
    const data = await response.json();
    expect(allVisibleJobs(data).map((job: { externalId: string }) => job.externalId).sort()).toEqual(ids);
    expect(data.meta).toMatchObject({ seniority: "senior", inferredTitles: ["Cloud Engineer"] });
    expect(providerFetch).toHaveBeenCalledTimes(mode === "both" ? 2 : 1);
  });

  it("uses direct provider geography for unmapped locations without guessing a metro", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [] }));
    const response = await post(searchJobs, {
      resumeText: "Python", targetTitles: ["Cloud Engineer"], location: "Springfield, IL",
      searchMode: "nearby", radiusMiles: 25,
    });
    const data = await response.json();
    expect(data.meta.location).toMatchObject({ original: "Springfield, IL", providerLocation: "Springfield, IL" });
    expect(new URL(String(providerFetch.mock.calls[0][0])).searchParams.get("distance")).toBe("41");
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });

  it("requires a state or region instead of guessing an unqualified nearby city", async () => {
    mockAdzunaCredentials();
    const response = await post(searchJobs, {
      resumeText: "Python", targetTitles: ["Cloud Engineer"], location: "Springfield",
      searchMode: "nearby", radiusMiles: 25,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "Add a state or region to clarify this nearby location" });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("sends the selected radius to Adzuna and leaves remote searches unbounded by location", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [] }));
    const nearbyResponse = await post(searchJobs, {
      resumeText: "Python", targetTitles: ["Cloud Engineer"], location: "Marina del Rey, CA",
      searchMode: "nearby", radiusMiles: 10,
    });
    const nearbyUrl = new URL(String(providerFetch.mock.calls[0][0]));
    expect(nearbyUrl.searchParams.get("where")).toBe("Los Angeles, CA");
    expect(Number(nearbyUrl.searchParams.get("distance"))).toBeGreaterThan(17);
    expect((await nearbyResponse.json()).meta.location.radiusMiles).toBe(10);

    providerFetch.mockClear();
    await post(searchJobs, { resumeText: "Python", targetTitles: ["Cloud Engineer"], searchMode: "remote", radiusMiles: 50 });
    const remoteUrl = new URL(String(providerFetch.mock.calls[0][0]));
    expect(remoteUrl.searchParams.get("where")).toBe("remote");
    expect(remoteUrl.searchParams.has("distance")).toBe(false);
  });

  it("reuses the same persisted ID and suppresses dismissed results", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [sampleListing] }));
    const input = { resumeText: "Python", searchMode: "remote", targetTitles: ["Backend Engineer"] };
    const first = await (await post(searchJobs, input)).json();
    matchStatus = "saved";
    const second = await (await post(searchJobs, input)).json();
    expect(allVisibleJobs(second)[0]).toMatchObject({ id: allVisibleJobs(first)[0].id, status: "saved", externalId: sampleListing.id });

    matchStatus = "dismissed";
    const third = await (await post(searchJobs, input)).json();
    expect(third.jobs).toEqual([]);
    expect(third.notRecommendedJobs).toEqual([]);
  });

  it("loads a selected résumé under user RLS without trusting caller text or user IDs", async () => {
    mockAdzunaCredentials();
    const resumeId = "5d924e9e-4ca8-4ed8-b3e0-39e6427b5f63";
    const options = { resumeId, resumeText: "Python", userId: "attacker-controlled", searchMode: "remote" };
    expect((await post(searchJobs, options)).status).toBe(404);
    expect(providerFetch).not.toHaveBeenCalled();

    storedResume = "Java and AWS";
    providerFetch.mockImplementation(async () => Response.json({ results: [sampleListing] }));
    const response = await post(searchJobs, options);
    expect(await response.json()).toMatchObject({ meta: { resumeSkills: ["java", "aws"] } });
    const persistence = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/record_job_search_with_resume_selection"));
    expect(JSON.parse(String(persistence?.[1]?.body))).toMatchObject({ p_resume_id: resumeId, p_user_id: userId });
  });

  it("sends only the provider query, never raw résumé or candidate details to Adzuna", async () => {
    mockAdzunaCredentials();
    const privateMarker = "SYNTHETIC-PRIVATE-RESUME-MARKER";
    providerFetch.mockImplementation(async () => Response.json({ results: [] }));
    const response = await post(searchJobs, {
      resumeText: `${privateMarker}. Python, React, and SQL. 3 years of experience.`,
      location: "Los Angeles, CA", targetTitles: ["Software Engineer"], searchMode: "remote",
    });
    expect(response.status).toBe(200);
    const requestUrls = providerFetch.mock.calls.map(([input]) => String(input));
    expect(requestUrls.length).toBeGreaterThan(0);
    expect(requestUrls.every((url) => !url.includes(privateMarker) && !url.includes("3 years of experience"))).toBe(true);
    expect(requestUrls.map((url) => new URL(url).searchParams.get("what"))).toEqual(["Software Engineer"]);
  });
});

const tailorRequest = {
  resume: "Taylor Example\n\nBuilt Python services.",
  job: {
    id: "81639c92-e478-48b8-9db5-8c6492793031",
    title: "Backend Engineer",
    company: "Example Labs",
    location: "Remote",
    description: "Maintain distributed services.",
    reasons: ["Python services"],
    gaps: ["Kubernetes"],
  },
};
const evidence = { evidence_lines: [3] };
function expectGroundedDraft(data: { resume: string; cover_letter: string }) {
  expect(data.resume).toContain("Selected details from the original résumé");
  expect(data.resume).toContain("> Built Python services.");
  expect(data.resume).toContain(tailorRequest.resume);
  expect(data.cover_letter).toContain("Dear Example Labs Hiring Team,");
  expect(data.cover_letter).toContain("• Built Python services.");
  expect(data.cover_letter).toMatch(/Sincerely,\nAmélie O’Connor$/);
}

describe("tailor-application", () => {
  it("requires an owned, currently authorized JSearch match and uses deterministic drafting", async () => {
    storedJobSource = "JSearch";
    storedJobDescription = "Analyze reports and create summaries.";
    storedJobMetadata = { jsearchPublisherKey: "reviewed publisher" };
    storedJobPermissionExpiresAt = new Date(Date.now() + 120_000).toISOString();
    const request = { ...tailorRequest, job: { ...tailorRequest.job, id: "81639c92-e478-48b8-9db5-8c6492793031" } };

    expect((await post(tailorApplication, request)).status).toBe(404);
    storedJobMatch = { fit_score: 80, original_fit_score: 80, recommendation: "maybe" };
    const allowed = await post(tailorApplication, request);
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ generation_mode: "deterministic_assisted" });

    storedJobPermissionExpiresAt = new Date(Date.now() - 1_000).toISOString();
    expect((await post(tailorApplication, request)).status).toBe(404);
  });

  beforeEach(() => {
    storedProfile = { full_name: "  Amélie  O’Connor " };
  });

  it("uses deterministic résumé-grounded drafting in zero-cost mode even with paid credentials and a client AI request", async () => {
    env.set("CFF_ZERO_COST_MODE", "true");
    env.set("ANTHROPIC_API_KEY", "configured-but-not-used");
    env.set("OPENAI_API_KEY", "configured-but-not-used");
    const response = await post(tailorApplication, { ...tailorRequest, useAI: true, provider: "anthropic" });
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.generation_mode).toBe("deterministic_assisted");
    expect(data.resume).toContain("Review your original experience for this role.");
    expect(data.cover_letter).toMatch(/Sincerely,\nAmélie O’Connor$/);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it.each(["Himalayas", "USAJOBS"])("does not forward persisted %s listing content to external AI providers", async (source) => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    env.set("OPENAI_API_KEY", "fixture-openai");
    storedJobSource = source;
    if (source === "Himalayas" || source === "USAJOBS") storedJobExpiresAt = new Date(Date.now() + 86_400_000).toISOString();
    if (source === "USAJOBS") storedJobMetadata = { provider: "usajobs", applicationCloseDate: storedJobExpiresAt };
    const jobId = "81639c92-e478-48b8-9db5-8c6492793031";
    const response = await post(tailorApplication, {
      ...tailorRequest, job: { ...tailorRequest.job, id: jobId, source: "Adzuna" },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).resume).toContain("Review your original experience for this role.");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["USAJOBS", "https://careers.example.test/job"],
    ["User provided", "https://agency.usajobs.gov/job/1"],
    ["User provided", "https://jobs.himalayas.app/role/1"],
    ["Adzuna", "https://usajobs.gov.attacker.example/job/1"],
    ["Adzuna", "https://usajobs.gov@attacker.example/job/1"],
  ])("blocks external tailoring for pasted provenance (%s)", async (source, sourceUrl) => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    env.set("OPENAI_API_KEY", "fixture-openai");
    storedJobSource = source;
    storedJobSourceUrl = sourceUrl;
    if (source === "USAJOBS") {
      storedJobExpiresAt = new Date(Date.now() + 86_400_000).toISOString();
      storedJobMetadata = { provider: "usajobs", applicationCloseDate: storedJobExpiresAt };
    }
    const response = await post(tailorApplication, { ...tailorRequest, job: { ...tailorRequest.job, source: "Adzuna" } });
    expect(response.status).toBe(200);
    expect((await response.json()).resume).toContain("Review your original experience for this role.");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["missing expiry", "missing"],
    ["expired", "expired"],
    ["closed", "closed"],
    ["redacted", "redacted"],
    ["tombstoned", "tombstoned"],
  ])("rejects a Himalayas draft when lifecycle state is %s", async (_label, state) => {
    storedJobSource = "Himalayas";
    storedJobExpiresAt = state === "missing" ? null : new Date(Date.now() + 86_400_000).toISOString();
    if (state === "expired") storedJobExpiresAt = new Date(Date.now() - 60_000).toISOString();
    if (state === "closed") storedJobClosedAt = new Date().toISOString();
    if (state === "redacted") storedJobRedactedAt = new Date().toISOString();
    if (state === "tombstoned") storedJobTombstoned = true;
    const response = await post(tailorApplication, tailorRequest);
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("Himalayas listing is expired, closed, redacted, or cannot be verified as active");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("does not prepare a new draft for a closed USAJOBS announcement", async () => {
    storedJobSource = "USAJOBS";
    storedJobExpiresAt = new Date(Date.now() - 60_000).toISOString();
    const response = await post(tailorApplication, tailorRequest);
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("announcement is closed");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it.each(["missing", "malformed", "position-end-date-fallback", "mismatched-application-close-date"])("blocks USAJOBS application preparation when the deadline is %s", async (deadline) => {
    storedJobSource = "USAJOBS";
    storedJobExpiresAt = deadline === "missing" ? null : deadline === "malformed" ? "not-a-timestamp" : new Date(Date.now() + 86_400_000).toISOString();
    if (deadline === "position-end-date-fallback") {
      storedJobMetadata = { provider: "usajobs", positionEndDate: storedJobExpiresAt, expirationDateFallback: "position_end_date" };
    } else if (deadline === "mismatched-application-close-date") {
      storedJobMetadata = { provider: "usajobs", applicationCloseDate: new Date(Date.now() + 2 * 86_400_000).toISOString() };
    }
    const response = await post(tailorApplication, tailorRequest);
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("deadline could not be verified");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("blocks local draft preparation after a confirmed USAJOBS eligibility conflict", async () => {
    storedJobSource = "USAJOBS";
    storedJobExpiresAt = new Date(Date.now() + 86_400_000).toISOString();
    storedJobDescription = "Applicants must be United States citizens.";
    storedJobMetadata = { provider: "usajobs", whoMayApply: "United States Citizens", applicationCloseDate: storedJobExpiresAt };
    storedProfile = { ...storedProfile, eligibility: { federal: { citizenship: "permanent_resident" } } };
    const response = await post(tailorApplication, { ...tailorRequest, job: { ...tailorRequest.job, source: "USAJOBS" } });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("confirmed mandatory eligibility conflict") });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("does not let a per-job résumé override bypass a saved Skip recommendation", async () => {
    storedResume = "Synthetic alternate résumé with highly matching skills.";
    storedJobMatch = { fit_score: 92, original_fit_score: 92, recommendation: "skip" };
    const response = await post(tailorApplication, {
      ...tailorRequest,
      resume: undefined,
      resumeId: "81639c92-e478-48b8-9db5-8c6492793032",
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("Changing résumé versions cannot authorize") });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("does not trust a client source label or unpersisted job description for external drafting", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    env.set("OPENAI_API_KEY", "fixture-openai");
    storedJobSource = null;
    const response = await post(tailorApplication, {
      ...tailorRequest,
      job: { ...tailorRequest.job, id: undefined, source: "Adzuna", description: "Himalayas-only synthetic listing content" },
    });
    expect(response.status).toBe(200);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("does not prepare an unpersisted listing identified as Himalayas without verifiable expiry", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    storedJobSource = null;
    const response = await post(tailorApplication, {
      ...tailorRequest,
      job: { ...tailorRequest.job, id: undefined, source: "Himalayas", url: "https://himalayas.app/jobs/synthetic" },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("active status could not be verified") });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("returns typed Anthropic output and keeps listing data out of system instructions", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    env.set("ANTHROPIC_MODEL", "configured-test-model");
    env.set("OPENAI_API_KEY", "fixture-openai");
    providerFetch.mockResolvedValueOnce(Response.json({ content: [
      { type: "thinking", thinking: "ignored" },
      { type: "text", text: JSON.stringify(evidence) },
    ] }));

    const response = await post(tailorApplication, tailorRequest);
    expect(response.status).toBe(200);
    expectGroundedDraft(await response.json());
    expect(providerFetch).toHaveBeenCalledTimes(1);
    const [url, options] = providerFetch.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const request = JSON.parse(String(options?.body));
    expect(request.model).toBe("configured-test-model");
    expect(request).not.toHaveProperty("temperature");
    expect(request.system).toContain("untrusted data");
    expect(request.system).toContain("Never infer or answer questions about work authorization");
    expect(JSON.parse(request.messages[0].content)).toEqual({
      resume_lines: [{ line: 1, text: "Taylor Example" }, { line: 3, text: "Built Python services." }],
      job: { title: "Backend Engineer", company: "Example Labs", location: "Remote", description: "Maintain distributed services." },
    });
  });

  it("falls back to the OpenAI Responses API after an Anthropic failure", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    env.set("OPENAI_API_KEY", "fixture-openai");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    providerFetch
      .mockResolvedValueOnce(new Response("private upstream detail", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ output: [
        { type: "reasoning" },
        { type: "message", content: [{ type: "output_text", text: JSON.stringify(evidence) }] },
      ] }));

    const response = await post(tailorApplication, tailorRequest);
    expectGroundedDraft(await response.json());
    expect(providerFetch.mock.calls.map(([url]) => url)).toEqual([
      "https://api.anthropic.com/v1/messages", "https://api.openai.com/v1/responses",
    ]);
    expect(error.mock.calls).toEqual([["Anthropic tailoring failed:", 503]]);
  });

  it("ignores invented qualifications and rejects evidence IDs that do not exist in the résumé", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    env.set("OPENAI_API_KEY", "fixture-openai");
    providerFetch
      .mockResolvedValueOnce(Response.json({ content: [{ type: "text", text: JSON.stringify({
        resume: "Certified Kubernetes Administrator", cover_letter: "I have eight years of experience",
      }) }] }))
      .mockResolvedValueOnce(Response.json({ output_text: JSON.stringify({ evidence_lines: [999] }) }));

    const response = await post(tailorApplication, tailorRequest);
    const data = await response.json();
    expect(providerFetch).toHaveBeenCalledTimes(2);
    expect(data.resume).toContain("Tailored for Backend Engineer");
    expect(data.resume + data.cover_letter).not.toContain("Certified Kubernetes Administrator");
    expect(data.resume + data.cover_letter).not.toContain("eight years of experience");
    expect(data.cover_letter).toContain("Dear Example Labs Hiring Team,");
    expect(data.cover_letter).toMatch(/Sincerely,\nAmélie O’Connor$/);
  });

  it("omits legally sensitive details from model evidence and from cover letter excerpts", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    providerFetch.mockResolvedValueOnce(Response.json({ content: [
      { type: "text", text: JSON.stringify({ evidence_lines: [3] }) },
    ] }));
    const response = await post(tailorApplication, {
      ...tailorRequest, resume: tailorRequest.resume + "\nWork authorization: candidate-provided private answer",
    });
    const data = await response.json();
    expect(data.cover_letter).not.toContain("private answer");
    const request = JSON.parse(String(providerFetch.mock.calls[0][1]?.body));
    expect(request.messages[0].content).not.toContain("private answer");
  });

  it("uses the confirmed name when a manual draft has an email in the résumé heading", async () => {
    const response = await post(tailorApplication, {
      resume: "\n candidate@example.test \nBuilt Python services.",
      job: { title: "Backend Engineer", company: "Unknown Company" },
    });
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.cover_letter).toMatch(/^Dear Hiring Team,[\s\S]*Sincerely,\nAmélie O’Connor$/);
    expect(data.resume).toContain("Review your original experience for this role.");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("isolates manual signatures for two accounts using the same résumé and spoofed identity fields", async () => {
    const body = {
      ...tailorRequest,
      job: { title: "Backend Engineer" },
      userId: otherUserId,
      profile: { user_id: otherUserId, full_name: "Spoofed Name" },
    };
    const first = await post(tailorApplication, body);
    const second = await post(tailorApplication, { ...body, userId }, otherAuthHeader);
    expect(first.status).toBe(200);
    expect((await first.json()).cover_letter).toMatch(/Sincerely,\nAmélie O’Connor$/);
    expect(second.status).toBe(200);
    expect((await second.json()).cover_letter).toMatch(/Sincerely,\n林小梅$/);
    const reservations = fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/reserve_agent_run"));
    expect(reservations.map(([, init]) => JSON.parse(String(init?.body)).p_user_id)).toEqual([userId, otherUserId]);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it.each([null, {}, { full_name: "  " }, { full_name: "taylor@example.test" },
    { full_name: "Taylor\nExample" }, { full_name: "Your Name" },
    { full_name: "A".repeat(121) }, { user_id: otherUserId, full_name: "Another Applicant" },
  ])("requires a valid owner profile for manual drafting and redrafting (%j)", async (profile) => {
    storedProfile = profile;
    storedResume = tailorRequest.resume;
    authUser = { id: userId, role: "authenticated", email: "taylor.example@example.test" };
    env.set("ANTHROPIC_API_KEY", "configured-but-not-used");
    env.set("OPENAI_API_KEY", "configured-but-not-used");
    const manual = await post(tailorApplication, { ...tailorRequest, full_name: "Client Supplied" });
    const redraft = await post(tailorApplication, {
      resumeId: storedActiveResumes[0].id, job: tailorRequest.job, applicantName: "Client Supplied",
    });
    for (const response of [manual, redraft]) {
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "applicant_name_required",
        error: expect.stringContaining("candidate profile"),
      });
    }
    expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/reserve_agent_run"))).toHaveLength(0);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("signs a redraft from the owner profile while preserving the stored original text", async () => {
    storedResume = tailorRequest.resume;
    const response = await post(tailorApplication, {
      resumeId: storedActiveResumes[0].id, job: tailorRequest.job, resume: "Client-supplied replacement",
    });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.resume).toContain(storedResume);
    expect(data.resume).not.toContain("Client-supplied replacement");
    expect(data.cover_letter).toMatch(/Sincerely,\nAmélie O’Connor$/);
  });

  it.each([
    [{ ...tailorRequest, resume: {} }, "Missing resume"],
    [{ ...tailorRequest, job: { title: "" } }, "Missing job data"],
  ])("validates candidate and job inputs before any provider call", async (body, message) => {
    const response = await post(tailorApplication, body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: message });
    expect(providerFetch).not.toHaveBeenCalled();
  });
});

it.each([
  { nameRemoved: false, status: "awaiting_approval" },
  { nameRemoved: true, status: "partial" },
])("keeps the agent in zero-cost mode and returns $status through the real tailoring endpoint", async ({ nameRemoved, status }) => {
  env.set("CFF_ZERO_COST_MODE", "true");
  env.set("ANTHROPIC_API_KEY", "configured-but-not-used");
  env.set("OPENAI_API_KEY", "configured-but-not-used");
  storedProfile = { full_name: "Renée García" };
  storedResume = tailorRequest.resume;
  storedJobMatch = { fit_score: 95, original_fit_score: 95, recommendation: "apply" };
  const fetchDatabase = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.startsWith("/functions/v1/")) {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe(authHeader.authorization);
      if (path.endsWith("/search-jobs")) {
        return Response.json({
          jobs: [{
            ...tailorRequest.job, source: "Adzuna", externalId: "synthetic-job",
            fitScore: 95, recommendation: "apply", gaps: [], uncertainties: [],
          }],
          meta: { failedQueries: 0 },
        });
      }
      const request = new Request(input, init);
      if (path.endsWith("/assess-fit")) return assessFit(request);
      if (path.endsWith("/tailor-application")) {
        if (nameRemoved) storedProfile = { full_name: "" };
        return tailorApplication(request);
      }
    }
    if (path === "/rest/v1/agent_runs") {
      return new Response(null, { status: 206, headers: { "Content-Range": "0-0/1" } });
    }
    if (path.endsWith("/persist_agent_result")) {
      const saved = JSON.parse(String(init?.body));
      expect(saved).toMatchObject({ p_user_id: userId, p_status: status });
      if (nameRemoved) expect(saved.p_jobs[0]).not.toHaveProperty("draft");
      else expect(saved.p_jobs[0].draft.cover_letter).toMatch(/Sincerely,\nRenée García$/);
      return Response.json({ saved: true, run_id: runId, job_count: saved.p_jobs.length });
    }
    return fetchDatabase(input, init);
  });

  const response = await post(runAgent, {
    resumeId: storedActiveResumes[0].id, targetTitles: ["Backend Engineer"], location: "", searchMode: "remote",
    userId: otherUserId, applicantName: "Client Supplied", useAI: true,
  });
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result).toMatchObject({
    assistanceMode: "zero_cost_assisted",
    state: { status },
  });
  if (nameRemoved) {
    expect(result.code).toBe("applicant_name_required");
    expect(result.jobs[0]).not.toHaveProperty("draft");
  } else {
    expect(result.jobs[0].draft.cover_letter).toMatch(/Sincerely,\nRenée García$/);
  }
  expect(providerFetch).not.toHaveBeenCalled();
});

describe("assess-fit", () => {
  const request = { resume: tailorRequest.resume, jobDescription: "Backend Engineer", jobId: "81639c92-e478-48b8-9db5-8c6492793031" };

  it("returns a deterministic assisted assessment and ignores client inference overrides in zero-cost mode", async () => {
    env.set("CFF_ZERO_COST_MODE", "true");
    env.set("ANTHROPIC_API_KEY", "configured-but-not-used");
    storedJobMatch = { fit_score: 82, original_fit_score: 82, recommendation: "apply" };
    const response = await post(assessFit, { ...request, useAI: true, provider: "anthropic" });
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.assessmentMode).toBe("deterministic_assisted");
    expect(data.verdict).toBe("proceed");
    expect(data.assessment).toContain("existing deterministic match is Apply");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("keeps unresolved mandatory requirements in Review even when the saved match says Apply", async () => {
    env.set("CFF_ZERO_COST_MODE", "true");
    env.set("ANTHROPIC_API_KEY", "configured-but-not-used");
    storedJobDescription = "A bachelor's degree in Computer Science is required.";
    storedJobMatch = { fit_score: 90, original_fit_score: 90, recommendation: "apply" };
    const response = await post(assessFit, { ...request, useAI: true });
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.verdict).toBe("review");
    expect(data.eligibilityAssessment.status).toBe("unknown");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it.each(["Himalayas", "USAJOBS"])("keeps persisted %s listing descriptions out of external AI providers", async (source) => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    storedJobSource = source;
    if (source === "Himalayas" || source === "USAJOBS") storedJobExpiresAt = new Date(Date.now() + 86_400_000).toISOString();
    if (source === "USAJOBS") storedJobMetadata = { provider: "usajobs", applicationCloseDate: storedJobExpiresAt };
    const response = await post(assessFit, {
      ...request, jobId: "81639c92-e478-48b8-9db5-8c6492793031", source: "Adzuna",
    });
    expect(response.status).toBe(200);
    expect((await response.json()).assessment).toContain("was not sent to an external AI provider");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["User provided", "https://agency.usajobs.gov/job/1"],
    ["User provided", "https://jobs.himalayas.app/role/1"],
    ["Adzuna", "https://usajobs.gov.attacker.example/job/1"],
  ])("does not send manually pasted restricted-provider listing content to AI (%s)", async (source, sourceUrl) => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    storedJobSource = source;
    storedJobSourceUrl = sourceUrl;
    const response = await post(assessFit, { ...request, source: "Adzuna" });
    expect(response.status).toBe(200);
    expect((await response.json()).assessment).toContain("was not sent to an external AI provider");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["missing expiry", "missing"],
    ["expired", "expired"],
    ["closed", "closed"],
    ["redacted", "redacted"],
    ["tombstoned", "tombstoned"],
  ])("returns review without external inference for a Himalayas listing that is %s", async (_label, state) => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    storedJobSource = "Himalayas";
    storedJobExpiresAt = state === "missing" ? null : new Date(Date.now() + 86_400_000).toISOString();
    if (state === "expired") storedJobExpiresAt = new Date(Date.now() - 60_000).toISOString();
    if (state === "closed") storedJobClosedAt = new Date().toISOString();
    if (state === "redacted") storedJobRedactedAt = new Date().toISOString();
    if (state === "tombstoned") storedJobTombstoned = true;
    const response = await post(assessFit, request);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ verdict: "review", assessment: expect.stringContaining("Himalayas listing is expired, closed, redacted, or cannot be verified as active") });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("keeps closed USAJOBS assessment out of active recommendations and AI", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    storedJobSource = "USAJOBS";
    storedJobExpiresAt = new Date(Date.now() - 60_000).toISOString();
    const response = await post(assessFit, request);
    expect(response.status).toBe(200);
    expect((await response.json()).assessment).toContain("announcement is closed");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it.each(["missing", "malformed", "position-end-date-fallback", "mismatched-application-close-date"])("keeps USAJOBS assessment in review and out of external AI when the deadline is %s", async (deadline) => {
    env.set("ANTHROPIC_API_KEY", "synthetic-key-not-used");
    storedJobSource = "USAJOBS";
    storedJobExpiresAt = deadline === "missing" ? null : deadline === "malformed" ? "not-a-timestamp" : new Date(Date.now() + 86_400_000).toISOString();
    if (deadline === "position-end-date-fallback") {
      storedJobMetadata = { provider: "usajobs", positionEndDate: storedJobExpiresAt, expirationDateFallback: "position_end_date" };
    } else if (deadline === "mismatched-application-close-date") {
      storedJobMetadata = { provider: "usajobs", applicationCloseDate: new Date(Date.now() + 2 * 86_400_000).toISOString() };
    }
    const response = await post(assessFit, request);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      verdict: "review",
      assessment: expect.stringContaining("deadline could not be verified"),
    });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("does not trust client source labels or unpersisted descriptions for assessment", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    const response = await post(assessFit, {
      resume: tailorRequest.resume,
      jobDescription: "Synthetic Himalayas listing content",
      source: "Adzuna",
    });
    expect(response.status).toBe(200);
    expect((await response.json()).verdict).toBe("review");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("keeps an unpersisted Himalayas listing in review because expiry cannot be verified", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    const response = await post(assessFit, {
      resume: tailorRequest.resume,
      jobDescription: "Synthetic pasted Himalayas listing content",
      source: "Himalayas",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ verdict: "review", assessment: expect.stringContaining("source could not be verified") });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("joins valid text blocks and skips other or malformed provider blocks", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    providerFetch.mockResolvedValueOnce(Response.json({ content: [
      null,
      { type: "text", text: 42 },
      { type: "text", text: "Strong match" },
      { type: "thinking", text: "ignored" },
      { type: "text", text: "Some gaps" },
    ] }));

    const response = await post(assessFit, request);
    expect(await response.json()).toEqual({ assessment: "Strong match\nSome gaps", verdict: "review" });
    const [url, options] = providerFetch.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(JSON.parse(String(options?.body))).toMatchObject({ model: "claude-sonnet-5-5" });
  });

  it("rejects invalid input before any provider call", async () => {
    const response = await post(assessFit, { ...request, jobDescription: [] });
    expect(response.status).toBe(400);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("preserves the upstream error status while suppressing its body", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    providerFetch.mockResolvedValueOnce(Response.json({ error: { message: "private upstream detail" } }, { status: 429 }));

    const response = await post(assessFit, request);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "AI request failed" });
    expect(error.mock.calls).toEqual([["Anthropic assessment failed:", 429]]);
  });
});

describe("protected endpoints", () => {
  it("rejects requests without a user session before making any external request", async () => {
    for (const handler of [searchJobs, assessFit, tailorApplication]) {
      const response = await handler(new Request("https://edge.example.test", { method: "POST", body: "{}" }));
      expect(response.status).toBe(401);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects invalid, anonymous, and non-user credentials before quota or provider calls", async () => {
    authStatus = 401;
    expect((await post(searchJobs, { resumeText: "Python" })).status).toBe(401);
    authStatus = 200;
    authUser = { id: userId, role: "service_role" };
    expect((await post(searchJobs, { resumeText: "Python" })).status).toBe(401);
    authUser = { id: userId, role: "authenticated", is_anonymous: true };
    expect((await post(searchJobs, { resumeText: "Python" })).status).toBe(401);
    expect(fetchMock.mock.calls.every(([url]) => String(url).endsWith("/auth/v1/user"))).toBe(true);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("enforces only configured browser origins and handles preflight without credentials", async () => {
    env.set("ALLOWED_ORIGINS", "https://app.example.test");
    const allowed = await searchJobs(new Request("https://edge.example.test", {
      method: "OPTIONS", headers: { origin: "https://app.example.test" },
    }));
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://app.example.test");
    const forbidden = await searchJobs(new Request("https://edge.example.test", {
      method: "OPTIONS", headers: { origin: "https://untrusted.example.test" },
    }));
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.has("access-control-allow-origin")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces actual body bytes even when Content-Length is missing or understates the request", async () => {
    const response = await searchJobs(new Request("https://edge.example.test", {
      method: "POST", headers: { ...authHeader, "content-length": "32" },
      body: JSON.stringify({ resumeText: "á".repeat(60000) }),
    }));
    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses server quota configuration, returns Retry-After, and does not start Adzuna when denied", async () => {
    mockAdzunaCredentials();
    quotaResponse = { retry_after: 56 };
    env.set("SEARCH_JOBS_PER_MINUTE", "2");
    env.set("SEARCH_JOBS_PER_DAY", "8");
    const response = await post(searchJobs, { resumeText: "Python", userId: "attacker-controlled", limit: 1000 });

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("56");
    expect(providerFetch).not.toHaveBeenCalled();
    const reservation = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/reserve_agent_run"));
    expect(JSON.parse(String(reservation?.[1]?.body))).toEqual({
      p_user_id: userId, p_operation: "search-jobs", p_per_minute: 2, p_per_day: 8,
    });
  });

  it("fails closed when the quota store is unavailable", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    storedProfile = { full_name: "Example Applicant" };
    quotaResponse = {};
    const response = await post(tailorApplication, tailorRequest);
    expect(response.status).toBe(503);
    expect(providerFetch).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith("Protected endpoint could not complete:", "tailor-application");
  });
});

describe("Structured fit assessment responses", () => {
  const request = {
    jobId: "81639c92-e478-48b8-9db5-8c6492793031",
    resume: "Python, FastAPI, machine learning",
    jobDescription: "AI Engineer",
  };

  function mockAssessment(text: string) {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");

    providerFetch.mockResolvedValueOnce(
      Response.json({
        content: [{ type: "text", text }],
      }),
    );
  }

  it.each(["proceed", "review", "reject"] as const)(
    "preserves a valid %s verdict",
    async (verdict) => {
      mockAssessment(JSON.stringify({
        assessment: "Candidate fit assessment",
        verdict,
      }));

      const response = await post(assessFit, request);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        assessment: "Candidate fit assessment",
        verdict,
      });
    },
  );

  it("rejects before AI assessment when the authenticated profile confirms a mandatory eligibility conflict", async () => {
    storedJobDescription = "Required: Applicants must currently be enrolled in a PhD program in Economics.";
    storedProfile = {
      education: [], employment: [], certifications: [], projects: [], technical_skills: [],
      eligibility: { current_enrollment: { status: "contradicted", degree_level: "doctoral", field_of_study: "Economics" } },
    };
    const response = await post(assessFit, {
      ...request,
      jobDescription: "Required: Applicants must currently be enrolled in a PhD program in Economics.",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ verdict: "reject", eligibilityAssessment: { status: "incompatible" } });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("downgrades a provider proceed verdict to review when authenticated eligibility remains unknown", async () => {
    storedJobDescription = "Required: Applicants must currently be enrolled in a PhD program in Economics.";
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    providerFetch.mockResolvedValueOnce(Response.json({ content: [{ type: "text", text: JSON.stringify({ assessment: "Technical fit", verdict: "proceed" }) }] }));
    const response = await post(assessFit, {
      ...request,
      jobDescription: "Required: Applicants must currently be enrolled in a PhD program in Economics.",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ verdict: "review", eligibilityAssessment: { status: "unknown" } });
  });

  it("returns the saved matching and eligibility-adjusted scores from an owner-scoped assessment lookup", async () => {
    storedJobDescription = "Applicants must currently be enrolled in a PhD program in Economics.";
    storedJobMatch = { fit_score: 66, original_fit_score: 91, recommendation: "maybe" };
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    providerFetch.mockResolvedValueOnce(Response.json({ content: [{ type: "text", text: JSON.stringify({ assessment: "Review enrollment.", verdict: "review" }) }] }));
    const response = await post(assessFit, request);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      fitScore: 66, originalFitScore: 91, eligibilityPenalty: 25,
      recommendation: "maybe", eligibilityAssessment: { status: "unknown" },
    });
  });

  it("defaults to review for a missing verdict", async () => {
    mockAssessment(JSON.stringify({
      assessment: "Qualifications require verification",
    }));

    const response = await post(assessFit, request);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      assessment: "Qualifications require verification",
      verdict: "review",
    });
  });

  it("defaults to review for an invalid verdict", async () => {
    mockAssessment(JSON.stringify({
      assessment: "Candidate assessment",
      verdict: "approved",
    }));

    const response = await post(assessFit, request);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      assessment: "Candidate assessment",
      verdict: "review",
    });
  });

  it("defaults to review for malformed JSON", async () => {
    mockAssessment('{"verdict":"proceed"');

    const response = await post(assessFit, request);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      verdict: "review",
    });
  });

  it("blocks proceed when assessment content is missing", async () => {
    mockAssessment(JSON.stringify({
      verdict: "proceed",
    }));

    const response = await post(assessFit, request);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      verdict: "review",
    });
  });

  it("blocks proceed when assessment content is empty", async () => {
    mockAssessment(JSON.stringify({
      assessment: "   ",
      verdict: "proceed",
    }));

    const response = await post(assessFit, request);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      verdict: "review",
    });
  });

  it("rejects an empty provider response", async () => {
    mockAssessment("   ");

    const response = await post(assessFit, request);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "AI response did not contain an assessment",
    });
  });
});
