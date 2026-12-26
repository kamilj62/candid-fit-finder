import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import ResumeInput, { type SearchOptions } from "@/components/ResumeInput";
import JobResultsList from "@/components/JobResultsList";
import type { Job } from "@/components/JobCard";
import { useToast } from "@/hooks/use-toast";
import { isJobSearchResponse, isRecord } from "@/lib/function-responses";
import { invokeMessage, useProfile, useRefreshWorkspace, useResumes } from "@/features/agent/data";
import { EmptyState, LoadState, PageHeading } from "@/features/agent/presentation";
import { JobActions } from "@/features/agent/job-actions";

export default function FindJobs() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [query, setQuery] = useState<SearchOptions | null>(null);
  const [partial, setPartial] = useState(false);
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();
  const profile = useProfile();
  const resumes = useResumes();
  const refresh = useRefreshWorkspace();

  async function search(options: SearchOptions) {
    setLoading(true);
    setJobs(null);
    setPartial(false);

    try {
      const { resumeText, resumeId, ...preferences } = options;
      const body = { ...preferences, ...(resumeId ? { resumeId } : { resumeText }) };
      const { data, error } = await supabase.functions.invoke<unknown>("search-jobs", { body });
      if (error) throw error;
      if (!isJobSearchResponse(data)) throw new Error("Invalid search response");
      const meta: unknown = "meta" in data ? data.meta : null;
      setPartial(isRecord(meta) && typeof meta.failedQueries === "number" && meta.failedQueries > 0);
      setQuery(options);
      setJobs(data.jobs);
      void refresh();
    } catch (error) {
      toast({ variant: "destructive", title: "Search failed", description: await invokeMessage(error, "Please try again.") });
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
      <PageHeading title="Find Jobs" description="Search real Adzuna listings and see how the role aligns with the résumé you choose." />
      <LoadState loading={profile.isPending || resumes.isPending} error={profile.error || resumes.error} />
      {!(profile.isPending || resumes.isPending) && (
        <ResumeInput profile={profile.data ?? null} resumes={resumes.data ?? []} onSubmit={search} isLoading={loading} />
      )}
      {partial && <p role="status" className="mt-5 rounded-md border p-3 text-sm">Some Adzuna queries failed. The results below may be incomplete.</p>}
      {jobs?.length ? (
        <JobResultsList jobs={jobs} resume={query?.resumeText} resumeId={query?.resumeId}
          actions={(job) => <JobActions job={job} onChange={(status) => update(job.id, status)} />} />
      ) : jobs && <div className="mt-5"><EmptyState>No matching listings. Try another title or search area.</EmptyState></div>}
    </div>
  );
}
