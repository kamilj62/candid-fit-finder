// @vitest-environment node

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

type Handler = (request: Request) => Promise<Response>;

const serve = vi.fn<(handler: Handler) => void>();
const fetchMock = vi.fn<typeof fetch>();

const userId = "81639c92-e478-48b8-9db5-8c6492793030";
const runId = "3dfdf0d0-c37d-4e27-9204-6aa90bc5ceb2";
const resumeId = "81639c92-e478-48b8-9db5-8c6492793031";

const env = new Map<string, string>();

const request = {
  resumeId,
  targetTitles: ["AI Engineer"],
  location: "Los Angeles, CA",
  radiusMiles: 25,
  searchMode: "both",
  seniority: "entry",
};

const originalResume = "Python, FastAPI, machine learning";

let handler: Handler;
let authStatus: number;
let authUser: unknown;
let storedResume: string | null;
let storedActiveResumes: Array<{ id: string; label: string; category: string; version: number; is_default: boolean; resume_text: string }>;
let storedExtraResumeVersions: Array<{ id: string; resume_text: string }>;
let storedProfile: Record<string, unknown> | null;
let searchJobsPayload: unknown | null;
let quotaResponse: unknown;
let persistenceResponse: unknown;
let persistenceFailure: boolean;
let quotaReadFailure: boolean;

beforeAll(async () => {
  vi.stubGlobal("Deno", {
    serve,
    env: { get: (name: string) => env.get(name) },
  });

  vi.stubGlobal("fetch", fetchMock);

  await import("../supabase/functions/run-agent/index.ts");

  const registered = serve.mock.lastCall?.[0];

  if (!registered) {
    throw new Error("Agent handler was not registered");
  }

  handler = registered;
});

beforeEach(() => {
  env.clear();
  env.set("SUPABASE_URL", "https://db.example.test");
  env.set("SUPABASE_ANON_KEY", "fixture-public-key");
  env.set("SUPABASE_SERVICE_ROLE_KEY", "fixture-server-key");

  authStatus = 200;
  authUser = { id: userId, role: "authenticated" };
  storedResume = originalResume;
  storedActiveResumes = [
    { id: resumeId, label: "Software", category: "Software Engineer", version: 1, is_default: true, resume_text: originalResume },
    { id: "81639c92-e478-48b8-9db5-8c6492793032", label: "AI ML", category: "AI/ML Engineer", version: 1, is_default: false, resume_text: "Python and model evaluation" },
  ];
  storedExtraResumeVersions = [];
  storedProfile = { full_name: "Example Applicant" };
  searchJobsPayload = null;
  quotaResponse = { run_id: runId };
  persistenceResponse = undefined;
  persistenceFailure = false;
  quotaReadFailure = false;

  fetchMock.mockReset().mockImplementation(
    async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);

      expect(url.origin).toBe("https://db.example.test");
      expect(init?.redirect).toBe("error");

      if (url.pathname === "/auth/v1/user") {
        expect(headers.get("authorization"))
          .toBe("Bearer fixture-user-jwt");

        return Response.json(authUser, {
          status: authStatus,
        });
      }

      if (url.pathname === "/rest/v1/agent_runs") {
        expect(init?.method).toBe("HEAD");
        expect(headers.get("apikey")).toBe("fixture-server-key");
        if (quotaReadFailure) return new Response(null, { status: 503 });
        const cutoff = new Date(url.searchParams.get("created_at")?.slice(3) ?? "");
        const isMinuteWindow = Date.now() - cutoff.getTime() < 120_000;
        return new Response(null, {
          status: 206,
          headers: { "Content-Range": `0-0/${isMinuteWindow ? 1 : 3}` },
        });
      }

      if (url.pathname === "/rest/v1/resumes") {
        expect(headers.get("authorization"))
          .toBe("Bearer fixture-user-jwt");

        expect(url.searchParams.get("user_id"))
          .toBe(`eq.${userId}`);

        const requestedId = url.searchParams.get("id");
        if (url.searchParams.get("select")?.includes("label")) {
          const ids = requestedId?.startsWith("in.(") ? requestedId.slice(4, -1).split(",") : null;
          return Response.json(ids ? storedActiveResumes.filter((item) => ids.includes(item.id)) : storedActiveResumes.slice(0, Number(url.searchParams.get("limit") ?? 5)));
        }
        if (requestedId?.startsWith("in.(")) {
          const ids = requestedId.slice(4, -1).split(",");
          return Response.json(storedExtraResumeVersions.filter((item) => ids.includes(item.id)));
        }
        expect(requestedId).toBe(`eq.${resumeId}`);
        return Response.json(storedResume === null ? [] : [{ resume_text: storedResume }]);
      }

      if (url.pathname === "/rest/v1/candidate_profiles") {
        expect(headers.get("authorization")).toBe("Bearer fixture-user-jwt");
        expect(url.searchParams.get("user_id")).toBe(`eq.${userId}`);
        expect(url.searchParams.get("select")).toContain("user_id,full_name,");
        return Response.json(storedProfile === null ? [] : [{ user_id: userId, ...storedProfile }]);
      }

      if (url.pathname.startsWith("/rest/v1/rpc/")) {
        const body = JSON.parse(String(init?.body));

        expect(body.p_user_id).toBe(userId);
        expect(headers.get("apikey"))
          .toBe("fixture-server-key");

        if (url.pathname.endsWith("/reserve_agent_run")) {
          return Response.json(quotaResponse);
        }

        if (url.pathname.endsWith("/persist_agent_result")) {
          expect(body.p_run_id).toBe(runId);
          expect(body.p_resume_id).toBe(resumeId);
          expect(body.p_user_id).toBe(userId);

          if (persistenceFailure) {
            return Response.json({ message: "Database unavailable" }, {
              status: 503,
            });
          }

          return Response.json(persistenceResponse === undefined ? {
            saved: true,
            run_id: body.p_run_id,
            job_count: body.p_jobs.length,
          } : persistenceResponse);
        }

        if (url.pathname.endsWith("/finish_agent_run")) {
          return new Response(null, { status: 204 });
        }
      }

      if (url.pathname === "/functions/v1/search-jobs") {
        expect(headers.get("authorization"))
          .toBe("Bearer fixture-user-jwt");

        expect(headers.get("apikey"))
          .toBe("fixture-public-key");

        return Response.json(searchJobsPayload ?? {
          jobs: [],
          meta: { failedQueries: 0 },
        });
      }

      throw new Error("Unexpected request");
    },
  );
});

