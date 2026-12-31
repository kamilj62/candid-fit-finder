import { anthropicModel, anthropicTextBlocks } from "../_shared/anthropic.ts";
import { candidateFactsOnly } from "../_shared/application-safety.ts";
import { isRecord, isUuid, jsonResponse } from "../_shared/http.ts";
import { protectedEndpoint } from "../_shared/protected-endpoint.ts";
import { assessMandatoryEligibility } from "../search-jobs/eligibility.ts";
import { normalizeCandidateProfile } from "../search-jobs/profile-evidence.ts";
import { isClosedUSAJobsListing, isInactiveHimalayasListing, resolveExternalAIProvenance } from "../_shared/provider-provenance.ts";
import { isZeroCostMode } from "../_shared/cost-mode.ts";
import { APPLICANT_NAME_MESSAGE, APPLICANT_NAME_REQUIRED, confirmedApplicantName } from "../../../shared/applicant-name.ts";

const tailorInstructions = `${candidateFactsOnly}
Select up to five of the numbered résumé lines that best support this role.
Choose self-contained evidence. Skip contact information, headers, and legally sensitive details.
The only allowed response is a JSON object with an "evidence_lines" array of supplied integer line numbers,
ordered by relevance. Return an empty array if the candidate supplied no relevant evidence.`;

Deno.serve(protectedEndpoint("tailor-application", async (body, context) => {
  if (!isRecord(body)) return jsonResponse({ error: "Missing resume" }, 400);
  if (body.resumeId != null && !isUuid(body.resumeId)) return jsonResponse({ error: "Invalid résumé version" }, 400);

  const resume = isUuid(body.resumeId) ? await context.readResume(body.resumeId) : body.resume;
  if (resume === null) return jsonResponse({ error: "Résumé version is unavailable" }, 404);
  if (typeof resume !== "string" || !resume.trim()) return jsonResponse({ error: "Missing resume" }, 400);
  if (resume.length > 20000) return jsonResponse({ error: "Résumé text may contain up to 20,000 characters" }, 400);

  const { job } = body;
  if (!isRecord(job) || typeof job.title !== "string" || !job.title.trim()) {
    return jsonResponse({ error: "Missing job data" }, 400);
  }

  const jobId = isUuid(job.id) ? job.id : isUuid(body.jobId) ? body.jobId : null;
  const persistedJob = jobId ? await context.readJob(jobId) : null;
  if (jobId && !persistedJob) return jsonResponse({ error: "The saved job could not be verified" }, 404);
  if (!persistedJob && resolveExternalAIProvenance({
    source: typeof job.source === "string" ? job.source : null,
    sourceUrl: typeof job.sourceUrl === "string" ? job.sourceUrl : typeof job.source_url === "string" ? job.source_url : typeof job.url === "string" ? job.url : null,
    applicationUrl: typeof job.applicationUrl === "string" ? job.applicationUrl : typeof job.application_url === "string" ? job.application_url : null,
  }).provider === "Himalayas") {
    return jsonResponse({ error: "This Himalayas listing cannot be prepared because its active status could not be verified. Save and verify an active listing first." }, 409);
  }
  if (persistedJob) {
    const persistedMatch = await context.readJobMatch(jobId!);
    // An explicit résumé override changes which version is used, never the
    // listing-level mandatory eligibility decision made across versions.
    if (persistedMatch?.recommendation === "skip") {
      return jsonResponse({ error: "This saved job is marked Skip after mandatory eligibility and fit review. Changing résumé versions cannot authorize new draft preparation." }, 409);
    }
    if (isClosedUSAJobsListing(persistedJob)) {
      return jsonResponse({ error: "This USAJOBS announcement is closed or its application deadline could not be verified. Existing application history is preserved, but new preparation is unavailable." }, 409);
    }
    if (isInactiveHimalayasListing(persistedJob)) {
      return jsonResponse({ error: "This Himalayas listing is expired, closed, redacted, or cannot be verified as active. Existing application history is preserved, but new preparation is unavailable." }, 409);
    }
  }

  const profileRecord = await context.readCandidateProfile();
  if (persistedJob) {
    const profile = normalizeCandidateProfile(profileRecord);
    const eligibility = assessMandatoryEligibility(persistedJob.description, resume, profile, new Date(), persistedJob.providerMetadata);
    if (eligibility.status === "incompatible") {
      return jsonResponse({
        error: "This listing has a confirmed mandatory eligibility conflict. Correct the listing or candidate profile before preparing a draft.",
        eligibilityAssessment: eligibility,
      }, 409);
    }
  }
  const applicantName = confirmedApplicantName(profileRecord?.full_name);
  if (!applicantName) {
    return jsonResponse({ code: APPLICANT_NAME_REQUIRED, error: APPLICANT_NAME_MESSAGE }, 409);
  }

  const title = singleLine(persistedJob?.title ?? job.title);
  const employer = singleLine(persistedJob?.company ?? job.company);
  const sourceLines = eligibleLines(resume);
  const input = JSON.stringify({
    resume_lines: [...sourceLines].map(([line, text]) => ({ line, text })),
    job: {
      title, company: employer, location: singleLine(persistedJob?.location),
      description: persistedJob?.description.slice(0, 12000) ?? "",
    },
  });

  const zeroCostMode = isZeroCostMode({ CFF_ZERO_COST_MODE: Deno.env.get("CFF_ZERO_COST_MODE") });
  const anthropicKey = zeroCostMode ? undefined : Deno.env.get("ANTHROPIC_API_KEY");
  const openAIKey = zeroCostMode ? undefined : Deno.env.get("OPENAI_API_KEY");
  let excerpts: string[] | null = null;
  // Missing/unverifiable provenance uses the local deterministic template.
  const blockedFromExternalAI = !persistedJob || resolveExternalAIProvenance(persistedJob).blocked;
  if (!zeroCostMode && !blockedFromExternalAI && anthropicKey && sourceLines.size) {
    excerpts = readSelection(await callAnthropic(anthropicKey, input), sourceLines);
  }
  if (!zeroCostMode && !blockedFromExternalAI && !excerpts && openAIKey && sourceLines.size) {
    excerpts = readSelection(await callOpenAI(openAIKey, input), sourceLines);
  }

  return jsonResponse({
    ...buildDraft(resume, title, employer, applicantName, excerpts ?? []),
    generation_mode: zeroCostMode || !excerpts?.length ? "deterministic_assisted" : "ai_assisted",
  });
}, async (body, context) => {
  if (!isRecord(body) || (body.resumeId != null && !isUuid(body.resumeId))) return undefined;
  const hasResume = isUuid(body.resumeId) || (typeof body.resume === "string" && !!body.resume.trim() && body.resume.length <= 20_000);
  if (!hasResume || !isRecord(body.job) || typeof body.job.title !== "string" || !body.job.title.trim()) return undefined;
  if (confirmedApplicantName((await context.readCandidateProfile())?.full_name)) return undefined;
  return jsonResponse({ code: APPLICANT_NAME_REQUIRED, error: APPLICANT_NAME_MESSAGE }, 409);
}));

