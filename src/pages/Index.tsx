import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import ResumeInput, { type SearchOptions } from "@/components/ResumeInput";
import JobResultsList from "@/components/JobResultsList";
import JobCard, { type Job } from "@/components/JobCard";
import ManualJobAssessment, { type ManualAssessmentInput } from "@/components/ManualJobAssessment";
import { useToast } from "@/hooks/use-toast";
import { isJobSearchResponse, isRecord } from "@/lib/function-responses";
import { invokeMessage, useAccount, useProfile, useRefreshWorkspace, useResumes } from "@/features/agent/data";
import { EmptyState, LoadState, PageHeading } from "@/features/agent/presentation";
import { JobActions } from "@/features/agent/job-actions";

export default function FindJobs() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [notRecommendedJobs, setNotRecommendedJobs] = useState<Job[]>([]);
  const [excludedJobs, setExcludedJobs] = useState<Job[]>([]);
  const [emptyMessage, setEmptyMessage] = useState("No matching listings were found. Try different titles or search settings, or paste a job description for an independent assessment.");
  const [query, setQuery] = useState<Pick<SearchOptions, "resumeText" | "resumeId" | "resumeSelectionMode"> | null>(null);
  const [partialMessage, setPartialMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();
  const user = useAccount();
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
    setNotRecommendedJobs([]);
    setExcludedJobs([]);
    setPartialMessage("");

    try {
      const { data, error } = await supabase.functions.invoke<unknown>("search-jobs", { body });
      if (error) throw error;
      if (!isJobSearchResponse(data)) throw new Error("Invalid search response");
      const meta: unknown = "meta" in data ? data.meta : null;
      const titleMessage = titleSearchMessage(meta);
      if (titleMessage) {
        setPartialMessage(titleMessage);
      } else if (isRecord(meta) && typeof meta.failedQueries === "number" && meta.failedQueries > 0) {
        const failed = meta.failedQueries;
        const total = typeof meta.totalQueries === "number" ? meta.totalQueries : null;
        const limited = typeof meta.rateLimitedQueries === "number" && meta.rateLimitedQueries > 0;
        setPartialMessage(limited
          ? `Partial results: ${failed} of ${total ?? "some"} Adzuna searches were rate-limited or reached the shared minute, daily, or monthly request budget. Wait before searching again.`
          : `Partial results: ${failed} of ${total ?? "some"} Adzuna searches failed. Results below may be incomplete.`);
      } else if (isRecord(meta) && isRecord(meta.location) && typeof meta.location.unknownDistanceResults === "number" && meta.location.unknownDistanceResults > 0) {
        setPartialMessage(`${meta.location.unknownDistanceResults} nearby result(s) have no precise coordinates. Their distance is marked unknown; check each listing location before relying on your selected radius. Straight-line distance is not a driving or transit estimate.`);
      }
      setQuery({ resumeText: selectedResumeText, resumeId: selectedResumeId, resumeSelectionMode: body.resumeSelectionMode === "automatic" ? "automatic" : "manual" });
      setJobs(data.jobs);
      setNotRecommendedJobs(data.notRecommendedJobs ?? []);
      setExcludedJobs(data.excludedJobs ?? []);
      if (!data.jobs.length) {
        const totalFetched = isRecord(meta) && typeof meta.totalFetched === "number" ? meta.totalFetched : 0;
        setEmptyMessage(isRecord(meta) && meta.noNearbyProviderEnabled === true && typeof meta.message === "string"
          ? meta.message
          : totalFetched === 0
          ? "Adzuna returned no listings for these titles and search settings."
          : "No suitable matches were found in the primary recommendations. Review-required and not-recommended listings remain available below when the posting evidence is incomplete or incompatible.");
      }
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

  async function selectResume(job: Job, resumeId: string | null) {
    if (!job.id) return;
    const { error } = await supabase.rpc("set_job_match_resume_selection", { p_job_id: job.id, p_resume_id: resumeId });
    if (error) throw error;
    setJobs((current) => current?.map((item) => item.id !== job.id ? item : {
      ...item, resumeId: resumeId ?? item.recommendedResumeId, resumeOverrideId: resumeId ?? undefined,
    }) ?? null);
    void refresh();
    toast({ title: resumeId ? "Résumé selected for preparation" : "Recommended résumé restored", description: "Existing application materials and approvals were not changed." });
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeading title="Find Jobs" description="Search available listings or privately assess a job description you paste. Fit scores are estimates based on the selected résumé and available posting text." />
      <LoadState loading={profile.isPending || resumes.isPending} error={profile.error || resumes.error} />
      {!(profile.isPending || resumes.isPending) && (
        <>
        <ResumeInput key={user.id} userId={user.id} profile={profile.data ?? null} resumes={resumes.data ?? []} onSubmit={search} isLoading={loading} />
        <ManualJobAssessment profile={profile.data ?? null} resumes={resumes.data ?? []} isLoading={loading} onSubmit={assessManual} />
        </>
      )}
      {partialMessage && <p role="status" className="mt-5 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{partialMessage}</p>}
      {jobs?.length ? (
        <JobResultsList jobs={jobs} notRecommendedJobs={notRecommendedJobs} resume={query?.resumeText} resumeId={query?.resumeId} resumeOptions={resumes.data ?? []} onResumeSelection={selectResume}
          compensationPreference={{ minimum: profile.data?.minimum_salary ?? null, maximum: profile.data?.maximum_salary ?? null, currency: profile.data?.salary_currency ?? null }}
          actions={(job) => <JobActions job={job} onChange={(status) => update(job.id, status)} />} />
      ) : jobs && notRecommendedJobs.length > 0 ? <JobResultsList jobs={[]} notRecommendedJobs={notRecommendedJobs} resume={query?.resumeText} resumeId={query?.resumeId} resumeOptions={resumes.data ?? []} onResumeSelection={selectResume}
        compensationPreference={{ minimum: profile.data?.minimum_salary ?? null, maximum: profile.data?.maximum_salary ?? null, currency: profile.data?.salary_currency ?? null }} />
        : jobs && <div className="mt-5"><EmptyState>{emptyMessage}</EmptyState></div>}
      {excludedJobs.length > 0 && <details className="mt-6 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold text-slate-800">
          View {excludedJobs.length} excluded senior-level {excludedJobs.length === 1 ? "opportunity" : "opportunities"}
        </summary>
        <p className="pb-3 text-sm text-muted-foreground">These listings had an explicit seniority marker in the title and are not included in your primary recommendations. Review the employer listing to confirm the level.</p>
        <div className="space-y-3">
          {excludedJobs.map((job, index) => <JobCard key={job.externalId ?? `${job.title}-${job.company}-${index}`} job={job} rank={index + 1} resume={query?.resumeText} resumeId={query?.resumeId} resumeOptions={resumes.data ?? []} />)}
        </div>
      </details>}
    </div>
  );
}

function titleSearchMessage(meta: unknown): string {
  if (!isRecord(meta) || !Array.isArray(meta.titleSearches)) return "";
  const titles = meta.titleSearches.filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.title === "string");
  const hasIncompleteTitle = titles.some((item) => item.status !== "succeeded" ||
    (typeof item.failedQueries === "number" && item.failedQueries > 0) ||
    (typeof item.notSearchedQueries === "number" && item.notSearchedQueries > 0));
  if (!hasIncompleteTitle) return "";
  const statuses = titles.map((item) => {
    const status = item.status === "succeeded" ? `results found${typeof item.eligibleResults === "number" ? ` (${item.eligibleResults})` : ""}`
      : item.status === "no_results" ? "no matching listings"
      : item.status === "not_searched" ? item.notSearchedReason === "shared_budget" ? "not searched because a shared request budget was exhausted" : "not searched because provider access was unavailable"
      : "search failed";
    const skipped = typeof item.notSearchedQueries === "number" && item.notSearchedQueries > 0 && item.status !== "not_searched"
      ? `; ${item.notSearchedQueries} ${item.notSearchedQueries === 1 ? "query" : "queries"} not searched${item.notSearchedReason === "shared_budget" ? " because a shared request budget was exhausted" : " because provider access was unavailable"}` : "";
    const failed = typeof item.failedQueries === "number" && item.failedQueries > 0 && item.status === "succeeded"
      ? `; ${item.failedQueries} ${item.failedQueries === 1 ? "query" : "queries"} failed` : "";
    return `${String(item.title)}: ${status}${skipped}${failed}`;
  });
  return `Title search results — ${statuses.join("; ")}.`;
}

async function searchFailure(error: unknown): Promise<{ title: string; message: string }> {
  if (isRecord(error) && error.context instanceof Response) {
    const status = error.context.status;
    let payload: unknown;
    try { payload = await error.context.clone().json(); } catch { payload = null; }
    const message = isRecord(payload) && typeof payload.error === "string" ? payload.error : "Please try again later.";
    const titleSummary = isRecord(payload) ? titleSearchMessage(payload.meta) : "";
    const completeMessage = titleSummary ? `${message} ${titleSummary}` : message;
    if (status === 429) return { title: "Job provider rate-limited", message: completeMessage };
    if (status >= 500) return { title: "Job provider unavailable", message: completeMessage };
    return { title: "Search could not be completed", message: completeMessage };
  }
  return { title: "Search could not be completed", message: await invokeMessage(error, "Please check your connection and try again.") };
}
