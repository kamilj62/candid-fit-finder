import { describe, expect, it, vi } from "vitest";
import { createAgentTools } from "../supabase/functions/run-agent/adapters";
import type { AgentJob } from "../supabase/functions/run-agent/tools";
import type { AgentRequest } from "../supabase/functions/run-agent/types";

const request: AgentRequest = {
  resumeId: "test-resume",
  targetTitles: ["AI Engineer"],
  location: "Los Angeles, CA",
  searchMode: "both",
  seniority: "entry",
};

const job: AgentJob = {
  id: "job-1",
  externalId: "external-1",
  title: "AI Engineer",
  company: "Test Company",
  location: "Los Angeles",
  description: "Python and machine learning",
  fitScore: 95,
  recommendation: "apply",
  reasons: ["Python experience"],
  gaps: [],
  uncertainties: [],
};

function setup(body: unknown, status = 200) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(body, { status }),
  );

  const tools = createAgentTools({
    supabaseUrl: "https://db.example.test/",
    anonKey: "fixture-public-key",
    accessToken: "fixture-user-token",
    fetcher,
  });

  const controller = new AbortController();

  return { tools, fetcher, controller };
}

describe("Agent tool adapters", () => {
  it("forwards user authentication and cancellation", async () => {
    const { tools, fetcher, controller } = setup({
      jobs: [job],
      meta: { failedQueries: 0 },
    });

    const result = await tools.search_jobs(
      request, controller.signal,
    );

    const [url, options] = fetcher.mock.calls[0];
    const headers = new Headers(options?.headers);

    expect(url).toBe(
      "https://db.example.test/functions/v1/search-jobs",
    );
    expect(headers.get("authorization"))
      .toBe("Bearer fixture-user-token");
    expect(headers.get("apikey"))
      .toBe("fixture-public-key");
    expect(options?.signal).toBe(controller.signal);
    expect(options?.redirect).toBe("error");
    expect(options?.method).toBe("POST");
    expect(JSON.parse(String(options?.body)))
      .toEqual(request);

    expect(result).toEqual({
      jobs: [job],
      partial: false,
    });
  });

  it("preserves partial search results", async () => {
    const { tools, controller } = setup({
      jobs: [job],
      meta: { failedQueries: 1 },
    });

    const result = await tools.search_jobs(
      request, controller.signal,
    );

    expect(result.partial).toBe(true);
    expect(result.jobs).toHaveLength(1);
  });

  it.each([
    { ...job, fitScore: 101 },
    { ...job, fitScore: -1 },
    { ...job, recommendation: "approved" },
    { ...job, gaps: null },
    { ...job, description: null },
  ])("rejects malformed job records", async (badJob) => {
    const { tools, controller } = setup({
      jobs: [badJob],
      meta: { failedQueries: 0 },
    });

    await expect(
      tools.search_jobs(request, controller.signal),
    ).rejects.toThrow("Invalid job search response");
  });

  it("rejects oversized search results", async () => {
    const { tools, controller } = setup({
      jobs: Array.from({ length: 21 }, () => job),
      meta: { failedQueries: 0 },
    });

    await expect(
      tools.search_jobs(request, controller.signal),
    ).rejects.toThrow("Invalid job search response");
  });

  it("rejects invalid search metadata", async () => {
    const { tools, controller } = setup({
      jobs: [job],
      meta: { failedQueries: -1 },
    });

    await expect(
      tools.search_jobs(request, controller.signal),
    ).rejects.toThrow("Invalid job search response");
  });

  it("forwards the correct assessment payload", async () => {
    const { tools, fetcher, controller } = setup({
      assessment: "Strong alignment",
      verdict: "proceed",
    });

    const result = await tools.assess_fit(
      job, "Python experience", controller.signal,
    );

    const [url, options] = fetcher.mock.calls[0];

    expect(url).toBe(
      "https://db.example.test/functions/v1/assess-fit",
    );
    expect(JSON.parse(String(options?.body))).toEqual({
      jobId: job.id,
      jobDescription: job.description,
      resume: "Python experience",
    });
    expect(result.verdict).toBe("proceed");
  });

  it.each([undefined, "approved", null])(
    "defaults invalid verdicts to review",
    async (verdict) => {
      const { tools, controller } = setup({
        assessment: "Candidate assessment",
        verdict,
      });

      const result = await tools.assess_fit(
        job, "Python experience", controller.signal,
      );

      expect(result.verdict).toBe("review");
    },
  );

  it("rejects empty assessment content", async () => {
    const { tools, controller } = setup({
      assessment: "",
      verdict: "proceed",
    });

    await expect(
      tools.assess_fit(
        job, "Python experience", controller.signal,
      ),
    ).rejects.toThrow("Invalid assessment response");
  });

  it("forwards the selected resume ID for tailoring", async () => {
    const { tools, fetcher, controller } = setup({
      resume: "Original candidate experience",
      cover_letter: "Dear Hiring Team",
    });

    const result = await tools.tailor_application(
      job, request.resumeId, controller.signal,
    );

    const [url, options] = fetcher.mock.calls[0];

    expect(url).toBe(
      "https://db.example.test/functions/v1/tailor-application",
    );

    expect(JSON.parse(String(options?.body))).toEqual({
      resumeId: request.resumeId,
      job: {
        id: job.id,
        source: job.source,
        title: job.title,
        company: job.company,
        location: job.location,
        description: job.description,
      },
    });

    expect(result.cover_letter).toBe("Dear Hiring Team");
  });

  it("rejects incomplete application drafts", async () => {
    const { tools, controller } = setup({
      resume: "Candidate resume",
      cover_letter: "",
    });

    await expect(
      tools.tailor_application(
        job, request.resumeId, controller.signal,
      ),
    ).rejects.toThrow("Invalid application draft");
  });

  it("suppresses sensitive upstream error details", async () => {
    const { tools, controller } = setup({
      error: "Sensitive upstream information",
    }, 429);

    await expect(
      tools.search_jobs(request, controller.signal),
    ).rejects.toThrow(
      /^Agent tool search-jobs failed \(429\)$/,
    );
  });
});
