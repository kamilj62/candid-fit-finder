import {
  DEFAULT_AGENT_BUDGET,
  type AgentBudget,
  type AgentState,
  type AgentTool,
} from "./types.ts";

export type GuardrailDecision =
  | { allowed: true }
  | { allowed: false; reason: string };

export function canExecuteTool(
  tool: AgentTool,
  state: AgentState,
  budget: Readonly<AgentBudget> = DEFAULT_AGENT_BUDGET,
  now: number = Date.now(),
): GuardrailDecision {
  const { usage } = state;

  if (state.status !== "running") {
    return {
      allowed: false,
      reason: "Agent is not running",
    };
  }

  const startedAt = Date.parse(state.startedAt);

  if (!Number.isFinite(startedAt)) {
    return {
      allowed: false,
      reason: "Invalid execution start time",
    };
  }

  if (now - startedAt >= budget.maxRuntimeMs) {
    return {
      allowed: false,
      reason: "Runtime budget exhausted",
    };
  }

  if (usage.toolCalls >= budget.maxToolCalls) {
    return {
      allowed: false,
      reason: "Tool call budget exhausted",
    };
  }

  switch (tool) {
    case "search_jobs":
      if (usage.searches >= budget.maxSearches) {
        return {
          allowed: false,
          reason: "Search budget exhausted",
        };
      }

      if (usage.jobs >= budget.maxJobs) {
        return {
          allowed: false,
          reason: "Job evaluation budget exhausted",
        };
      }
      break;

    case "assess_fit":
      if (usage.assessments >= budget.maxAssessments) {
        return {
          allowed: false,
          reason: "Assessment budget exhausted",
        };
      }
      break;

    case "tailor_application":
      if (usage.drafts >= budget.maxDrafts) {
        return {
          allowed: false,
          reason: "Draft budget exhausted",
        };
      }
      break;

    default:
      return {
        allowed: false,
        reason: "Unregistered tool",
      };
  }

  return { allowed: true };
}

export function reserveToolCall(
  tool: AgentTool,
  state: AgentState,
  budget: Readonly<AgentBudget> = DEFAULT_AGENT_BUDGET,
): GuardrailDecision {
  const decision = canExecuteTool(tool, state, budget);

  if (!decision.allowed) return decision;

  state.usage.toolCalls += 1;

  switch (tool) {
    case "search_jobs":
      state.usage.searches += 1;
      break;

    case "assess_fit":
      state.usage.assessments += 1;
      break;

    case "tailor_application":
      state.usage.drafts += 1;
      break;
  }

  return { allowed: true };
}
