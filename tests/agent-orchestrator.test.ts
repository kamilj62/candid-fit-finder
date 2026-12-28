import { describe, expect, it, vi } from "vitest";

import { runAgent } from "../supabase/functions/run-agent/orchestrator";
import type { MandatoryEligibilityAssessment } from "../supabase/functions/search-jobs/eligibility";
import {
  createAgentState,
  DEFAULT_AGENT_BUDGET,
  type AgentRequest,
} from "../supabase/functions/run-agent/types";

import {
  reserveToolCall,
} from "../supabase/functions/run-agent/guardrails";

import {
  selectCandidates,
  type AgentJob,
} from "../supabase/functions/run-agent/tools";

const request: AgentRequest = {
  resumeId: "test-resume",
  targetTitles: ["AI Engineer"],
  location: "Los Angeles, CA",
  searchMode: "both",
  seniority: "entry",
};

const resume = "Python, FastAPI, machine learning";

function makeJob(
  id: string,
  score: number,
  recommendation: AgentJob["recommendation"],
): AgentJob {
  return {
    id,
    externalId: id,
    title: "AI Engineer",
    company: "Test Company",
    location: "Los Angeles",
    description: "Python and machine learning",
    fitScore: score,
    recommendation,
    reasons: [],
    gaps: [],
    uncertainties: [],
  };
}

function mockTools(jobs: AgentJob[] = []) {
  return {
    search_jobs: vi.fn(async () => ({
      jobs,
      partial: false,
    })),
    assess_fit: vi.fn(async () => ({
      assessment: "Strong technical alignment",
      verdict: "proceed" as "proceed" | "review" | "reject",
    })),
    tailor_application: vi.fn(async () => ({
      resume,
      cover_letter: "Dear Hiring Team",
    })),
  };
}

describe("Agent guardrails", () => {
  it("enforces the search budget", () => {
    const state = createAgentState("test");

    for (let i = 0; i < 3; i++) {
      expect(
        reserveToolCall("search_jobs", state).allowed,
      ).toBe(true);
    }

    expect(
      reserveToolCall("search_jobs", state).allowed,
    ).toBe(false);

    expect(state.usage.searches).toBe(3);
  });

  it("enforces the total tool budget", () => {
    const state = createAgentState("test");
    state.usage.toolCalls = 15;

    expect(
      reserveToolCall("assess_fit", state).allowed,
    ).toBe(false);
  });

  it("blocks calls after completion", () => {
    const state = createAgentState("test");
    state.status = "completed";

    expect(
      reserveToolCall("search_jobs", state).allowed,
    ).toBe(false);
  });

  it("enforces the runtime budget", () => {
    const state = createAgentState("test");

    state.startedAt = new Date(
      Date.now() - 100000,
    ).toISOString();

    expect(
      reserveToolCall("search_jobs", state).allowed,
    ).toBe(false);
  });
});

describe("Candidate selection", () => {
  it("excludes skipped jobs and duplicates", () => {
    const jobs = [
      makeJob("a", 90, "apply"),
      makeJob("a", 80, "apply"),
      makeJob("b", 60, "maybe"),
      makeJob("c", 20, "skip"),
    ];

    const selected = selectCandidates(jobs, 20);

    expect(selected.map((job) => job.id))
      .toEqual(["a", "b"]);

    expect(selected[0].fitScore).toBe(90);
  });
});

