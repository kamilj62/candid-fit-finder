import type { AgentBudget } from "./types.ts";

export const PRODUCTION_AGENT_BUDGET:
  Readonly<AgentBudget> = Object.freeze({
    maxSearches: 1,
    maxJobs: 20,
    maxAssessments: 4,
    maxDrafts: 3,
    maxToolCalls: 8,
    maxRuntimeMs: 90000,
  });
