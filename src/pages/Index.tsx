import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import ResumeInput, { type SearchOptions } from "@/components/ResumeInput";
import JobResultsList from "@/components/JobResultsList";
import ManualJobAssessment, { type ManualAssessmentInput } from "@/components/ManualJobAssessment";
import type { Job } from "@/components/JobCard";
import { useToast } from "@/hooks/use-toast";
import { isJobSearchResponse, isRecord } from "@/lib/function-responses";
import { invokeMessage, useProfile, useRefreshWorkspace, useResumes } from "@/features/agent/data";
import { EmptyState, LoadState, PageHeading } from "@/features/agent/presentation";
import { JobActions } from "@/features/agent/job-actions";

export default function FindJobs() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [query, setQuery] = useState<Pick<SearchOptions, "resumeText" | "resumeId"> | null>(null);
  const [partialMessage, setPartialMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();
  const profile = useProfile();
  const resumes = useResumes();
  const refresh = useRefreshWorkspace();

  async function search(options: SearchOptions) {
    const { resumeText, resumeId, ...preferences } = options;
    await submitAssessment({ ...preferences, ...(resumeId ? { resumeId } : { resumeText }) }, options.resumeText, options.resumeId);
  }

  async function assessManual(input: ManualAssessmentInput) {
    const { resumeText, resumeId, ...body } = input;
    await submitAssessment({ ...body, ...(resumeId ? {} : { resumeText }) }, resumeText, resumeId);
  }

  async function submitAssessment(body: Record<string, unknown>, selectedResumeText: string, selectedResumeId?: string) {
    setLoading(true);
    setJobs(null);
    setPartialMessage("");

    try {
      const { data, error } = await supabase.functions.invoke<unknown>("search-jobs", { body });
      if (error) throw error;
      if (!isJobSearchResponse(data)) throw new Error("Invalid search response");
      const meta: unknown = "meta" in data ? data.meta : null;
      if (isRecord(meta) && typeof meta.failedQueries === "number" && meta.failedQueries > 0) {
        const failed = meta.failedQueries;
        const total = typeof meta.totalQueries === "number" ? meta.totalQueries : null;
        const limited = typeof meta.rateLimitedQueries === "number" && meta.rateLimitedQueries > 0;
        setPartialMessage(limited
          ? `Partial results: ${failed} of ${total ?? "some"} Adzuna searches were rate-limited or reached the shared request budget. Wait before searching again.`
          : `Partial results: ${failed} of ${total ?? "some"} Adzuna searches failed. Results below may be incomplete.`);
      }
      setQuery({ resumeText: selectedResumeText, resumeId: selectedResumeId });
      setJobs(data.jobs);
      void refresh();
    } catch (error) {
      const failure = await searchFailure(error);
      toast({ variant: "destructive", title: failure.title, description: failure.message });
    } finally {
      setLoading(false);
    }
  }

  function update(id: string | undefined, status: Job["status"]) {
    setJobs((current) => current?.flatMap((listing) => listing.id !== id ? [listing]
      : status === "dismissed" ? [] : [{ ...listing, status }]) ?? null);
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeading title="Find Jobs" description="Search available listings or privately assess a job description you paste. Fit scores are estimates based on the selected résumé and available posting text." />
      <LoadState loading={profile.isPending || resumes.isPending} error={profile.error || resumes.error} />
      {!(profile.isPending || resumes.isPending) && (
        <>
        <ResumeInput profile={profile.data ?? null} resumes={resumes.data ?? []} onSubmit={search} isLoading={loading} />
        <ManualJobAssessment profile={profile.data ?? null} resumes={resumes.data ?? []} isLoading={loading} onSubmit={assessManual} />
        </>
      )}
      {partialMessage && <p role="status" className="mt-5 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{partialMessage}</p>}
      {jobs?.length ? (
        <JobResultsList jobs={jobs} resume={query?.resumeText} resumeId={query?.resumeId}
          actions={(job) => <JobActions job={job} onChange={(status) => update(job.id, status)} />} />
      ) : jobs && <div className="mt-5"><EmptyState>No matching listings were found. You can try different titles or search settings, or paste a job description for an independent assessment.</EmptyState></div>}
    </div>
  );
}

async function searchFailure(error: unknown): Promise<{ title: string; message: string }> {
  if (isRecord(error) && error.context instanceof Response) {
    const status = error.context.status;
    let payload: unknown;
    try { payload = await error.context.clone().json(); } catch { payload = null; }
    const message = isRecord(payload) && typeof payload.error === "string" ? payload.error : "Please try again later.";
    if (status === 429) return { title: "Job provider rate-limited", message };
    if (status >= 500) return { title: "Job provider unavailable", message };
    return { title: "Search could not be completed", message };
  }
  return { title: "Search could not be completed", message: await invokeMessage(error, "Please check your connection and try again.") };
}