describe("Agent orchestrator", () => {
  it("blocks assessment and drafting when the shared eligibility evaluator confirms a mandatory conflict", async () => {
    const tools = mockTools([makeJob("doctoral", 99, "apply")]);
    const conflict: MandatoryEligibilityAssessment = {
      status: "incompatible", checks: [], conflicts: ["currently enrolled in a doctoral program"], unresolved: [],
    };
    const result = await runAgent("test", request, resume, tools, DEFAULT_AGENT_BUDGET, () => conflict);
    expect(result.jobs[0]).toMatchObject({
      job: { recommendation: "skip" },
      assessment: { verdict: "reject" },
      eligibilityAssessment: conflict,
    });
    expect(tools.assess_fit).not.toHaveBeenCalled();
    expect(tools.tailor_application).not.toHaveBeenCalled();
  });

  it("keeps unresolved mandatory eligibility at review even when assessment says proceed", async () => {
    const tools = mockTools([makeJob("unknown", 99, "apply")]);
    const unresolved: MandatoryEligibilityAssessment = {
      status: "unknown", checks: [], conflicts: [], unresolved: ["current doctoral enrollment"],
    };
    const result = await runAgent("test", request, resume, tools, DEFAULT_AGENT_BUDGET, () => unresolved);
    expect(result.jobs[0]).toMatchObject({ job: { recommendation: "maybe" }, assessment: { verdict: "review" } });
    expect(result.jobs[0]?.draft).toBeUndefined();
    expect(tools.assess_fit).toHaveBeenCalledTimes(1);
    expect(tools.tailor_application).not.toHaveBeenCalled();
  });

  it("prepares drafts and awaits approval", async () => {
    const tools = mockTools([
      makeJob("a", 90, "apply"),
      makeJob("b", 65, "maybe"),
      makeJob("c", 20, "skip"),
    ]);

    const result = await runAgent(
      "test", request, resume, tools,
    );

    expect(result.state.status)
      .toBe("awaiting_approval");

    expect(result.jobs).toHaveLength(2);
    expect(tools.search_jobs).toHaveBeenCalledTimes(1);
    expect(tools.assess_fit).toHaveBeenCalledTimes(2);

    expect(tools.tailor_application)
      .toHaveBeenCalledTimes(1);

    expect(result.state.usage.toolCalls).toBe(4);
    expect(result.jobs[0].draft).toBeDefined();
    expect(result.jobs[1].draft).toBeUndefined();
  });

  it("respects assessment and draft budgets", async () => {
    const tools = mockTools(
      Array.from({ length: 10 }, (_, i) =>
        makeJob(String(i), 90, "apply"),
      ),
    );

    const result = await runAgent(
      "test",
      request,
      resume,
      tools,
      {
        ...DEFAULT_AGENT_BUDGET,
        maxAssessments: 2,
        maxDrafts: 1,
      },
    );

    expect(result.state.usage.assessments).toBe(2);
    expect(result.state.usage.drafts).toBe(1);
  });

  it("handles empty search results", async () => {
    const tools = mockTools();

    const result = await runAgent(
      "test", request, resume, tools,
    );

    expect(result.state.status).toBe("completed");
    expect(result.jobs).toHaveLength(0);
    expect(tools.assess_fit).not.toHaveBeenCalled();
    expect(tools.tailor_application)
      .not.toHaveBeenCalled();
  });

  it("assesses and drafts each automatically selected job using its own original résumé", async () => {
    const job = { ...makeJob("per-resume", 89, "apply"), resumeId: "resume-ml", resumeSelectionMode: "automatic" as const };
    const tools = mockTools([job]);
    const mlResume = "Synthetic PyTorch and machine learning résumé";
    const evaluate = vi.fn(() => ({ status: "eligible", checks: [], conflicts: [], unresolved: [] }) as MandatoryEligibilityAssessment);
    const result = await runAgent("test", { ...request, resumeSelectionMode: "automatic" }, resume, tools, DEFAULT_AGENT_BUDGET, evaluate, (id) => id === "resume-ml" ? mlResume : undefined);
    expect(evaluate).toHaveBeenCalledWith(job, mlResume);
    expect(tools.assess_fit).toHaveBeenCalledWith(expect.objectContaining({ id: job.id }), mlResume, expect.any(AbortSignal));
    expect(tools.tailor_application).toHaveBeenCalledWith(expect.objectContaining({ id: job.id }), "resume-ml", expect.any(AbortSignal));
    expect(result.jobs[0].job.resumeId).toBe("resume-ml");
  });

  it("handles search failures", async () => {
    const tools = mockTools();

    tools.search_jobs.mockRejectedValueOnce(
      new Error("Search unavailable"),
    );

    const result = await runAgent(
      "test", request, resume, tools,
    );

    expect(result.state.status).toBe("failed");
    expect(result.state.usage.searches).toBe(1);
    expect(tools.assess_fit).not.toHaveBeenCalled();
  });

  it("recovers from individual assessment failures", async () => {
    const tools = mockTools([
      makeJob("a", 95, "apply"),
      makeJob("b", 85, "apply"),
    ]);

    tools.assess_fit.mockRejectedValueOnce(
      new Error("Assessment unavailable"),
    );

    const result = await runAgent(
      "test", request, resume, tools,
    );

    expect(result.state.status).toBe("partial");
    expect(result.state.usage.assessments).toBe(2);
    expect(result.jobs[0].draft).toBeUndefined();
    expect(result.jobs[1].draft).toBeDefined();
  });
});

