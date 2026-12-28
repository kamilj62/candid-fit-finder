import {
  createAgentState,
  DEFAULT_AGENT_BUDGET,
  type AgentBudget,
  type AgentRequest,
  type AgentState,
  type AgentTool,
} from "./types.ts";

import { reserveToolCall } from "./guardrails.ts";

import {
  selectCandidates,
  type AgentTools,
  type AgentJob,
  type AssessmentResult,
  type DraftResult,
} from "./tools.ts";
import type { MandatoryEligibilityAssessment } from "../search-jobs/eligibility.ts";
import { applyEligibilityAdjustedScore } from "../search-jobs/policy.ts";

export interface EvaluatedJob {
  job: AgentJob;
  assessment?: AssessmentResult;
  draft?: DraftResult;
  eligibilityAssessment?: MandatoryEligibilityAssessment;
}

export type EligibilityEvaluator = (job: AgentJob, resume: string) => MandatoryEligibilityAssessment;

export interface AgentResult {
  state: AgentState;
  jobs: EvaluatedJob[];
}

export async function runAgent(
  runId: string,
  request: AgentRequest,
  resume: string,
  tools: AgentTools,
  budget: Readonly<AgentBudget> = DEFAULT_AGENT_BUDGET,
  evaluateEligibility?: EligibilityEvaluator,
  readResumeText?: (resumeId: string) => string | undefined,
  loadResumeTexts?: (resumeIds: string[]) => Promise<Array<{ id: string; resumeText: string }>>,
): Promise<AgentResult> {
  const state = createAgentState(runId);
  const jobs: EvaluatedJob[] = [];
  const deadline = performance.now() + budget.maxRuntimeMs;
  let deadlineExceeded = false;

  let partial = false;

  async function execute<T>(
    tool: AgentTool,
    action: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | undefined> {
    const started = Date.now();

    function record(
      status: "completed" | "failed" | "skipped",
      message: string,
    ) {
      state.events.push({
        sequence: state.events.length + 1,
        tool,
        status,
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - started,
        message,
      });
    }

    if (deadlineExceeded || performance.now() >= deadline) {
      partial = true;
      record("skipped", "Runtime budget exhausted");
      return undefined;
    }

    const decision = reserveToolCall(tool, state, budget);

    if (!decision.allowed) {
      partial = true;
      record("skipped", decision.reason);
      return undefined;
    }

    const remaining = deadline - performance.now();

    if (remaining <= 0) {
      partial = true;
      record("skipped", "Runtime budget exhausted");
      return undefined;
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        deadlineExceeded = true;
        controller.abort();
        reject(new Error("Execution deadline exceeded"));
      }, remaining);
    });

    try {
      const result = await Promise.race([
        action(controller.signal),
        timeout,
      ]);

      if (deadlineExceeded || controller.signal.aborted || performance.now() >= deadline) {
        throw new Error("Execution deadline exceeded");
      }

      record("completed", "Tool completed successfully");
      return result;
    } catch {
      const expired = deadlineExceeded || performance.now() >= deadline;
      if (expired && !controller.signal.aborted) {
        deadlineExceeded = true;
        controller.abort();
      }
      partial = true;
      record(
        "failed",
        expired || controller.signal.aborted
          ? "Execution deadline exceeded"
          : "Tool execution failed",
      );
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  const search = await execute(
    "search_jobs",
    (signal) => tools.search_jobs(request, signal),
  );

  if (!search) {
    state.status = "failed";
    return { state, jobs };
  }

  if (search.partial) partial = true;

  const discovered = search.jobs.slice(0, budget.maxJobs);
  state.usage.jobs = discovered.length;
  const exactResumeTexts = new Map<string, string>();
  for (const job of discovered) {
    const versionId = job.resumeId ?? (request.resumeSelectionMode === "automatic" ? undefined : request.resumeId);
    if (!versionId) continue;
    const text = readResumeText?.(versionId);
    if (text) exactResumeTexts.set(versionId, text);
  }
  const unresolvedResumeIds = [...new Set(discovered.flatMap((job) => job.resumeId && !exactResumeTexts.has(job.resumeId) ? [job.resumeId] : []))];
  if (unresolvedResumeIds.length) {
    if (unresolvedResumeIds.length > budget.maxJobs || !loadResumeTexts) {
      throw new Error("The résumé selected for one or more jobs is unavailable. Restart the agent run before preparing applications.");
    }
    for (const item of await loadResumeTexts(unresolvedResumeIds)) exactResumeTexts.set(item.id, item.resumeText);
  }
  if (request.resumeSelectionMode === "automatic" && discovered.some((job) => !job.resumeId || !exactResumeTexts.has(job.resumeId))) {
    throw new Error("The exact recommended or selected résumé version is no longer active. Restart the agent run before preparing applications.");
  }
  const resumeFor = (job: AgentJob) => job.resumeId ? exactResumeTexts.get(job.resumeId) ?? resume : resume;
  const screened = discovered.map((job) => ({ job, eligibility: evaluateEligibility?.(job, resumeFor(job)) }));
  for (const item of screened.filter((candidate) => candidate.eligibility?.status === "incompatible")) {
    const conflicts = item.eligibility?.conflicts ?? [];
    const eligibilityScore = item.eligibility ? applyEligibilityAdjustedScore(item.job.originalFitScore ?? item.job.fitScore, item.eligibility) : {};
    jobs.push({
      job: {
        ...item.job,
        ...eligibilityScore,
        ...(item.eligibility ? { eligibilityAssessment: item.eligibility } : {}),
        recommendation: "skip",
        gaps: [...new Set([...item.job.gaps, `Confirmed mandatory eligibility conflict: ${conflicts.join("; ")}`])],
      },
      assessment: { assessment: `This opportunity has a confirmed mandatory eligibility conflict: ${conflicts.join("; ")}`, verdict: "reject" },
      eligibilityAssessment: item.eligibility,
    });
  }

  const candidates = selectCandidates(
    screened.filter((item) => item.eligibility?.status !== "incompatible").map(({ job, eligibility }) => {
      if (!eligibility) return job;
      const eligibilityScore = applyEligibilityAdjustedScore(job.originalFitScore ?? job.fitScore, eligibility);
      return {
        ...job,
        ...eligibilityScore,
        eligibilityAssessment: eligibility,
        ...(eligibility.status === "unknown" ? {
          recommendation: job.recommendation === "skip" ? "skip" as const : "maybe" as const,
          uncertainties: [...new Set([...job.uncertainties, "Mandatory eligibility needs review before this opportunity can be prepared."])],
        } : {}),
      };
    }),
    budget.maxJobs,
  );
  for (const job of candidates) {
    const eligibility = screened.find((item) => item.job.externalId === job.externalId)?.eligibility;
    jobs.push({ job, ...(eligibility ? { eligibilityAssessment: eligibility } : {}) });
  }

  for (const candidate of jobs.filter((item) => item.job.recommendation !== "skip").slice(0, budget.maxAssessments)) {
    const assessment = await execute(
      "assess_fit",
      (signal) => tools.assess_fit(
        candidate.job,
        resumeFor(candidate.job),
        signal,
      ),
    );

    if (assessment) {
      candidate.assessment = candidate.eligibilityAssessment?.status === "unknown" && assessment.verdict === "proceed"
        ? { ...assessment, assessment: `${assessment.assessment}\n\nMandatory eligibility remains unresolved and requires user review.`, verdict: "review" }
        : assessment;
    }
  }

  const draftCandidates = jobs.filter(
    (candidate) =>
      candidate.job.recommendation === "apply" &&
      candidate.assessment?.verdict === "proceed",
  );

  for (const candidate of draftCandidates.slice(0, budget.maxDrafts)) {
    const draft = await execute(
      "tailor_application",
      (signal) => tools.tailor_application(
        candidate.job,
        candidate.job.resumeId ?? request.resumeId,
        signal,
      ),
    );

    if (draft) {
      candidate.draft = draft;
    }
  }

  state.status = partial
    ? "partial"
    : jobs.some((candidate) => candidate.draft)
      ? "awaiting_approval"
      : "completed";

  return { state, jobs };
}
