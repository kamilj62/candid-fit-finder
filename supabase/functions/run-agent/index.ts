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
import { isZeroCostMode } from "../_shared/cost-mode.ts";
import { APPLICANT_NAME_MESSAGE, APPLICANT_NAME_REQUIRED, confirmedApplicantName } from "../../../shared/applicant-name.ts";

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
    // run-agent contains no model client. Its assessment and drafting tools are
    // separate protected endpoints that enforce the same server setting.
    const assistanceMode = isZeroCostMode({ CFF_ZERO_COST_MODE: Deno.env.get("CFF_ZERO_COST_MODE") })
      ? "zero_cost_assisted" as const : "external_ai_allowed" as const;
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

    const profileRecord = await context.readCandidateProfile();
    if (!confirmedApplicantName(profileRecord?.full_name)) {
      return jsonResponse({ code: APPLICANT_NAME_REQUIRED, error: APPLICANT_NAME_MESSAGE }, 409);
    }
    const candidateProfile = normalizeCandidateProfile(profileRecord);

    let applicantNameRequired = false;
    const tools = createAgentTools({
      ...context.createToolSession(),
      onApplicantNameRequired: () => { applicantNameRequired = true; },
    });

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
        // Keep evidence excerpts in the authenticated response for this run,
        // but do not copy private résumé text snippets into historical JSON.
        p_jobs: result.jobs.map((item) => ({ ...item, job: withoutPrivateScoreEvidence(item.job) })),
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
      return jsonResponse({ ...result, assistanceMode, quota: context.quota }, 502);
    }

    return jsonResponse({
      ...result,
      ...(applicantNameRequired ? { code: APPLICANT_NAME_REQUIRED } : {}),
      assistanceMode,
      quota: context.quota,
    });
  },
  async (body, context) => {
    if (!parseRequest(body)) return undefined;
    if (confirmedApplicantName((await context.readCandidateProfile())?.full_name)) return undefined;
    return jsonResponse({ code: APPLICANT_NAME_REQUIRED, error: APPLICANT_NAME_MESSAGE }, 409);
  }),
);

function withoutPrivateScoreEvidence<T extends object>(job: T): T {
  const safe = { ...job } as T & Record<string, unknown>;
  const record: Record<string, unknown> = safe;
  delete record.candidateSkillEvidence;
  delete record.candidateCapabilityEvidence;
  delete record.qualificationEvidenceAssessments;
  delete record.candidateEvidenceCompleteness;
  record.scoringBreakdown = withoutEvidenceExcerpts(record.scoringBreakdown);
  record.eligibilityAssessment = withoutEligibilityEvidence(record.eligibilityAssessment);
  if (Array.isArray(record.resumeScores)) {
    record.resumeScores = record.resumeScores.map((score) => isRecord(score)
      ? {
        ...score,
        scoringBreakdown: withoutEvidenceExcerpts(score.scoringBreakdown),
        eligibilityAssessment: withoutEligibilityEvidence(score.eligibilityAssessment),
      }
      : score);
  }
  return safe;
}

function withoutEligibilityEvidence(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.checks)) return value;
  return { ...value, checks: value.checks.map((check) => isRecord(check) ? { ...check, evidence: [] } : check) };
}

function withoutEvidenceExcerpts(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.evidence)) return value;
  return { ...value, evidence: { ...value.evidence, strongest: [] } };
}
