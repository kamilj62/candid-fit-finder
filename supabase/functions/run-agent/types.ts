export type AgentStatus =
  | "running"
  | "completed"
  | "partial"
  | "failed"
  | "awaiting_approval";

export type AgentTool =
  | "search_jobs"
  | "assess_fit"
  | "tailor_application";

export interface AgentBudget {
  maxSearches: number;
  maxJobs: number;
  maxAssessments: number;
  maxDrafts: number;
  maxToolCalls: number;
  maxRuntimeMs: number;
}

export const DEFAULT_AGENT_BUDGET: Readonly<AgentBudget> =
  Object.freeze({
    maxSearches: 3,
    maxJobs: 20,
    maxAssessments: 5,
    maxDrafts: 3,
    maxToolCalls: 15,
    maxRuntimeMs: 90000,
  });

export interface AgentUsage {
  searches: number;
  jobs: number;
  assessments: number;
  drafts: number;
  toolCalls: number;
}

export interface AgentRequest {
  resumeId: string;
  resumeSelectionMode?: "manual" | "automatic";
  /** Server-populated, owner-validated comparison set shared with search-jobs. */
  resumeCandidateIds?: string[];
  targetTitles: string[];
  location: string;
  radiusMiles?: 10 | 25 | 50;
  searchMode: "remote" | "nearby" | "both";
  seniority?: "entry" | "mid" | "senior";
}

export interface AgentEvent {
  sequence: number;
  tool: AgentTool;
  status: "completed" | "failed" | "skipped";
  timestamp: string;
  durationMs: number;
  message: string;
}

export interface AgentState {
  runId: string;
  status: AgentStatus;
  startedAt: string;
  usage: AgentUsage;
  events: AgentEvent[];
}

export function createAgentState(runId: string): AgentState {
  return {
    runId,
    status: "running",
    startedAt: new Date().toISOString(),
    usage: {
      searches: 0,
      jobs: 0,
      assessments: 0,
      drafts: 0,
      toolCalls: 0,
    },
    events: [],
  };
}
