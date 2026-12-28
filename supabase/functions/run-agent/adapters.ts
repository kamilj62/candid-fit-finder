import type {
  AgentTools,
  AgentJob,
  AssessmentResult,
  DraftResult,
} from "./tools.ts";

import { isRecord } from "../_shared/http.ts";

type Endpoint =
  | "search-jobs"
  | "assess-fit"
  | "tailor-application";

interface AdapterConfig {
  supabaseUrl: string;
  anonKey: string;
  accessToken: string;
  fetcher?: typeof fetch;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) &&
    value.every((item) => typeof item === "string");
}

function isAgentJob(value: unknown): value is AgentJob {
  return isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.externalId === "string" &&
    typeof value.title === "string" &&
    typeof value.company === "string" &&
    typeof value.location === "string" &&
    typeof value.description === "string" &&
    (value.providerMetadata === undefined || isRecord(value.providerMetadata)) &&
    (value.source === undefined || typeof value.source === "string") &&
    typeof value.fitScore === "number" &&
    Number.isFinite(value.fitScore) &&
    value.fitScore >= 0 &&
    value.fitScore <= 100 &&
    (
      value.recommendation === "apply" ||
      value.recommendation === "maybe" ||
      value.recommendation === "skip"
    ) &&
    isStringArray(value.reasons) &&
    isStringArray(value.gaps) &&
    isStringArray(value.uncertainties);
}

function parseAssessment(
  value: unknown,
): AssessmentResult {
  if (
    !isRecord(value) ||
    typeof value.assessment !== "string" ||
    !value.assessment.trim()
  ) {
    throw new Error("Invalid assessment response");
  }

  const verdict =
    value.verdict === "proceed" ||
    value.verdict === "review" ||
    value.verdict === "reject"
      ? value.verdict
      : "review";

  return {
    assessment: value.assessment,
    verdict,
  };
}

function parseDraft(value: unknown): DraftResult {
  if (
    !isRecord(value) ||
    typeof value.resume !== "string" ||
    !value.resume.trim() ||
    typeof value.cover_letter !== "string" ||
    !value.cover_letter.trim()
  ) {
    throw new Error("Invalid application draft");
  }

  return {
    resume: value.resume,
    cover_letter: value.cover_letter,
  };
}

export function createAgentTools(
  config: AdapterConfig,
): AgentTools {
  const fetcher = config.fetcher ?? fetch;
  const baseUrl = config.supabaseUrl.replace(/\/+$/, "");

  async function invoke(
    endpoint: Endpoint,
    body: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    const response = await fetcher(
      `${baseUrl}/functions/v1/${endpoint}`,
      {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          "Content-Type": "application/json",
          "apikey": config.anonKey,
          "Authorization": `Bearer ${config.accessToken}`,
        },
        body: JSON.stringify(body),
      },
    );

    if (!response.ok) {
      throw new Error(
        `Agent tool ${endpoint} failed (${response.status})`,
      );
    }

    return await response.json();
  }

  return {
    async search_jobs(request, signal) {
      const result = await invoke(
        "search-jobs",
        request,
        signal,
      );

      if (
        !isRecord(result) ||
        !Array.isArray(result.jobs) ||
        !result.jobs.every(isAgentJob) ||
        result.jobs.length > 20 ||
        !isRecord(result.meta) ||
        typeof result.meta.failedQueries !== "number" ||
        !Number.isInteger(result.meta.failedQueries) ||
        result.meta.failedQueries < 0
      ) {
        throw new Error("Invalid job search response");
      }

      return {
        jobs: result.jobs,
        partial: result.meta.failedQueries > 0,
      };
    },

    async assess_fit(job, resume, signal) {
      const result = await invoke(
        "assess-fit",
        {
          jobId: job.id,
          source: job.source,
          jobDescription: job.description,
          resume,
        },
        signal,
      );

      return parseAssessment(result);
    },

    async tailor_application(job, resumeId, signal) {
      const result = await invoke(
        "tailor-application",
        {
          resumeId,
          job: {
            id: job.id,
            source: job.source,
            title: job.title,
            company: job.company,
            location: job.location,
            description: job.description,
          },
        },
        signal,
      );

      return parseDraft(result);
    },
  };
}
