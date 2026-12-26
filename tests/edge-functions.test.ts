import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (request: Request) => Promise<Response>;

const serve = vi.fn<(handler: Handler) => void>();
const fetchMock = vi.fn<typeof fetch>();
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
  fetchMock.mockReset().mockRejectedValue(new Error("Unexpected network call in test"));
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => vi.unstubAllGlobals());

function post(handler: Handler, body: unknown): Promise<Response> {
  return handler(new Request("https://edge.example.test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
}

function mockAdzunaCredentials() {
  env.set("ADZUNA_APP_ID", "fixture-app-id");
  env.set("ADZUNA_APP_KEY", "fixture-app-key");
}

const sampleListing = {
  title: "Software Engineer",
  company: { display_name: "Example Labs" },
  location: { display_name: "Remote" },
  description: "Build production services with Python, React and SQL. Work with peers on testing, application reliability and product iterations.",
  redirect_url: "https://jobs.example.test/software",
  created: "2026-01-10T00:00:00Z",
  salary_min: 100000,
  salary_max: 130000,
  category: { label: "IT Jobs" },
};

describe("search-jobs", () => {
  it("queries the US Adzuna API with inferred titles and returns a mapped listing", async () => {
    mockAdzunaCredentials();
    fetchMock.mockImplementation(async () => Response.json({ results: [sampleListing] }));

    const response = await post(searchJobs, {
      resumeText: "PYTHON, React, SQL, C++ and Machine Learning. python. 4 years of experience.",
      remoteOnly: true,
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const requests = fetchMock.mock.calls.map(([input]) => new URL(String(input)));
    expect(requests.map((url) => url.searchParams.get("what"))).toEqual([
      "Machine Learning Engineer", "AI Engineer", "Applied AI Engineer",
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
        postedDate: sampleListing.created,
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
    fetchMock.mockImplementation(async () => Response.json({ results: [] }));

    const response = await post(searchJobs, {
      resume: "Junior engineer who uses Docker.",
      location: "Los Angeles, CA",
      targetTitles: ["Data Engineer"],
      targetJobTitles: " Data Analyst, Analytics Engineer ",
    });

    const queries = fetchMock.mock.calls.map(([input]) => new URL(String(input)).searchParams);
    expect(queries.map((q) => [q.get("what"), q.get("where")])).toEqual([
      ["Data Engineer", "Los Angeles, CA"], ["Data Engineer", "Los Angeles"],
      ["Data Analyst", "Los Angeles, CA"], ["Data Analyst", "Los Angeles"],
      ["Analytics Engineer", "Los Angeles, CA"], ["Analytics Engineer", "Los Angeles"],
    ]);
    expect(await response.json()).toMatchObject({
      jobs: [],
      meta: { resumeSkills: ["docker"], seniority: "entry" },
    });
  });

  it("merges duplicates across searches and preserves the first result and distinct locations", async () => {
    mockAdzunaCredentials();
    fetchMock
      .mockResolvedValueOnce(Response.json({ results: [sampleListing] }))
      .mockResolvedValueOnce(Response.json({
        results: [
          { ...sampleListing, title: " software engineer! ", company: { display_name: "EXAMPLE  Labs" }, redirect_url: "https://jobs.example.test/duplicate" },
          { ...sampleListing, location: { display_name: "Austin" }, redirect_url: "https://jobs.example.test/austin" },
          null,
          { title: 42 },
        ],
      }));
    fetchMock.mockImplementation(async () => Response.json({ results: [] }));

    const response = await post(searchJobs, { resumeText: "Python", location: "Austin" });
    const data = await response.json();

    expect(data.meta).toMatchObject({ totalFetched: 3, totalDeduped: 2 });
    expect(data.jobs.map((job: { url: string }) => job.url)).toEqual([
      "https://jobs.example.test/austin", sampleListing.redirect_url,
    ]);
  });

  it("ranks by recommendation and score, and skips clearance roles even at a high fit score", async () => {
    mockAdzunaCredentials();
    const seniorRole = {
      ...sampleListing,
      title: "Senior Software Engineer",
      location: { display_name: "New York" },
      description: "Senior programmer with Docker and AWS. Requires ownership and mentoring.",
    };
    const clearanceRole = {
      ...sampleListing,
      company: { display_name: "Example Defence" },
      description: sampleListing.description + " A security clearance is required.",
    };
    const maybeRole = {
      ...sampleListing,
      title: "Frontend Developer",
      company: { display_name: "Example Web" },
      description: "Build accessible front ends with React and maintain a consistent experience across web products. Collaborate closely with the design team.",
    };
    fetchMock.mockImplementation(async () => Response.json({
      results: [seniorRole, clearanceRole, maybeRole, sampleListing],
    }));

    const response = await post(searchJobs, {
      resumeText: "Junior software engineer. Python, React and SQL.",
      targetTitles: ["Software Engineer"],
      remoteOnly: true,
    });

    expect(await response.json()).toMatchObject({ jobs: [
      { title: "Software Engineer", company: "Example Labs", score: 58, fitScore: 100, recommendation: "apply",
        reasons: ["Title aligns closely with your target roles", "Strong overlap with skills like python, react, sql"], gaps: [] },
      { title: "Frontend Developer", fitScore: 70, recommendation: "maybe" },
      { title: "Software Engineer", company: "Example Defence", fitScore: 100, recommendation: "skip",
        gaps: ["Requires security clearance — I don't have this"] },
      { title: "Senior Software Engineer", fitScore: 25, recommendation: "skip",
        gaps: ["This role may be too senior", "Missing skills like aws, docker"] },
    ] });
  });

  it("returns at most 20 jobs after ranking", async () => {
    mockAdzunaCredentials();
    const listings = Array.from({ length: 30 }, (_, index) => ({
      ...sampleListing, company: { display_name: `Employer ${index}` },
    }));
    fetchMock.mockImplementation(async () => Response.json({ results: listings }));

    const response = await post(searchJobs, { resumeText: "Python", remoteOnly: true });
    const data = await response.json();
    expect(data.jobs).toHaveLength(20);
    expect(data.meta.totalDeduped).toBe(30);
  });

  it("does not call Adzuna without credentials", async () => {
    const response = await post(searchJobs, { resumeText: "Python" });
    expect(response.status).toBe(500);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not propagate provider response bodies or fetch errors", async () => {
    mockAdzunaCredentials();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock
      .mockResolvedValueOnce(new Response("private provider detail", { status: 429 }))
      .mockRejectedValueOnce(new Error("https://provider.example.test?app_key=fixture-app-key"));

    const response = await post(searchJobs, { resumeText: "Python" });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Job search could not complete" });
    expect(warning.mock.calls).toEqual([["Adzuna search failed:", 429]]);
    expect(error.mock.calls).toEqual([["Job search could not complete"]]);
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
const application = {
  resume: "# Taylor Example\nBuilt Python services.",
  cover_letter: "Dear Example Labs Hiring Team,\nI build Python services.",
};

describe("tailor-application", () => {
  it("returns typed Anthropic output and sends the candidate and job context", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    env.set("ANTHROPIC_MODEL", "configured-test-model");
    env.set("OPENAI_API_KEY", "fixture-openai");
    fetchMock.mockResolvedValueOnce(Response.json({ content: [
      { type: "thinking", thinking: "ignored" },
      { type: "text", text: JSON.stringify(application) },
    ] }));

    const response = await post(tailorApplication, tailorRequest);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(application);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const request = JSON.parse(String(options?.body));
    expect(request.model).toBe("configured-test-model");
    expect(request).not.toHaveProperty("temperature");
    expect(request.messages[0].content).toContain(tailorRequest.resume);
    expect(request.messages[0].content).toContain("Title: Backend Engineer");
    expect(request.messages[0].content).toContain("Location: Remote");
    expect(request.messages[0].content).toContain("- Kubernetes");
    expect(request.messages[0].content).toContain("- Python services");
  });

  it("falls back to the OpenAI Responses API after an Anthropic failure", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    env.set("OPENAI_API_KEY", "fixture-openai");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock
      .mockResolvedValueOnce(new Response("private upstream detail", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ output: [
        { type: "reasoning" },
        { type: "message", content: [{ type: "output_text", text: JSON.stringify(application) }] },
      ] }));

    const response = await post(tailorApplication, tailorRequest);
    expect(await response.json()).toEqual(application);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.anthropic.com/v1/messages", "https://api.openai.com/v1/responses",
    ]);
    expect(error.mock.calls).toEqual([["Anthropic tailoring failed:", 503]]);
  });

  it("uses the local template when configured providers return invalid output", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    env.set("OPENAI_API_KEY", "fixture-openai");
    fetchMock
      .mockResolvedValueOnce(Response.json({ content: [{ type: "text", text: "invalid JSON" }] }))
      .mockResolvedValueOnce(Response.json({ output_text: JSON.stringify({ resume: 123, cover_letter: "Draft" }) }));

    const response = await post(tailorApplication, tailorRequest);
    const data = await response.json();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(data.resume).toContain("Tailored for Backend Engineer\nFocus on: Python services");
    expect(data.cover_letter).toContain("Dear Example Labs Hiring Team,");
    expect(data.cover_letter).toContain("Sincerely,\nTaylor Example");
  });

  it("uses the local template without credentials and avoids treating an email as a name", async () => {
    const response = await post(tailorApplication, {
      resume: "\n candidate@example.test \nBuilt Python services.",
      job: { title: "Backend Engineer", company: "Unknown Company" },
    });
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.cover_letter).toMatch(/^Dear Hiring Team,[\s\S]*Sincerely,\nYour Name$/);
    expect(data.resume).toContain("Focus on: relevant experience");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...tailorRequest, resume: {} }, "Missing resume"],
    [{ ...tailorRequest, job: { title: "" } }, "Missing job data"],
  ])("validates candidate and job inputs before any provider call", async (body, message) => {
    const response = await post(tailorApplication, body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: message });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("assess-fit", () => {
  const request = { resume: tailorRequest.resume, jobDescription: "Backend Engineer" };

  it("joins valid text blocks and skips other or malformed provider blocks", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    fetchMock.mockResolvedValueOnce(Response.json({ content: [
      null,
      { type: "text", text: 42 },
      { type: "text", text: "Strong match" },
      { type: "thinking", text: "ignored" },
      { type: "text", text: "Some gaps" },
    ] }));

    const response = await post(assessFit, request);
    expect(await response.json()).toEqual({ assessment: "Strong match\nSome gaps" });
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(JSON.parse(String(options?.body))).toMatchObject({ model: "claude-sonnet-5-5" });
  });

  it("rejects invalid input before any provider call", async () => {
    const response = await post(assessFit, { ...request, jobDescription: [] });
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves the upstream error status while suppressing its body", async () => {
    env.set("ANTHROPIC_API_KEY", "fixture-anthropic");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(Response.json({ error: { message: "private upstream detail" } }, { status: 429 }));

    const response = await post(assessFit, request);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "AI request failed" });
    expect(error.mock.calls).toEqual([["Anthropic assessment failed:", 429]]);
  });
});