function singleLine(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 250) : "";
}

function eligibleLines(resume: string): Map<number, string> {
  const sensitive = /@|sponsor|visa|citizen|work authori[sz]ation|work permit|security clearance|disability|disab(?:led|ilities)|ethnic|race:|gender|criminal|date of birth|marital|\bssn\b/i;
  const hasPhone = /(?:\d[\s().+-]*){9}/;
  return new Map(resume.split(/\r?\n/).flatMap((line, index) => {
    const text = line.trim();
    if (text.length < 12 || text.length > 350 || sensitive.test(text) || hasPhone.test(text)) return [];
    return [[index + 1, text] as const];
  }).slice(0, 180));
}

function readSelection(text: string, sourceLines: Map<number, string>): string[] | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed) || !Array.isArray(parsed.evidence_lines) || parsed.evidence_lines.length > 5) return null;
    const evidence = new Set<string>();
    for (const item of parsed.evidence_lines as unknown[]) {
      if (typeof item !== "number" || !Number.isInteger(item)) return null;
      const line = sourceLines.get(item);
      if (line === undefined) return null;
      evidence.add(line);
    }
    return [...evidence];
  } catch {
    return null;
  }
}

function buildDraft(resume: string, title: string, employer: string, applicantName: string, excerpts: string[]) {
  const knownEmployer = employer && employer.toLowerCase() !== "unknown company" ? employer : "";
  const greeting = knownEmployer ? `Dear ${knownEmployer} Hiring Team,` : "Dear Hiring Team,";
  const highlights = excerpts.map((line) => `> ${line}`).join("\n>\n");
  const letterEvidence = excerpts.length
    ? `\n\nRelevant details from my résumé:\n\n${excerpts.map((line) => `• ${line}`).join("\n")}`
    : "";
  return {
    resume: excerpts.length
      ? `# Tailored for ${title}\n\n## Selected details from the original résumé\n\n${highlights}\n\n## Original résumé\n\n${resume}`
      : `${resume}\n\n---\n\nTailored for ${title}\nReview your original experience for this role.\n`,
    cover_letter: `${greeting}\n\nI am applying for the ${title} role${knownEmployer ? ` at ${knownEmployer}` : ""}.${letterEvidence}\n\nThank you for considering my application. I would welcome the opportunity to discuss my experience.\n\nSincerely,\n${applicantName}`,
  };
}

async function callAnthropic(key: string, input: string): Promise<string> {
  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: anthropicModel(), system: tailorInstructions, max_tokens: 1800,
        messages: [{ role: "user", content: input }],
      }),
    });
    if (!response.ok) {
      console.error("Anthropic tailoring failed:", response.status);
      return "";
    }
    return anthropicTextBlocks(await response.json()).join("");
  } catch {
    console.error("Anthropic tailoring response could not be read");
    return "";
  }
}

async function callOpenAI(key: string, input: string): Promise<string> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: "gpt-4.1-mini", instructions: tailorInstructions, input, store: false, max_output_tokens: 1000,
      }),
    });
    if (!response.ok) {
      console.error("OpenAI tailoring failed:", response.status);
      return "";
    }
    return openAIText(await response.json());
  } catch {
    console.error("OpenAI tailoring response could not be read");
    return "";
  }
}

function openAIText(data: unknown): string {
  if (!isRecord(data)) return "";
  if (typeof data.output_text === "string" && data.output_text) return data.output_text;
  if (!Array.isArray(data.output)) return "";

  return data.output.flatMap((item: unknown) => {
    if (!isRecord(item) || item.type !== "message" || !Array.isArray(item.content)) return [];

    return item.content.flatMap((part: unknown) =>
      isRecord(part) && part.type === "output_text" && typeof part.text === "string" ? [part.text] : []
    );
  }).join("");
}
