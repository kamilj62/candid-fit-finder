import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { isRecord } from "@/lib/function-responses";
import { invokeMessage, messageFor, resumeLabel, type AgentResult, useRefreshWorkspace } from "./data";
import { EmptyState, Field, Panel, selectClass } from "./presentation";

type Profile = Tables<"candidate_profiles">;
type Resume = Tables<"resumes">;
type ResultJob = Tables<"agent_run_jobs"> & { listing: Tables<"jobs"> | null };
type QuotaSnapshot = {
  perMinute: number;
  remainingMinute: number | null;
  perDay: number;
  remainingDay: number | null;
  observedAt: string;
};

function quotaSnapshot(value: unknown): QuotaSnapshot | null {
  if (!isRecord(value)) return null;
  const { perMinute, remainingMinute, perDay, remainingDay, observedAt } = value;
  if (typeof perMinute !== "number" || !Number.isInteger(perMinute) || perMinute < 1
    || typeof perDay !== "number" || !Number.isInteger(perDay) || perDay < 1) return null;
  const validRemaining = (item: unknown, limit: number): item is number | null =>
    item === null || (typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= limit);
  if (!validRemaining(remainingMinute, perMinute) || !validRemaining(remainingDay, perDay)
    || typeof observedAt !== "string" || Number.isNaN(Date.parse(observedAt))) return null;
  return { perMinute, remainingMinute, perDay, remainingDay, observedAt };
}

async function quotaFromError(error: unknown): Promise<{ quota: QuotaSnapshot | null; retryAfter: number | null }> {
  if (!isRecord(error) || !(error.context instanceof Response)) return { quota: null, retryAfter: null };
  const parsedRetry = Number(error.context.headers.get("Retry-After"));
  let quota: QuotaSnapshot | null = null;
  try {
    const payload: unknown = await error.context.clone().json();
    if (isRecord(payload)) quota = quotaSnapshot(payload.quota);
  } catch {
    // The provider may return an empty or non-JSON error response.
  }
  return {
    quota,
    retryAfter: Number.isFinite(parsedRetry) && parsedRetry > 0 ? Math.ceil(parsedRetry) : null,
  };
}

const resultStatus: Record<string, string> = {
  completed: "Completed",
  partial: "Partial results",
  failed: "Failed",
  awaiting_approval: "Drafts ready for your review",
};

