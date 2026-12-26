// @vitest-environment node

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (request: Request) => Promise<Response>;

const serve = vi.fn<(handler: Handler) => void>();
const fetchMock = vi.fn<typeof fetch>();
const providerFetch = vi.fn<typeof fetch>();
const userId = "81639c92-e478-48b8-9db5-8c6492793030";
const runId = "3dfdf0d0-c37d-4e27-9204-6aa90bc5ceb2";
const authHeader = { authorization: "Bearer fixture-user-jwt" };
let quotaResponse: unknown;
let matchStatus: "discovered" | "saved" | "dismissed";
let storedIds: Map<string, string>;
let authStatus: number;
let storedResume: string | null;
let authUser: unknown;

const env = new Map<string, string>();

let searchJobs: Handler;
let tailorApplication: Handler;
let assessFit: Handler;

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
});

beforeEach(() => {
  env.clear();
  env.set("SUPABASE_URL", "https://db.example.test");
  env.set("SUPABASE_ANON_KEY", "fixture-public-key");
  env.set("SUPABASE_SERVICE_ROLE_KEY", "fixture-server-key");
  quotaResponse = { run_id: runId };
  matchStatus = "discovered";
  authStatus = 200;
  authUser = { id: userId, role: "authenticated" };
  storedResume = null;
  storedIds = new Map();
  providerFetch.mockReset().mockRejectedValue(new Error("Unexpected provider call in test"));
  fetchMock.mockReset().mockImplementation(async (input, init) => {
    expect(init?.redirect).toBe("error");
    const url = new URL(String(input));
    if (url.origin !== "https://db.example.test") return providerFetch(input, init);
    if (url.pathname === "/auth/v1/user") {
      expect(new Headers(init?.headers).get("authorization")).toBe(authHeader.authorization);
      return Response.json(authUser, { status: authStatus });
    }
    if (url.pathname === "/rest/v1/resumes") {
      expect(new Headers(init?.headers).get("authorization")).toBe(authHeader.authorization);
      expect(url.searchParams.get("user_id")).toBe(`eq.${userId}`);
      return Response.json(storedResume === null ? [] : [{ resume_text: storedResume }]);
    }
    const body = JSON.parse(String(init?.body));
    expect(body.p_user_id).toBe(userId);
    if (url.pathname.endsWith("/reserve_agent_run")) return Response.json(quotaResponse);
    if (url.pathname.endsWith("/finish_agent_run")) return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/record_job_search")) {
      return Response.json(body.p_matches.map(({ externalId }: { externalId: string }) => {
        let id = storedIds.get(externalId);
        if (!id) {
          id = `81639c92-e478-48b8-9db5-${String(storedIds.size + 1).padStart(12, "0")}`;
          storedIds.set(externalId, id);
        }
        return { externalId, id, status: matchStatus };
      }));
    }
    throw new Error("Unexpected Supabase request in test");
  });
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => vi.unstubAllGlobals());

function post(handler: Handler, body: unknown): Promise<Response> {
  return handler(new Request("https://edge.example.test", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeader },
    body: JSON.stringify(body),
  }));
}

