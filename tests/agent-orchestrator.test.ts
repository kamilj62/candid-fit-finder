import { describe, expect, it, vi } from "vitest";

import { runAgent } from "../supabase/functions/run-agent/orchestrator";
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