afterAll(() => vi.unstubAllGlobals());

function post(body: unknown, authenticated = true) {
  return handler(new Request("https://edge.example.test", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(authenticated
        ? { authorization: "Bearer fixture-user-jwt" }
        : {}),
    },
    body: JSON.stringify(body),
  }));
}

function callsTo(path: string) {
  return fetchMock.mock.calls.filter(
    ([input]) => new URL(String(input)).pathname === path,
  );
}

function toolCalls() {
  return fetchMock.mock.calls.filter(
    ([input]) =>
      new URL(String(input)).pathname.startsWith(
        "/functions/v1/",
      ),
  );
}

describe("Authenticated agent endpoint", () => {
  it("rejects unauthenticated requests", async () => {
    const response = await post(request, false);

    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects invalid access tokens", async () => {
    authStatus = 401;

    const response = await post(request);

    expect(response.status).toBe(401);
    expect(toolCalls()).toHaveLength(0);
    expect(callsTo("/rest/v1/rpc/reserve_agent_run"))
      .toHaveLength(0);
  });

  it("rejects anonymous accounts", async () => {
    authUser = {
      id: userId,
      role: "authenticated",
      is_anonymous: true,
    };

    const response = await post(request);

    expect(response.status).toBe(401);
    expect(toolCalls()).toHaveLength(0);
  });

  it.each([
    { ...request, resumeId: "invalid" },
    { ...request, targetTitles: [] },
    { ...request, targetTitles: [" "] },
    { ...request, targetTitles: ["A", "B", "C", "D"] },
    { ...request, searchMode: "invalid" },
    { ...request, location: "" },
    { ...request, seniority: "invalid" },
  ])("rejects invalid agent requests", async (body) => {
    const response = await post(body);

    expect(response.status).toBe(400);
    expect(toolCalls()).toHaveLength(0);
  });

  it("rejects unavailable or unauthorized resumes", async () => {
    storedResume = null;

    const response = await post(request);

    expect(response.status).toBe(404);
    expect(toolCalls()).toHaveLength(0);
  });

  it("rejects empty resume content", async () => {
    storedResume = " ";

    const response = await post(request);

    expect(response.status).toBe(400);
    expect(toolCalls()).toHaveLength(0);
  });

  it("rejects oversized resume content", async () => {
    storedResume = "x".repeat(20001);

    const response = await post(request);

    expect(response.status).toBe(400);
    expect(toolCalls()).toHaveLength(0);
  });

  it.each([null, { full_name: "owner@example.test" }])("prompts for a valid owner name before running tools (%j)", async (profile) => {
    storedProfile = profile;
    const response = await post({ ...request, applicantName: "Client Supplied" });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "applicant_name_required" });
    expect(toolCalls()).toHaveLength(0);
    expect(callsTo("/rest/v1/rpc/persist_agent_result")).toHaveLength(0);
    expect(callsTo("/rest/v1/rpc/reserve_agent_run")).toHaveLength(0);
  });

  it("enforces the agent execution quota", async () => {
    quotaResponse = { retry_after: 60 };

    const response = await post(request);

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(await response.json()).toMatchObject({
      quota: {
        perMinute: 1,
        remainingMinute: 0,
        perDay: 5,
        remainingDay: 2,
      },
    });
    expect(toolCalls()).toHaveLength(0);
    expect(callsTo("/rest/v1/resumes")).toHaveLength(0);
  });

  it("ignores client identity, credentials and budget overrides", async () => {
    const response = await post({
      ...request,
      userId: "attacker",
      runId: "fake-run",
      resume: "Invented qualifications",
      accessToken: "fake-token",
      budget: {
        maxSearches: 999,
        maxAssessments: 999,
      },
    });

    expect(response.status).toBe(200);

    const data = await response.json();

    expect(data.state.runId).toBe(runId);
    expect(data.state.status).toBe("completed");

    const [, quotaOptions] =
      callsTo("/rest/v1/rpc/reserve_agent_run")[0];

    expect(JSON.parse(String(quotaOptions?.body))).toEqual({
      p_user_id: userId,
      p_operation: "run-agent",
      p_per_minute: 1,
      p_per_day: 5,
    });

    const [, searchOptions] = toolCalls()[0];

    expect(JSON.parse(String(searchOptions?.body)))
      .toEqual(request);

    expect(toolCalls()).toHaveLength(1);
  });

  it("completes an empty search and records its status", async () => {
    const response = await post(request);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control"))
      .toBe("no-store");

    expect(await response.json()).toMatchObject({
      state: {
        runId,
        status: "completed",
        usage: {
          searches: 1,
          jobs: 0,
          assessments: 0,
          drafts: 0,
          toolCalls: 1,
        },
      },
      jobs: [],
      quota: {
        perMinute: 1,
        remainingMinute: 0,
        perDay: 5,
        remainingDay: 2,
      },
    });

    const [, options] =
      callsTo("/rest/v1/rpc/finish_agent_run")[0];

    expect(JSON.parse(String(options?.body))).toEqual({
      p_user_id: userId,
      p_run_id: runId,
      p_status: "completed",
    });
  });

  it("does not invent remaining quota when the counter query is unavailable", async () => {
    quotaReadFailure = true;

    const response = await post(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.quota).toMatchObject({
      perMinute: 1,
      remainingMinute: null,
      perDay: 5,
      remainingDay: null,
    });
    expect(Date.parse(data.quota.observedAt)).not.toBeNaN();
  });

  it("persists a successful result and validates its acknowledgment", async () => {
    mockAgentExecution({ count: 2 });

    const response = await post(request);

    expect(response.status).toBe(200);
    const data = await response.json();
    const [, options] = callsTo(
      "/rest/v1/rpc/persist_agent_result",
    )[0];
    const saved = JSON.parse(String(options?.body));

    expect(saved).toMatchObject({
      p_user_id: userId,
      p_run_id: runId,
      p_resume_id: resumeId,
      p_status: "awaiting_approval",
      p_request: request,
    });
    expect(saved.p_jobs).toHaveLength(2);
    expect(saved.p_jobs[0]).toMatchObject({
      job: { id: makeAgentJob(0).id },
      assessment: { verdict: "proceed" },
      draft: { resume: originalResume },
    });
    expect(data.jobs).toHaveLength(2);
  });

  it("returns score evidence to the authenticated run without persisting résumé excerpts in agent history", async () => {
    const evidence = { qualification: "API development", source: "resume", evidence: "Built authenticated API routes for a project.", specificity: "exact" };
    mockAgentExecution({ jobs: [{ ...makeAgentJob(0), scoringBreakdown: { rawScore: 80, evidence: { strongest: [evidence] } }, resumeScores: [
      { resumeId, resumeLabel: "Résumé", fitScore: 80, originalFitScore: 80, eligibilityPenalty: 0, recommendation: "apply", scoringBreakdown: { rawScore: 80, evidence: { strongest: [evidence] } } },
    ] }] });

    const response = await post(request);
    const data = await response.json();
    const saved = JSON.parse(String(callsTo("/rest/v1/rpc/persist_agent_result")[0]?.[1]?.body));

    expect(data.jobs[0].job.scoringBreakdown.evidence.strongest).toEqual([evidence]);
    expect(data.jobs[0].job.resumeScores[0].scoringBreakdown.evidence.strongest).toEqual([evidence]);
    expect(saved.p_jobs[0].job.scoringBreakdown.evidence.strongest).toEqual([]);
    expect(saved.p_jobs[0].job.resumeScores[0].scoringBreakdown.evidence.strongest).toEqual([]);
  });

  it("does not let run-agent bypass an authenticated profile eligibility conflict", async () => {
    storedProfile = {
      ...storedProfile,
      education: [], employment: [], certifications: [], projects: [], technical_skills: [],
      eligibility: { current_enrollment: { status: "contradicted", degree_level: "doctoral", field_of_study: "Economics" } },
    };
    searchJobsPayload = {
      jobs: [{ ...makeAgentJob(0), description: "Required: Applicants must currently be enrolled in a PhD program in Economics." }],
      meta: { failedQueries: 0 },
    };

    const response = await post(request);
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.jobs[0]).toMatchObject({ job: { recommendation: "skip" }, assessment: { verdict: "reject" } });
    expect(data.jobs[0].eligibilityAssessment).toMatchObject({ status: "incompatible" });
    expect(toolCalls().map(([input]) => new URL(String(input)).pathname)).toEqual(["/functions/v1/search-jobs"]);
    const persisted = JSON.parse(String(callsTo("/rest/v1/rpc/persist_agent_result")[0]?.[1]?.body));
    expect(persisted.p_jobs[0].job.recommendation).toBe("skip");
    expect(persisted.p_jobs[0].draft).toBeUndefined();
  });

  it("applies the same eligibility score adjustment to unresolved mandatory requirements during agent execution", async () => {
    storedProfile = { ...storedProfile, education: [], employment: [], certifications: [], projects: [], technical_skills: [], eligibility: {} };
    searchJobsPayload = {
      jobs: [{ ...makeAgentJob(0), description: "Required: Python. Applicants must currently be enrolled in a doctoral program." }],
      meta: { failedQueries: 0 },
    };
    const response = await post(request);
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.jobs[0].job).toMatchObject({
      originalFitScore: 95,
      fitScore: 70,
      eligibilityPenalty: 25,
      recommendation: "maybe",
      eligibilityAssessment: { status: "unknown" },
    });
    const persisted = JSON.parse(String(callsTo("/rest/v1/rpc/persist_agent_result")[0]?.[1]?.body));
    expect(persisted.p_jobs[0].job.fitScore).toBe(70);
    expect(persisted.p_jobs[0].job.eligibilityPenalties).toEqual([
      { requirement: "Applicants must currently be enrolled in a doctoral program.", points: 25 },
    ]);
    expect(persisted.p_jobs[0].job.eligibilityAssessment.checks.every((check: { evidence: string[] }) => check.evidence.length === 0)).toBe(true);
    expect(persisted.p_jobs[0].draft).toBeUndefined();
  });

  it("persists partial results before returning them", async () => {
    mockAgentExecution({ failedQueries: 1 });

    const response = await post(request);
    const [, options] = callsTo(
      "/rest/v1/rpc/persist_agent_result",
    )[0];
    const saved = JSON.parse(String(options?.body));

    expect(response.status).toBe(200);
    expect(saved.p_status).toBe("partial");
    expect(saved.p_jobs).toHaveLength(1);
    expect(callsTo("/rest/v1/rpc/persist_agent_result"))
      .toHaveLength(1);
  });

  it("keeps résumé-derived eligibility excerpts in the live agent response but out of history", async () => {
    storedResume = "Bachelor of Science in Computer Science. Python and backend development.";
    searchJobsPayload = {
      jobs: [{ ...makeAgentJob(0), description: "A bachelor's degree in computer science is required." }],
      meta: { failedQueries: 0 },
    };
    const response = await post(request);
    const data = await response.json();
    expect(response.status).toBe(200);
    const liveAssessment = data.jobs[0].eligibilityAssessment;
    expect(liveAssessment.checks.some((check: { evidence: string[] }) => check.evidence.length > 0)).toBe(true);
    const persisted = JSON.parse(String(callsTo("/rest/v1/rpc/persist_agent_result")[0]?.[1]?.body));
    expect(persisted.p_jobs[0].job.eligibilityAssessment.checks.every((check: { evidence: string[] }) => check.evidence.length === 0)).toBe(true);
  });

  it("persists failed searches and returns their failure status", async () => {
    mockAgentExecution({ searchFailure: true });

    const response = await post(request);
    const [, options] = callsTo(
      "/rest/v1/rpc/persist_agent_result",
    )[0];

    expect(response.status).toBe(502);
    expect(JSON.parse(String(options?.body))).toMatchObject({
      p_run_id: runId,
      p_status: "failed",
      p_jobs: [],
    });
  });

  it("does not run or persist for an unauthorized identity", async () => {
    authUser = { id: "not-a-user-id", role: "authenticated" };

    const response = await post(request);

    expect(response.status).toBe(401);
    expect(callsTo("/rest/v1/rpc/persist_agent_result"))
      .toHaveLength(0);
    expect(toolCalls()).toHaveLength(0);
  });

  it("keeps caller identity overrides out of the persisted request", async () => {
    mockAgentExecution();

    const response = await post({
      ...request,
      userId: "00000000-0000-4000-8000-999999999999",
      runId: "00000000-0000-4000-8000-999999999998",
    });

    expect(response.status).toBe(200);
    const [, options] = callsTo(
      "/rest/v1/rpc/persist_agent_result",
    )[0];
    const saved = JSON.parse(String(options?.body));

    expect(saved.p_user_id).toBe(userId);
    expect(saved.p_run_id).toBe(runId);
    expect(saved.p_request).toEqual(request);
  });

  it("returns unavailable when the persistence database call fails", async () => {
    persistenceFailure = true;
    mockAgentExecution();

    const response = await post(request);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Service temporarily unavailable",
    });
    expect(callsTo("/rest/v1/rpc/finish_agent_run"))
      .toHaveLength(1);
  });

  it.each([
    null,
    { saved: false, run_id: runId, job_count: 0 },
    { saved: true, run_id: "00000000-0000-4000-8000-999999999999", job_count: 0 },
    { saved: true, run_id: runId, job_count: 2 },
  ])("rejects malformed or mismatched persistence acknowledgment", async (ack) => {
    persistenceResponse = ack;
    mockAgentExecution();

    const response = await post(request);

    expect(response.status).toBe(503);
    expect(callsTo("/rest/v1/rpc/persist_agent_result"))
      .toHaveLength(1);
  });
});

