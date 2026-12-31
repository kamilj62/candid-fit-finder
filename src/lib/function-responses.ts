import type { Job } from "@/components/JobCard";
import { readCompensationDetails } from "@/lib/compensation";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function functionResponseCode(error: unknown): Promise<string | undefined> {
  if (!isRecord(error) || !(error.context instanceof Response)) return;
  try {
    const payload: unknown = await error.context.clone().json();
    if (isRecord(payload) && typeof payload.code === "string") return payload.code;
  } catch {
    // Some function errors have no JSON response body.
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isCandidateSkillEvidence(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => isRecord(item) && typeof item.skill === "string" &&
    typeof item.evidence === "string" && (item.status === "supported" || item.status === "explicitly_absent") &&
    (item.source === undefined || item.source === "resume" || item.source === "profile"));
}

function isCandidateCapabilityEvidence(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => isRecord(item) && typeof item.id === "string" &&
    typeof item.label === "string" && typeof item.evidence === "string" &&
    (item.source === undefined || item.source === "resume" || item.source === "profile"));
}

function isQualificationEvidenceAssessment(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => isRecord(item) &&
    ["required", "preferred", "ambiguous", "bonus"].includes(String(item.section)) &&
    typeof item.qualification === "string" &&
    ["matched", "missing_evidence", "confirmed_gap", "unresolved"].includes(String(item.status)) &&
    Array.isArray(item.candidateEvidence) && item.candidateEvidence.every((evidence: unknown) => typeof evidence === "string" ||
      isRecord(evidence) && (evidence.source === "resume" || evidence.source === "profile") && typeof evidence.evidence === "string"));
}

function isEligibilityAssessment(value: unknown): boolean {
  return isRecord(value) && ["eligible", "incompatible", "unknown", "not_required"].includes(String(value.status)) &&
    isStringArray(value.conflicts) && isStringArray(value.unresolved) && Array.isArray(value.checks) && value.checks.every((check: unknown) =>
      isRecord(check) && typeof check.kind === "string" && ["eligible", "incompatible", "unknown", "not_required"].includes(String(check.status)) &&
      typeof check.requirement === "string" && isStringArray(check.evidence) &&
      (check.alternatives === undefined || isStringArray(check.alternatives)) &&
      (check.reasonCode === undefined || typeof check.reasonCode === "string") &&
      (check.explanation === undefined || typeof check.explanation === "string"));
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isCandidateEvidenceCompleteness(value: unknown): boolean {
  return isRecord(value) && value.status === "assessed" &&
    nonnegativeInteger(value.sourceCharacters) &&
    nonnegativeInteger(value.recognizedSkillCount) &&
    nonnegativeInteger(value.recognizedCapabilityCount) &&
    nonnegativeInteger(value.requiredWithoutEvidenceCount) &&
    nonnegativeInteger(value.confirmedSkillGapCount);
}

function isRequirementExtractionCompleteness(value: unknown): boolean {
  return isRecord(value) &&
    ["complete", "partial", "limited"].includes(String(value.status)) &&
    nonnegativeInteger(value.mandatorySignals) &&
    nonnegativeInteger(value.unresolvedSignals) &&
    typeof value.descriptionComplete === "boolean" &&
    nonnegativeInteger(value.unresolvedMandatoryStatements);
}

function isWorkplaceAssessment(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.conflict === "boolean" &&
    typeof value.descriptionWorkplace === "string" &&
    (value.remoteEligibility === undefined || ["confirmed", "unverified", "not_indicated"].includes(String(value.remoteEligibility))) &&
    (value.nearbyEligibility === undefined || ["verified", "unknown", "not_requested"].includes(String(value.nearbyEligibility)));
}

function isJob(value: unknown): value is Job {
  if (!isRecord(value)) return false;

  const { title, company, location, description, url, source, postedDate, category,
    salaryMin, salaryMax, score, fitScore, reasons, gaps, recommendation,
    id, externalId, status, workplace, requiredSkills, preferredSkills, uncertainties,
    descriptionIncomplete, descriptionTruncated, descriptionCompleteness, sourceAttribution,
    candidateSkillEvidence, candidateCapabilityEvidence, qualificationEvidenceAssessments,
    requirementExtractionCompleteness, candidateEvidenceCompleteness, workplaceAssessment, eligibilityAssessment } = value;
  return (
    (id === undefined || typeof id === "string") &&
    (externalId === undefined || typeof externalId === "string") &&
    (status === undefined || status === "discovered" || status === "saved" || status === "dismissed") &&
    (workplace === undefined || workplace === "remote" || workplace === "hybrid" || workplace === "onsite" || workplace === "unknown") &&
    [descriptionIncomplete, descriptionTruncated].every((flag) => flag === undefined || typeof flag === "boolean") &&
    (descriptionCompleteness === undefined || descriptionCompleteness === "full" || descriptionCompleteness === "excerpt" || descriptionCompleteness === "unknown") &&
    (sourceAttribution === undefined || typeof sourceAttribution === "string") &&
    [requiredSkills, preferredSkills, uncertainties].every((list) => list === undefined || isStringArray(list)) &&
    (candidateSkillEvidence === undefined || isCandidateSkillEvidence(candidateSkillEvidence)) &&
    (candidateCapabilityEvidence === undefined || isCandidateCapabilityEvidence(candidateCapabilityEvidence)) &&
    (qualificationEvidenceAssessments === undefined || isQualificationEvidenceAssessment(qualificationEvidenceAssessments)) &&
    (requirementExtractionCompleteness === undefined || isRequirementExtractionCompleteness(requirementExtractionCompleteness)) &&
    (candidateEvidenceCompleteness === undefined || isCandidateEvidenceCompleteness(candidateEvidenceCompleteness)) &&
    (workplaceAssessment === undefined || isWorkplaceAssessment(workplaceAssessment)) &&
    (eligibilityAssessment === undefined || isEligibilityAssessment(eligibilityAssessment)) &&
    (value.compensationDetails === undefined || readCompensationDetails(value.compensationDetails) !== undefined) &&
    [title, company, location].every((field) => typeof field === "string") &&
    [description, source].every((field) => field === undefined || typeof field === "string") &&
    (url === undefined || url === null || typeof url === "string") &&
    [postedDate, category].every((field) => field == null || typeof field === "string") &&
    [salaryMin, salaryMax].every((salary) => salary == null || typeof salary === "number") &&
    (score === undefined || typeof score === "number") &&
    typeof fitScore === "number" && Number.isFinite(fitScore) &&
    isStringArray(reasons) && isStringArray(gaps) &&
    (recommendation === "apply" || recommendation === "maybe" || recommendation === "skip")
  );
}

export function isJobSearchResponse(value: unknown): value is {
  jobs: Job[];
  recommendedJobs?: Job[];
  reviewRequiredJobs?: Job[];
  notRecommendedJobs?: Job[];
  excludedJobs?: Job[];
} {
  return isRecord(value) && Array.isArray(value.jobs) && value.jobs.every(isJob) &&
    (["recommendedJobs", "reviewRequiredJobs", "notRecommendedJobs"].every((key) =>
      value[key] === undefined || (Array.isArray(value[key]) && value[key].every(isJob)))) &&
    (value.excludedJobs === undefined || (Array.isArray(value.excludedJobs) && value.excludedJobs.every(isJob)));
}
