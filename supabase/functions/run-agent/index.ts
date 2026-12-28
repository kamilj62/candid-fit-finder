import { protectedEndpoint } from "../_shared/protected-endpoint.ts";
import {
  isRecord,
  isUuid,
  jsonResponse,
} from "../_shared/http.ts";

import { createAgentTools } from "./adapters.ts";
import { runAgent } from "./orchestrator.ts";
import { PRODUCTION_AGENT_BUDGET } from "./budget.ts";
import type { AgentRequest } from "./types.ts";
import { assessMandatoryEligibility } from "../search-jobs/eligibility.ts";
import { normalizeCandidateProfile } from "../search-jobs/profile-evidence.ts";

function parseRequest(body: unknown): AgentRequest | null {
  if (!isRecord(body)) return null;

  const {
    resumeId,
    targetTitles,
    location,
    radiusMiles,
    searchMode,
    seniority,
  } = body;

  if (
    !isUuid(resumeId) ||
    !Array.isArray(targetTitles) ||
    targetTitles.length < 1 ||
    targetTitles.length > 3 ||
    !targetTitles.every(
      (title) =>
        typeof title === "string" &&
        title.trim().length > 0 &&
        title.length <= 100,
    ) ||
    typeof location !== "string" ||
    location.length > 200 ||
    (radiusMiles !== undefined && radiusMiles !== 10 && radiusMiles !== 25 && radiusMiles !== 50) ||
    (
      searchMode !== "remote" &&
      searchMode !== "nearby" &&
      searchMode !== "both"
    ) ||
    (
      searchMode !== "remote" &&
      !location.trim()
    ) ||
    (
      seniority !== undefined &&
      seniority !== "entry" &&
      seniority !== "mid" &&
      seniority !== "senior"
    )
  ) {
    return null;
  }

  return {
    resumeId,
    targetTitles: [
      ...new Set(
        targetTitles.map((title: string) => title.trim()),
      ),
    ],
    location: location.trim(),
    radiusMiles: radiusMiles === undefined ? 25 : radiusMiles,
    searchMode,
    seniority,
  };
}

Deno.serve(
  protectedEndpoint("run-agent", async (body, context) => {
    const request = parseRequest(body);

    if (!request) {
      return jsonResponse({
        error: "Invalid agent request",
      }, 400);
    }

    const resume = await context.readResume(request.resumeId);

    if (resume === null) {
      return jsonResponse({
        error: "Résumé version is unavailable",
      }, 404);
    }

    if (!resume.trim() || resume.length > 20000) {
      return jsonResponse({
        error: "Résumé text is empty or exceeds the supported limit",
      }, 400);
    }

    const candidateProfile = normalizeCandidateProfile(await context.readCandidateProfile());

    const tools = createAgentTools(
      context.createToolSession(),
    );

    const result = await runAgent(
      context.runId,
      request,
      resume,
      tools,
      PRODUCTION_AGENT_BUDGET,
      (job) => assessMandatoryEligibility(job.description, resume, candidateProfile, new Date(), job.providerMetadata),
    );

    const saved = await context.rpc(
      "persist_agent_result",
      {
        p_run_id: context.runId,
        p_resume_id: request.resumeId,
        p_status: result.state.status,
        p_request: request,
        p_usage: result.state.usage,
        p_events: result.state.events,
        p_jobs: result.jobs,
      },
    );

    if (
      !isRecord(saved) ||
      saved.saved !== true ||
      saved.run_id !== context.runId ||
      saved.job_count !== result.jobs.length
    ) {
      throw new Error("Agent result persistence failed");
    }

    if (result.state.status === "partial") {
      context.markPartial();
    }

    if (result.state.status === "failed") {
      return jsonResponse({ ...result, quota: context.quota }, 502);
    }

    return jsonResponse({ ...result, quota: context.quota });
  }),
);