describe("Agent execution resilience", () => {
  it("stops waiting for an unresponsive search tool", async () => {
    const tools = mockTools();

    tools.search_jobs.mockImplementationOnce(
      () => new Promise(() => {}),
    );

    const result = await runAgent(
      "timeout-test",
      request,
      resume,
      tools,
      {
        ...DEFAULT_AGENT_BUDGET,
        maxRuntimeMs: 50,
      },
    );

    expect(result.state.status).toBe("failed");
    expect(result.state.events[0].message)
      .toBe("Execution deadline exceeded");

    expect(tools.assess_fit).not.toHaveBeenCalled();
    expect(tools.tailor_application)
      .not.toHaveBeenCalled();
  });

  it("propagates cancellation to the active tool", async () => {
    let receivedSignal: AbortSignal | undefined;

    const tools = {
      ...mockTools(),
      search_jobs: vi.fn(
        (_request: AgentRequest, signal: AbortSignal) => {
          receivedSignal = signal;

          return new Promise<{
            jobs: AgentJob[];
            partial: boolean;
          }>(() => {});
        },
      ),
    };

    const result = await runAgent(
      "cancel-test",
      request,
      resume,
      tools,
      {
        ...DEFAULT_AGENT_BUDGET,
        maxRuntimeMs: 50,
      },
    );

    expect(receivedSignal?.aborted).toBe(true);
    expect(result.state.status).toBe("failed");
  });

  it("blocks further execution after an assessment timeout", async () => {
    const tools = mockTools([
      makeJob("a", 95, "apply"),
      makeJob("b", 85, "apply"),
    ]);

    tools.assess_fit.mockImplementationOnce(
      () => new Promise(() => {}),
    );

    const result = await runAgent(
      "assessment-timeout",
      request,
      resume,
      tools,
      {
        ...DEFAULT_AGENT_BUDGET,
        maxRuntimeMs: 50,
      },
    );

    expect(result.state.status).toBe("partial");
    expect(tools.assess_fit).toHaveBeenCalledTimes(1);
    expect(tools.tailor_application)
      .not.toHaveBeenCalled();

    expect(result.state.events.some(
      (event) =>
        event.status === "failed" &&
        event.message === "Execution deadline exceeded",
    )).toBe(true);
    expect(result.state.events.some(
      (event) =>
        event.tool === "assess_fit" &&
        event.status === "skipped" &&
        event.message === "Runtime budget exhausted",
    )).toBe(true);
  });

  it("preserves usable results from a partial search", async () => {
    const tools = mockTools();

    tools.search_jobs.mockResolvedValueOnce({
      jobs: [makeJob("a", 95, "apply")],
      partial: true,
    });

    const result = await runAgent(
      "partial-search",
      request,
      resume,
      tools,
    );

    expect(result.state.status).toBe("partial");
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0].draft).toBeDefined();
  });
});

describe("Structured assessment safeguards", () => {
  it.each(["review", "reject"] as const)(
    "blocks drafting when the verdict is %s",
    async (verdict) => {
      const tools = mockTools([
        makeJob("a", 95, "apply"),
      ]);

      tools.assess_fit.mockResolvedValueOnce({
        assessment: "Additional concerns identified",
        verdict,
      });

      const result = await runAgent(
        "verdict-test", request, resume, tools,
      );

      expect(result.state.status).toBe("completed");
      expect(result.jobs[0].assessment?.verdict)
        .toBe(verdict);
      expect(result.jobs[0].draft).toBeUndefined();
      expect(tools.tailor_application)
        .not.toHaveBeenCalled();
    },
  );

  it("blocks drafting when the verdict is missing", async () => {
    const tools = {
      ...mockTools([makeJob("a", 95, "apply")]),
      assess_fit: vi.fn(async () => ({
        assessment: "Unstructured assessment",
      } as unknown as import(
        "../supabase/functions/run-agent/tools"
      ).AssessmentResult)),
    };

    const result = await runAgent(
      "missing-verdict", request, resume, tools,
    );

    expect(result.jobs[0].draft).toBeUndefined();
    expect(tools.tailor_application)
      .not.toHaveBeenCalled();
  });

  it("blocks drafting when the verdict is invalid", async () => {
    const tools = {
      ...mockTools([makeJob("a", 95, "apply")]),
      assess_fit: vi.fn(async () => ({
        assessment: "Invalid provider response",
        verdict: "approved",
      } as unknown as import(
        "../supabase/functions/run-agent/tools"
      ).AssessmentResult)),
    };

    const result = await runAgent(
      "invalid-verdict", request, resume, tools,
    );

    expect(result.jobs[0].draft).toBeUndefined();
    expect(tools.tailor_application)
      .not.toHaveBeenCalled();
  });

  it("cannot override a maybe recommendation", async () => {
    const tools = mockTools([
      makeJob("a", 70, "maybe"),
    ]);

    const result = await runAgent(
      "maybe-test", request, resume, tools,
    );

    expect(result.jobs[0].assessment?.verdict)
      .toBe("proceed");
    expect(result.jobs[0].draft).toBeUndefined();
    expect(tools.tailor_application)
      .not.toHaveBeenCalled();
  });
});