function makeAgentJob(index: number) {
  return {
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    externalId: `external-${index}`,
    title: "AI Engineer",
    company: `Employer ${index}`,
    location: "Los Angeles",
    description: "Python and machine learning",
    fitScore: 95 - index,
    recommendation: "apply",
    reasons: ["Technical alignment"],
    gaps: [],
    uncertainties: [],
  };
}

function mockAgentExecution(options: {
  count?: number;
  verdict?: string;
  failedQueries?: number;
  searchFailure?: boolean;
  assessmentFailure?: boolean;
  draftFailure?: boolean;
  jobs?: import("../supabase/functions/run-agent/tools.ts").AgentJob[];
  expectedResume?: string;
  selectedResumeId?: string;
} = {}) {
  const originalFetch = fetchMock.getMockImplementation();

  if (!originalFetch) {
    throw new Error("Missing base fetch mock");
  }

  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));

    if (!url.pathname.startsWith("/functions/v1/")) {
      return originalFetch(input, init);
    }

    const headers = new Headers(init?.headers);

    expect(headers.get("authorization"))
      .toBe("Bearer fixture-user-jwt");

    expect(headers.get("apikey"))
      .toBe("fixture-public-key");

    const body = JSON.parse(String(init?.body));

    if (url.pathname.endsWith("/search-jobs")) {
      expect(body.resumeId).toBe(resumeId);
      if (body.resumeSelectionMode === "automatic") expect(body.resumeCandidateIds).toEqual(storedActiveResumes.slice(0, 5).map((item) => item.id));

      if (options.searchFailure) {
        return Response.json({ error: "Unavailable" }, {
          status: 502,
        });
      }

      return Response.json({
        jobs: options.jobs ?? Array.from(
          { length: options.count ?? 1 },
          (_, index) => makeAgentJob(index),
        ),
        meta: {
          failedQueries: options.failedQueries ?? 0,
        },
      });
    }

    if (url.pathname.endsWith("/assess-fit")) {
      expect(body.resume).toBe(options.expectedResume ?? originalResume);

      if (options.assessmentFailure) {
        return Response.json({ error: "Unavailable" }, {
          status: 503,
        });
      }

      return Response.json({
        assessment: "Technical assessment",
        verdict: options.verdict ?? "proceed",
      });
    }

    if (url.pathname.endsWith("/tailor-application")) {
      expect(body.resumeId).toBe(options.selectedResumeId ?? resumeId);

      if (options.draftFailure) {
        return Response.json({ error: "Unavailable" }, {
          status: 503,
        });
      }

      return Response.json({
        resume: originalResume,
        cover_letter: "Dear Hiring Team",
      });
    }

    throw new Error("Unregistered agent tool");
  });
}

