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
    resumeSelectionMode = "manual",
  } = body;

  if (
    !isUuid(resumeId) ||
    (resumeSelectionMode !== "manual" && resumeSelectionMode !== "automatic") ||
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
    ...(body.resumeSelectionMode === undefined ? {} : { resumeSelectionMode }),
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

    const activeResumes = request.resumeSelectionMode === "automatic" ? await context.readActiveResumes(5) : [];
    if (request.resumeSelectionMode === "automatic" && activeResumes.length === 0) {
      return jsonResponse({ error: "Add an active résumé before running automatic résumé selection." }, 400);
    }
    const selectedActive = activeResumes.find((item) => item.id === request.resumeId) ?? activeResumes[0];
    const effectiveRequest = request.resumeSelectionMode === "automatic" && selectedActive
      ? { ...request, resumeId: selectedActive.id, resumeCandidateIds: activeResumes.map((item) => item.id) }
      : request;
    const resume = request.resumeSelectionMode === "automatic"
      ? selectedActive?.resumeText ?? null
      : await context.readResume(request.resumeId);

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

    const resumeById = new Map(activeResumes.map((item) => [item.id, item.resumeText]));
    if (request.resumeSelectionMode !== "automatic") resumeById.set(request.resumeId, resume);
    const result = await runAgent(
      context.runId,
      effectiveRequest,
      resume,
      tools,
      PRODUCTION_AGENT_BUDGET,
      (job, jobResume) => assessMandatoryEligibility(job.description, jobResume, candidateProfile, new Date(), job.providerMetadata),
      (id) => resumeById.get(id),
      (ids) => context.readResumeVersions(ids),
    );

    const saved = await context.rpc(
      "persist_agent_result",
      {
        p_run_id: context.runId,
        p_resume_id: effectiveRequest.resumeId,
        p_status: result.state.status,
        p_request: effectiveRequest,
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
