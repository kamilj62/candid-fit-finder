import type { Job } from "@/components/JobCard";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isJob(value: unknown): value is Job {
  if (!isRecord(value)) return false;

  const { title, company, location, description, url, source, postedDate, category,
    salaryMin, salaryMax, score, fitScore, reasons, gaps, recommendation,
    id, externalId, status, workplace, requiredSkills, preferredSkills, uncertainties,
    descriptionIncomplete, descriptionTruncated, descriptionCompleteness, sourceAttribution } = value;
  return (
    (id === undefined || typeof id === "string") &&
    (externalId === undefined || typeof externalId === "string") &&
    (status === undefined || status === "discovered" || status === "saved" || status === "dismissed") &&
    (workplace === undefined || workplace === "remote" || workplace === "hybrid" || workplace === "onsite" || workplace === "unknown") &&
    [descriptionIncomplete, descriptionTruncated].every((flag) => flag === undefined || typeof flag === "boolean") &&
    (descriptionCompleteness === undefined || descriptionCompleteness === "full" || descriptionCompleteness === "excerpt" || descriptionCompleteness === "unknown") &&
    (sourceAttribution === undefined || typeof sourceAttribution === "string") &&
    [requiredSkills, preferredSkills, uncertainties].every((list) => list === undefined || isStringArray(list)) &&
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