function mockAdzunaCredentials() {
  env.set("ADZUNA_APP_ID", "fixture-app-id");
  env.set("ADZUNA_APP_KEY", "fixture-app-key");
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
      expect(url.searchParams.get("results_per_page")).toBe("10");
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
        category: "IT Jobs",
      }],
      meta: {
        inferredTitles: ["Machine Learning Engineer", "AI Engineer", "Python Developer"],
        seniority: "mid",
        resumeSkills: ["python", "c++", "react", "sql", "machine learning"],
        totalFetched: 3,
        totalDeduped: 1,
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
    expect(await response.json()).toMatchObject({
      jobs: [],
      meta: { resumeSkills: ["docker"], seniority: "entry" },
    });
  });

  it("merges repeated external IDs across searches and preserves distinct listings at the same employer", async () => {
    mockAdzunaCredentials();
    providerFetch
      .mockResolvedValueOnce(Response.json({ results: [sampleListing] }))
      .mockResolvedValueOnce(Response.json({
        results: [
          { ...sampleListing, title: " software engineer! ", company: { display_name: "EXAMPLE  Labs" }, redirect_url: "https://jobs.example.test/duplicate" },
          { ...sampleListing, id: "adzuna-example-2", location: { display_name: "Austin" }, redirect_url: "https://jobs.example.test/austin" },
          null,
          { title: 42 },
        ],
      }));
    providerFetch.mockImplementation(async () => Response.json({ results: [] }));

    const response = await post(searchJobs, { resumeText: "Python", location: "Austin" });
    const data = await response.json();

    expect(data.meta).toMatchObject({ totalFetched: 3, totalDeduped: 2 });
    expect(data.jobs.map((job: { url: string }) => job.url)).toEqual([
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
    expect(await response.json()).toMatchObject({ jobs: [
      { externalId: "adzuna-example-1", fitScore: 94, recommendation: "apply",
        requiredSkills: ["python", "react", "sql"], preferredSkills: ["docker"], gaps: [] },
      { externalId: "adzuna-clearance", fitScore: 72, recommendation: "maybe",
        uncertainties: ["Verify clearance requirements and eligibility directly"] },
      { externalId: "adzuna-missing", fitScore: 33, recommendation: "skip",
        gaps: ["Required skills not evidenced in the résumé: aws, kubernetes"] },
    ] });

    const confirmed = await post(searchJobs, { ...options,
      resumeText: "Junior software engineer. Python, React and SQL. I do not have a security clearance." });
    const data = await confirmed.json();
    expect(data.jobs).toContainEqual(expect.objectContaining({
      externalId: "adzuna-clearance", fitScore: 35, recommendation: "skip",
      gaps: ["The listing requires clearance and the résumé explicitly states the candidate does not have it"],
    }));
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
    const response = await post(searchJobs, { resumeText: "Python" });
    expect(response.status).toBe(500);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("returns partial results and records provider failure without logging upstream content", async () => {
    mockAdzunaCredentials();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    providerFetch
      .mockResolvedValueOnce(new Response("private provider detail", { status: 429 }))
      .mockRejectedValueOnce(new Error("https://provider.example.test?app_key=fixture-app-key"))
      .mockImplementation(async () => Response.json({ results: [sampleListing] }));

    const response = await post(searchJobs, { resumeText: "Python" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ jobs: [{ externalId: sampleListing.id }], meta: { failedQueries: 2 } });
    expect(warning.mock.calls).toEqual([["Adzuna search failed:", 429]]);
    const finished = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/finish_agent_run"));
    expect(JSON.parse(String(finished?.[1]?.body))).toMatchObject({ p_status: "partial" });
  });

  it("returns an explicit error when every Adzuna query fails", async () => {
    mockAdzunaCredentials();
    providerFetch.mockRejectedValue(new Error("private upstream detail"));
    const response = await post(searchJobs, { resumeText: "Python" });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Adzuna search is temporarily unavailable" });
  });

  it.each([
    ["remote", ["adzuna-example-1"]],
    ["nearby", ["local"]],
    ["both", ["adzuna-example-1", "local"]],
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
    expect(data.jobs.map((job: { externalId: string }) => job.externalId).sort()).toEqual(ids);
    expect(data.meta).toMatchObject({ seniority: "senior", inferredTitles: ["Cloud Engineer"] });
    expect(providerFetch).toHaveBeenCalledTimes(mode === "remote" ? 1 : 2);
  });

  it("reuses the same persisted ID and suppresses dismissed results", async () => {
    mockAdzunaCredentials();
    providerFetch.mockImplementation(async () => Response.json({ results: [sampleListing] }));
    const input = { resumeText: "Python", searchMode: "remote", targetTitles: ["Backend Engineer"] };
    const first = await (await post(searchJobs, input)).json();
    matchStatus = "saved";
    const second = await (await post(searchJobs, input)).json();
    expect(second.jobs[0]).toMatchObject({ id: first.jobs[0].id, status: "saved", externalId: sampleListing.id });

    matchStatus = "dismissed";
    const third = await (await post(searchJobs, input)).json();
    expect(third.jobs).toEqual([]);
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
    const persistence = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/record_job_search"));
    expect(JSON.parse(String(persistence?.[1]?.body))).toMatchObject({ p_resume_id: resumeId, p_user_id: userId });
  });
});

const tailorRequest = {
  resume: "Taylor Example\n\nBuilt Python services.",
  job: {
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
}

describe("tailor-application", () => {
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
    expect(data.cover_letter).toContain("Sincerely,\nTaylor Example");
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

  it("uses the local template without credentials and avoids treating an email as a name", async () => {
    const response = await post(tailorApplication, {
      resume: "\n candidate@example.test \nBuilt Python services.",
      job: { title: "Backend Engineer", company: "Unknown Company" },
    });
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.cover_letter).toMatch(/^Dear Hiring Team,[\s\S]*Sincerely,\nYour Name$/);
    expect(data.resume).toContain("Review your original experience for this role.");
    expect(providerFetch).not.toHaveBeenCalled();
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

describe("assess-fit", () => {
  const request = { resume: tailorRequest.resume, jobDescription: "Backend Engineer" };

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
    quotaResponse = {};
    const response = await post(tailorApplication, tailorRequest);
    expect(response.status).toBe(503);
    expect(providerFetch).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith("Protected endpoint could not complete:", "tailor-application");
  });
});

describe("Structured fit assessment responses", () => {
  const request = {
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
