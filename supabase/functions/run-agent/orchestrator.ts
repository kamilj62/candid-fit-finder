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

export interface EvaluatedJob {
  job: AgentJob;
  assessment?: AssessmentResult;
  draft?: DraftResult;
}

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
): Promise<AgentResult> {
  const state = createAgentState(runId);
  const jobs: EvaluatedJob[] = [];
  const deadline = Date.now() + budget.maxRuntimeMs;

  let partial = false;

  async function execute<T>(
    tool: AgentTool,
    action: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | undefined> {
    const decision = reserveToolCall(tool, state, budget);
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

    if (!decision.allowed) {
      partial = true;
      record("skipped", decision.reason);
      return undefined;
    }

    const remaining = deadline - Date.now();

    if (remaining <= 0) {
      partial = true;
      record("skipped", "Runtime budget exhausted");
      return undefined;
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Execution deadline exceeded"));
      }, remaining);
    });

    try {
      const result = await Promise.race([
        action(controller.signal),
        timeout,
      ]);

      if (controller.signal.aborted || Date.now() >= deadline) {
        throw new Error("Execution deadline exceeded");
      }

      record("completed", "Tool completed successfully");
      return result;
    } catch {
      partial = true;
      record(
        "failed",
        controller.signal.aborted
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

  const candidates = selectCandidates(
    discovered,
    budget.maxJobs,
  );

  for (const job of candidates) {
    jobs.push({ job });
  }

  for (const candidate of jobs.slice(0, budget.maxAssessments)) {
    const assessment = await execute(
      "assess_fit",
      (signal) => tools.assess_fit(
        candidate.job,
        resume,
        signal,
      ),
    );

    if (assessment) {
      candidate.assessment = assessment;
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
        request.resumeId,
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