export function AgentRunForm({ profile, resumes, onComplete }: {
  profile: Profile | null | undefined;
  resumes: Resume[];
  onComplete: () => void;
}) {
  const { toast } = useToast();
  const [titles, setTitles] = useState(profile?.preferred_titles.join(", ") ?? "");
  const [location, setLocation] = useState(profile?.preferred_location ?? "");
  const [searchMode, setSearchMode] = useState<Profile["search_mode"]>(profile?.search_mode ?? "both");
  const [seniority, setSeniority] = useState(profile?.experience_level ?? "");
  const [resumeId, setResumeId] = useState(resumes[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [quota, setQuota] = useState<QuotaSnapshot | null>(null);

  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const targetTitles = [...new Set(titles.split(",").map((title) => title.trim()).filter(Boolean))];
    if (targetTitles.length < 1 || targetTitles.length > 3) {
      toast({ variant: "destructive", title: "Enter one to three target job titles" });
      return;
    }
    setBusy(true);
    setQuota(null);
    try {
      const { data, error } = await supabase.functions.invoke("run-agent", {
        body: {
          resumeId,
          targetTitles,
          location: location.trim(),
          searchMode,
          ...(seniority ? { seniority } : {}),
        },
      });
      const returnedQuota = isRecord(data) ? quotaSnapshot(data.quota) : null;
      setQuota(returnedQuota);
      if (error) throw error;
      await onComplete();
      const state = isRecord(data) && isRecord(data.state) ? data.state : null;
      const partial = state?.status === "partial";
      toast({
        title: partial ? "Partial agent results saved" : "Agent run saved",
        description: partial
          ? "Some provider steps were incomplete. Review the saved results and tool history below."
          : "Review the results and any suggested drafts below.",
      });
    } catch (error) {
      const errorQuota = await quotaFromError(error);
      setQuota(errorQuota.quota);
      try {
        await onComplete();
      } catch {
        // A later dashboard refresh can reconcile a timed-out persistence acknowledgment.
      }
      const retry = errorQuota.retryAfter
        ? ` The server says to retry in ${errorQuota.retryAfter} seconds.`
        : "";
      toast({ variant: "destructive", title: "Agent run did not finish", description: `${await invokeMessage(error, messageFor(error, "Please try again."))}${retry} If the connection dropped while saving, check Agent history for the completed result.` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Run the job agent">
      <p className="text-sm text-muted-foreground">Search and assessment settings start from your profile. Choose an original résumé version for this run.</p>
      {!resumes.length ? <EmptyState link="/resumes" action="Add a résumé">Add an original résumé version before starting an agent run.</EmptyState> : (
        <form onSubmit={run} className="space-y-3">
          <p className="text-xs text-muted-foreground">Per-run cap: 1 search, 20 jobs, 4 assessments, 3 drafts, 8 tool calls, and 90 seconds. Account quotas are enforced by the server.</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Target job titles (comma-separated, up to 3)">
              <Input required maxLength={310} value={titles} onChange={(event) => setTitles(event.target.value)} />
            </Field>
            <Field label="Location">
              <Input maxLength={200} value={location} onChange={(event) => setLocation(event.target.value)} />
            </Field>
            <Field label="Original résumé version">
              <select className={selectClass} required value={resumeId} onChange={(event) => setResumeId(event.target.value)}>
                {resumes.map((resume) => <option key={resume.id} value={resume.id}>{resumeLabel(resume)}</option>)}
              </select>
            </Field>
            <Field label="Search area">
              <select className={selectClass} value={searchMode} onChange={(event) => setSearchMode(event.target.value as Profile["search_mode"])}>
                <option value="both">Remote and nearby</option><option value="remote">Remote only</option><option value="nearby">Nearby only</option>
              </select>
            </Field>
            <Field label="Seniority">
              <select className={selectClass} value={seniority} onChange={(event) => setSeniority(event.target.value as Profile["experience_level"] | "")}>
                <option value="">Unspecified</option><option value="entry">Entry</option><option value="mid">Mid-level</option><option value="senior">Senior</option>
              </select>
            </Field>
          </div>
          <Button type="submit" disabled={busy || !resumeId}>{busy ? "Running…" : "Run agent"}</Button>
          {quota && <p role="status" className="text-xs text-muted-foreground">
            Last server quota snapshot at {new Date(quota.observedAt).toLocaleTimeString()}: {quota.remainingMinute === null ? `minute remaining unavailable (limit ${quota.perMinute})` : `${quota.remainingMinute} of ${quota.perMinute} minute`} runs remaining; {quota.remainingDay === null ? `daily remaining unavailable (limit ${quota.perDay})` : `${quota.remainingDay} of ${quota.perDay} daily`} runs remaining.
          </p>}
          {!quota && <p className="text-xs text-muted-foreground">Remaining account quota is shown when confirmed by the server; the dashboard does not estimate it.</p>}
        </form>
      )}
    </Panel>
  );
}

function TransferDraft({ result, job, alreadyTracked, onTransferred }: {
  result: NonNullable<AgentResult>;
  job: ResultJob;
  alreadyTracked: Tables<"applications"> | undefined;
  onTransferred: () => Promise<unknown>;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const hasDraft = Boolean(job.draft_resume && job.draft_cover_letter);
  const canTransfer = hasDraft && Boolean(job.listing);

  async function transfer() {
    if (!job.listing || !job.draft_resume || !job.draft_cover_letter) return;
    setBusy(true);
    try {
      const created = await supabase.rpc("create_application", {
        p_job_id: job.job_id,
        p_resume_id: result.resume_id,
      }).single<Tables<"applications">>();
      if (created.error) throw created.error;

      const saved = await supabase.rpc("save_application_draft", {
        p_id: created.data.id,
        p_revision: created.data.revision,
        p_resume_id: result.resume_id,
        p_draft_resume: job.draft_resume,
        p_draft_cover_letter: job.draft_cover_letter,
      }).single<Tables<"applications">>();
      if (saved.error) throw saved.error;

      await onTransferred();
      toast({ title: "Draft copied to Applications", description: "Review the résumé and letter there. Nothing was submitted." });
    } catch (error) {
      await onTransferred();
      toast({ variant: "destructive", title: "Could not transfer this draft", description: messageFor(error, "An application may already exist for this job. Existing materials were left unchanged.") });
    } finally {
      setBusy(false);
    }
  }

  if (!hasDraft) return <p className="mt-3 text-sm text-muted-foreground">No suggested application draft for this job.</p>;
  if (alreadyTracked) return <p className="mt-3 text-sm">Already in Applications: <Link className="text-primary hover:underline" to={`/applications?id=${alreadyTracked.id}`}>open existing application</Link>. Its materials were left unchanged.</p>;

  return (
    <div className="mt-3 space-y-3 rounded-md border border-primary/20 p-3">
      <p className="text-sm font-medium">Suggested résumé and cover letter</p>
      <details className="text-sm">
        <summary className="cursor-pointer text-primary">Review suggested materials</summary>
        <h4 className="mt-3 font-medium">Résumé draft</h4>
        <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{job.draft_resume}</p>
        <h4 className="mt-3 font-medium">Cover letter draft</h4>
        <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{job.draft_cover_letter}</p>
      </details>
      <Button size="sm" variant="outline" disabled={!canTransfer || busy} onClick={transfer}>
        {busy ? "Copying…" : "Copy draft to Applications"}
      </Button>
      <p className="text-xs text-muted-foreground">This creates a reviewable draft tied to the original résumé version. It does not approve or submit anything.</p>
    </div>
  );
}

function ResultJobCard({ result, job, application, onTransferred }: {
  result: NonNullable<AgentResult>;
  job: ResultJob;
  application: Tables<"applications"> | undefined;
  onTransferred: () => Promise<unknown>;
}) {
  const listing = job.listing;
  if (!listing) return null;
  return (
    <li className="rounded-md border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="font-medium">{listing.title} · {listing.company}</h4>
          <p className="text-sm text-muted-foreground">{listing.location}</p>
        </div>
        <span className="rounded border px-2 py-1 text-xs">Fit {job.fit_score}/100 · {job.recommendation}</span>
      </div>
      {listing.url.startsWith("https://") && <a className="mt-2 inline-block text-sm text-primary hover:underline" href={listing.url} target="_blank" rel="noreferrer">View job posting</a>}
      {job.assessment && <div className="mt-3 rounded-md bg-muted/40 p-3 text-sm"><p className="font-medium">Assessment · {job.verdict}</p><p className="mt-1">{job.assessment}</p></div>}
      <div className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
        <div><p className="font-medium">Reasons</p><ul className="list-inside list-disc text-muted-foreground">{job.reasons.map((reason, index) => <li key={`${index}-${reason}`}>{reason}</li>)}</ul></div>
        <div><p className="font-medium">Gaps</p><ul className="list-inside list-disc text-muted-foreground">{job.gaps.length ? job.gaps.map((gap, index) => <li key={`${index}-${gap}`}>{gap}</li>) : <li>None identified</li>}</ul></div>
        <div><p className="font-medium">Unknowns</p><ul className="list-inside list-disc text-muted-foreground">{job.uncertainties.length ? job.uncertainties.map((item, index) => <li key={`${index}-${item}`}>{item}</li>) : <li>None recorded</li>}</ul></div>
      </div>
      <TransferDraft result={result} job={job} alreadyTracked={application} onTransferred={onTransferred} />
    </li>
  );
}

export function AgentHistory({ results, applications, onTransferred, onRefresh }: {
  results: NonNullable<AgentResult>[];
  applications: Tables<"applications">[];
  onTransferred: () => Promise<unknown>;
  onRefresh: () => Promise<unknown>;
}) {
  return (
    <div className="space-y-3">
      <div className="flex justify-end"><Button type="button" size="sm" variant="outline" onClick={() => void onRefresh()}>Refresh history</Button></div>
      {!results.length ? <EmptyState link="/find" action="Find Jobs">Your saved agent runs, assessments, and suggested drafts will appear here.</EmptyState> : <ol className="space-y-4">
        {results.map((result) => (
          <li key={result.run_id}>
            <Panel title={`${resultStatus[result.status] ?? result.status} · ${new Date(result.created_at).toLocaleString()}`}>
            <p className="text-sm text-muted-foreground">Résumé version {result.resume_id} · {result.jobs.length} evaluated jobs</p>
            {isRecord(result.usage) && <p className="text-xs text-muted-foreground">Tool calls: {typeof result.usage.toolCalls === "number" ? result.usage.toolCalls : 0} · Searches: {typeof result.usage.searches === "number" ? result.usage.searches : 0} · Assessments: {typeof result.usage.assessments === "number" ? result.usage.assessments : 0} · Drafts: {typeof result.usage.drafts === "number" ? result.usage.drafts : 0}</p>}
            {Array.isArray(result.events) && result.events.length > 0 && <details className="text-sm">
              <summary className="cursor-pointer text-primary">Run activity</summary>
              <ol className="mt-2 space-y-1 text-muted-foreground">{result.events.map((event, index) => isRecord(event) && typeof event.message === "string" ? (
                <li key={`${index}-${event.timestamp ?? "event"}`}>{typeof event.tool === "string" ? `${event.tool}: ` : ""}{event.message}</li>
              ) : null)}</ol>
            </details>}
            {result.jobs.length ? <ol className="space-y-3">{result.jobs.map((job) => (
              <ResultJobCard key={`${result.run_id}-${job.job_id}`} result={result} job={job}
                application={applications.find((item) => item.job_id === job.job_id)} onTransferred={onTransferred} />
            ))}</ol> : <p className="text-sm text-muted-foreground">This run did not return jobs. Its status and tool history are saved.</p>}
            </Panel>
          </li>
        ))}
      </ol>}
    </div>
  );
}
