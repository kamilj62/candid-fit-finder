import type { AgentRequest } from "./types.ts";
import type { ScoreBreakdown } from "../search-jobs/fit.ts";

export interface AgentJob {
  id: string;
  resumeId?: string;
  recommendedResumeId?: string;
  resumeSelectionMode?: "manual" | "automatic";
  resumeSelectionReason?: string;
  resumeScores?: Array<{
    resumeId: string;
    resumeLabel: string;
    fitScore: number;
    originalFitScore: number;
    eligibilityPenalty: number;
    recommendation: "apply" | "maybe" | "skip";
    scoringBreakdown?: ScoreBreakdown;
  }>;
  externalId: string;
  title: string;
  company: string;
  location: string;
  description: string;
  source?: string;
  sourceAttribution?: string;
  url?: string | null;
  sourceUrl?: string | null;
  applicationUrl?: string | null;
  providerMetadata?: Record<string, unknown>;
  fitScore: number;
  originalFitScore?: number;
  eligibilityPenalty?: number;
  eligibilityPenalties?: Array<{ requirement: string; points: number }>;
  eligibilityAssessment?: {
    status: "eligible" | "incompatible" | "unknown" | "not_required";
    checks: Array<{ kind: string; status: string; requirement: string; evidence: string[]; alternatives?: string[] }>;
    conflicts: string[];
    unresolved: string[];
  };
  recommendation: "apply" | "maybe" | "skip";
  reasons: string[];
  gaps: string[];
  uncertainties: string[];
}

export interface SearchResult {
  jobs: AgentJob[];
  partial: boolean;
}

export type AssessmentVerdict =
  | "proceed"
  | "review"
  | "reject";

export interface AssessmentResult {
  assessment: string;
  verdict: AssessmentVerdict;
}

export interface DraftResult {
  resume: string;
  cover_letter: string;
}

export interface AgentTools {
  search_jobs: (
    request: AgentRequest,
    signal: AbortSignal,
  ) => Promise<SearchResult>;

  assess_fit: (
    job: AgentJob,
    resume: string,
    signal: AbortSignal,
  ) => Promise<AssessmentResult>;

  tailor_application: (
    job: AgentJob,
    resumeId: string,
    signal: AbortSignal,
  ) => Promise<DraftResult>;
}

export function selectCandidates(
  jobs: AgentJob[],
  limit: number,
): AgentJob[] {
  const unique = new Map<string, AgentJob>();

  for (const job of jobs) {
    if (job.recommendation === "skip") continue;

    const existing = unique.get(job.externalId);

    if (!existing || job.fitScore > existing.fitScore) {
      unique.set(job.externalId, job);
    }
  }

  return [...unique.values()]
    .sort((a, b) => {
      const priority = { apply: 0, maybe: 1, skip: 2 };

      return (
        priority[a.recommendation] -
        priority[b.recommendation] ||
        b.fitScore - a.fitScore
      );
    })
    .slice(0, Math.max(0, limit));
}
