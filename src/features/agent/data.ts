import type { Session } from "@supabase/supabase-js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useOutletContext } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import type { Job } from "@/components/JobCard";
import { isRecord } from "@/lib/function-responses";

export type AgentResult = Tables<"agent_run_results"> & {
  jobs: (Tables<"agent_run_jobs"> & { listing: Tables<"jobs"> | null })[];
};

export function useAccount() {
  return useOutletContext<Session>().user;
}

export function useRefreshWorkspace() {
  const { id } = useAccount();
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["workspace", id] });
}

export function useProfile() {
  const { id } = useAccount();
  return useQuery({
    queryKey: ["workspace", id, "profile"],
    queryFn: async () => {
      const { data, error } = await supabase.from("candidate_profiles").select("*").eq("user_id", id).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
}

export function useResumes() {
  const { id } = useAccount();
  return useQuery({
    queryKey: ["workspace", id, "resumes"],
    queryFn: async () => {
      const { data, error } = await supabase.from("resumes").select("*").eq("user_id", id)
        .is("archived_at", null).is("deletion_pending_at", null).order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

/** Includes archived originals for historical application/version display only. */
export function useAllResumes() {
  const { id } = useAccount();
  return useQuery({
    queryKey: ["workspace", id, "all-resumes"],
    queryFn: async () => {
      const { data, error } = await supabase.from("resumes").select("*").eq("user_id", id).order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

export function useMatches(scope: "recent" | "saved" | "dismissed" = "recent") {
  const { id } = useAccount();
  return useQuery({
    queryKey: ["workspace", id, "matches", scope],
    queryFn: async () => {
      let query = supabase.from("job_matches").select("*, jobs(*)").eq("user_id", id)
        .order("updated_at", { ascending: false });
      if (scope === "recent") query = query.neq("status", "dismissed").limit(10);
      else query = query.eq("status", scope);
      const { data, error } = await query;
      if (error) throw error;
      const now = Date.now();
      return data.flatMap((match) => match.jobs &&
        !(match.jobs.provider_expires_at && Date.parse(match.jobs.provider_expires_at) <= now)
        && !match.jobs.provider_closed_at && !match.jobs.provider_redacted_at
        ? [toJob(match.jobs, match)] : []);
    },
  });
}

function toJob(job: Tables<"jobs">, match: Tables<"job_matches">): Job {
  const providerMetadata = isRecord(job.provider_metadata) ? job.provider_metadata : undefined;
  const dutyStations = Array.isArray(providerMetadata?.dutyStations) ? providerMetadata.dutyStations.flatMap((item) => {
    if (!isRecord(item) || typeof item.name !== "string") return [];
    const coordinates = isRecord(item.coordinates) && typeof item.coordinates.latitude === "number" && typeof item.coordinates.longitude === "number"
      ? { latitude: item.coordinates.latitude, longitude: item.coordinates.longitude } : undefined;
    return [{ name: item.name, ...(coordinates ? { coordinates } : {}) }];
  }) : undefined;
  const salaryRanges = Array.isArray(providerMetadata?.salaryRanges) ? providerMetadata.salaryRanges.flatMap((item) => {
    if (!isRecord(item) || typeof item.currency !== "string") return [];
    const numeric = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
    return [{ minimum: numeric(item.minimum), maximum: numeric(item.maximum), currency: item.currency,
      period: typeof item.period === "string" ? item.period : null }];
  }) : undefined;
  const recommendation = match.recommendation === "apply" || match.recommendation === "skip"
    ? match.recommendation : "maybe";
  const eligibilityAssessment = isRecord(match.eligibility_assessment) &&
    (match.eligibility_assessment.status === "eligible" || match.eligibility_assessment.status === "incompatible" || match.eligibility_assessment.status === "unknown" || match.eligibility_assessment.status === "not_required")
    ? match.eligibility_assessment as Job["eligibilityAssessment"] : undefined;
  return {
    id: job.id, externalId: job.external_id, title: job.title, company: job.company, location: job.location,
    description: job.description, source: job.source, sourceAttribution: job.source_attribution,
    sourceUrl: job.source_url, applicationUrl: job.application_url ?? job.url,
    salaryCurrency: job.salary_currency, salaryPeriod: job.salary_period, expiresAt: job.provider_expires_at,
    descriptionCompleteness: job.description_completeness as Job["descriptionCompleteness"],
    descriptionIncomplete: job.description_completeness !== "full",
    url: job.url, workplace: job.workplace,
    seniority: job.seniority,
    employmentType: job.employment_type,
    geographicEligibility: job.geographic_eligibility,
    ...(providerMetadata ? { providerMetadata } : {}),
    ...(dutyStations ? { dutyStations } : {}),
    ...(salaryRanges ? { salaryRanges } : {}),
    postedDate: job.posted_at, salaryMin: job.salary_min, salaryMax: job.salary_max, category: job.category,
    fitScore: match.fit_score, originalFitScore: match.original_fit_score,
    eligibilityPenalty: match.eligibility_penalty,
    eligibilityPenalties: Array.isArray(match.eligibility_penalties)
      ? match.eligibility_penalties.filter((item): item is { requirement: string; points: number } => isRecord(item) && typeof item.requirement === "string" && typeof item.points === "number")
      : [],
    ...(eligibilityAssessment ? { eligibilityAssessment } : {}),
    reasons: match.reasons, gaps: match.gaps, status: match.status,
    uncertainties: match.uncertainties, requiredSkills: match.required_skills, preferredSkills: match.preferred_skills,
    recommendation,
  };
}

export function useApplications() {
  const { id } = useAccount();
  return useQuery({
    queryKey: ["workspace", id, "applications"],
    queryFn: async () => {
      const { data, error } = await supabase.from("applications").select("*, job_matches(jobs(*))")
        .eq("user_id", id).order("updated_at", { ascending: false });
      if (error) throw error;
      return data.map(({ job_matches, ...application }) => ({ ...application, jobs: job_matches?.jobs ?? null }));
    },
  });
}

export function useAgentResults() {
  const { id } = useAccount();
  return useQuery({
    queryKey: ["workspace", id, "agent-results"],
    queryFn: async () => {
      const { data: results, error } = await supabase.from("agent_run_results")
        .select("*").eq("user_id", id).order("created_at", { ascending: false }).limit(20);
      if (error) throw error;
      if (!results.length) return [];

      const runIds = results.map((result) => result.run_id);
      const { data: runJobs, error: jobsError } = await supabase.from("agent_run_jobs")
        .select("*").eq("user_id", id).in("run_id", runIds).order("rank");
      if (jobsError) throw jobsError;

      const jobIds = [...new Set(runJobs.map((job) => job.job_id))];
      let jobs: Tables<"jobs">[] = [];
      if (jobIds.length) {
        const { data, error: listingsError } = await supabase.from("jobs").select("*").in("id", jobIds);
        if (listingsError) throw listingsError;
        jobs = data;
      }
      const byId = new Map(jobs.map((job) => [job.id, job]));
      return results.map((result) => ({
        ...result,
        jobs: runJobs.filter((job) => job.run_id === result.run_id).map((job) => ({
          ...job,
          listing: byId.get(job.job_id) ?? null,
        })),
      }));
    },
  });
}

export function messageFor(error: unknown, fallback: string) {
  return isRecord(error) && typeof error.message === "string" && error.message ? error.message : fallback;
}

export async function invokeMessage(error: unknown, fallback: string) {
  if (isRecord(error) && error.context instanceof Response) {
    try {
      const payload: unknown = await error.context.json();
      if (isRecord(payload) && typeof payload.error === "string") return payload.error;
    } catch {
      // Use the SDK error when no JSON response is available.
    }
  }
  return messageFor(error, fallback);
}

export function resumeLabel(resume: Tables<"resumes">) {
  return `${resume.label} · v${resume.version} · ${resume.category}`;
}