describe("Complete agent execution", () => {
  it("runs in server-selected zero-cost assisted mode and ignores client inference overrides", async () => {
    env.set("CFF_ZERO_COST_MODE", "true");
    mockAgentExecution({ count: 1 });
    const response = await post({ ...request, useAI: true, provider: "anthropic" });
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.assistanceMode).toBe("zero_cost_assisted");
    expect(data.state.status).toBe("awaiting_approval");
    expect(data.jobs[0].draft.cover_letter).toContain("Dear Hiring Team");
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("api.anthropic.com") || String(url).includes("api.openai.com"))).toHaveLength(0);
  });

  it("enforces production budgets despite client overrides", async () => {
    mockAgentExecution({ count: 20 });

    const response = await post({
      ...request,
      budget: {
        maxSearches: 100,
        maxAssessments: 100,
        maxDrafts: 100,
        maxToolCalls: 100,
      },
    });

    expect(response.status).toBe(200);

    const data = await response.json();

    expect(data.state.status).toBe("awaiting_approval");

    expect(data.state.usage).toEqual({
      searches: 1,
      jobs: 20,
      assessments: 4,
      drafts: 3,
      toolCalls: 8,
    });

    expect(toolCalls()).toHaveLength(8);

    expect(callsTo("/functions/v1/search-jobs"))
      .toHaveLength(1);

    expect(callsTo("/functions/v1/assess-fit"))
      .toHaveLength(4);

    expect(callsTo("/functions/v1/tailor-application"))
      .toHaveLength(3);

    expect(data.jobs.filter(
      (candidate: { draft?: unknown }) => candidate.draft,
    )).toHaveLength(3);
  });

  it("uses the stored resume instead of caller-supplied text", async () => {
    mockAgentExecution();

    const response = await post({
      ...request,
      resume: "Invented qualifications",
      resumeText: "Invented qualifications",
    });

    expect(response.status).toBe(200);

    const [, options] =
      callsTo("/functions/v1/assess-fit")[0];

    expect(JSON.parse(String(options?.body)).resume)
      .toBe(originalResume);
  });

  it("pins the comparison set and uses the exact saved résumé override in agent assessment and drafting", async () => {
    const overrideId = "81639c92-e478-48b8-9db5-8c6492793033";
    const overrideText = "Synthetic archived-by-recency but still active résumé with the exact selected evidence.";
    storedExtraResumeVersions = [{ id: overrideId, resume_text: overrideText }];
    mockAgentExecution({
      jobs: [{ ...makeAgentJob(0), resumeId: overrideId, recommendedResumeId: storedActiveResumes[1].id,
        resumeSelectionMode: "automatic" }],
      expectedResume: overrideText,
      selectedResumeId: overrideId,
    });

    const response = await post({ ...request, resumeSelectionMode: "automatic" });
    expect(response.status).toBe(200);
    const searchCall = callsTo("/functions/v1/search-jobs")[0];
    const searchBody = JSON.parse(String(searchCall?.[1]?.body));
    expect(searchBody.resumeCandidateIds).toEqual(storedActiveResumes.map((item) => item.id));
    expect(JSON.parse(String(callsTo("/functions/v1/assess-fit")[0]?.[1]?.body)).resume).toBe(overrideText);
    expect(JSON.parse(String(callsTo("/functions/v1/tailor-application")[0]?.[1]?.body)).resumeId).toBe(overrideId);
    const persisted = JSON.parse(String(callsTo("/rest/v1/rpc/persist_agent_result")[0]?.[1]?.body));
    expect(persisted.p_jobs[0].job.resumeId).toBe(overrideId);
  });

  it.each(["review", "reject", "invalid"])(
    "prevents drafting for verdict %s",
    async (verdict) => {
      mockAgentExecution({ verdict });

      const response = await post(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.state.status).toBe("completed");
      expect(data.state.usage.drafts).toBe(0);

      expect(callsTo("/functions/v1/tailor-application"))
        .toHaveLength(0);
    },
  );

  it("returns drafts for human approval", async () => {
    mockAgentExecution();

    const response = await post(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.state.status).toBe("awaiting_approval");

    expect(data.jobs[0].draft).toEqual({
      resume: originalResume,
      cover_letter: "Dear Hiring Team",
    });

    expect(toolCalls()).toHaveLength(3);
  });

  it("preserves usable drafts from partial searches", async () => {
    mockAgentExecution({ failedQueries: 1 });

    const response = await post(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.state.status).toBe("partial");
    expect(data.jobs[0].draft).toBeDefined();

    const [, options] =
      callsTo("/rest/v1/rpc/finish_agent_run")[0];

    expect(JSON.parse(String(options?.body)).p_status)
      .toBe("partial");
  });

  it("records failed searches and stops execution", async () => {
    mockAgentExecution({ searchFailure: true });

    const response = await post(request);
    const data = await response.json();

    expect(response.status).toBe(502);
    expect(data.state.status).toBe("failed");
    expect(toolCalls()).toHaveLength(1);

    const [, options] =
      callsTo("/rest/v1/rpc/finish_agent_run")[0];

    expect(JSON.parse(String(options?.body)).p_status)
      .toBe("failed");
  });

  it("blocks drafting when assessment fails", async () => {
    mockAgentExecution({ assessmentFailure: true });

    const response = await post(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.state.status).toBe("partial");
    expect(data.jobs).toHaveLength(1);
    expect(data.jobs[0].draft).toBeUndefined();

    expect(callsTo("/functions/v1/tailor-application"))
      .toHaveLength(0);
  });

  it("preserves assessments when draft generation fails", async () => {
    mockAgentExecution({ draftFailure: true });

    const response = await post(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.state.status).toBe("partial");
    expect(data.jobs[0].assessment.verdict).toBe("proceed");
    expect(data.jobs[0].draft).toBeUndefined();
  });
});
