import { useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { functionResponseCode, isRecord } from "@/lib/function-responses";
import { ApplicantNamePrompt } from "@/components/ApplicantNamePrompt";
import { CoverLetterPrintButton } from "@/components/CoverLetterPrintButton";
import { APPLICANT_NAME_REQUIRED } from "../../../shared/applicant-name.ts";
import { invokeMessage, messageFor, resumeLabel, useAccount, useAllResumes, useApplications, useRefreshWorkspace, useResumes } from "./data";
import { EmptyState, Field, LoadState, PageHeading, Panel, selectClass } from "./presentation";
import { nextStatuses, statusLabel } from "./labels";
import { historicalApplicationIdentity, isInactiveHimalayasListing } from "./application-history";

type Application = Tables<"applications"> & { jobs: Tables<"jobs"> | null };
type Status = Application["status"];
type Resume = Tables<"resumes">;

function ApplicationCreator({ initialJob, resumes, onCreate }: {
  initialJob: string;
  resumes: Resume[];
  onCreate: (id: string) => void;
}) {
  const { id } = useAccount();
  const { toast } = useToast();
  const refresh = useRefreshWorkspace();
  const [jobId, setJobId] = useState(initialJob);
  const [resumeId, setResumeId] = useState(resumes.find((resume) => resume.is_default)?.id ?? resumes[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const matches = useQuery({
    queryKey: ["workspace", id, "application-job-choices"],
    queryFn: async () => {
      const { data, error } = await supabase.from("job_matches").select("job_id, jobs(source,title,company,provider_expires_at,provider_closed_at,provider_redacted_at)")
        .eq("user_id", id).neq("status", "dismissed").order("updated_at", { ascending: false });
      if (error) throw error;
      return data.filter((match) => !isInactiveHimalayasListing(match.jobs));
    },
  });

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!jobId || !resumeId) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc("create_application", { p_job_id: jobId, p_resume_id: resumeId })
        .single<Tables<"applications">>();
      if (error) {
        if (error.code !== "23505") throw error;
        const existing = await supabase.from("applications").select("id").eq("user_id", id).eq("job_id", jobId).single();
        if (existing.error) throw error;
        onCreate(existing.data.id);
        toast({ title: "An application for this job already exists" });
      } else {
        onCreate(data.id);
        toast({ title: "Application added to your dashboard" });
      }
      await refresh();
    } catch (error) {
      toast({ variant: "destructive", title: "Could not track this application", description: messageFor(error, "Try again.") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Track a job">
      <LoadState loading={matches.isPending} error={matches.error} />
      {!resumes.length ? <EmptyState link="/resumes" action="Add a résumé">Choose an original résumé version before tracking an application.</EmptyState>
        : matches.data?.length === 0 ? <EmptyState link="/find" action="Find Jobs">Find a job before tracking an application.</EmptyState>
        : (
          <form onSubmit={create} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Job">
                <select className={selectClass} required value={jobId} onChange={(event) => setJobId(event.target.value)}>
                  <option value="">Choose a job match</option>
                  {matches.data?.map((match) => <option key={match.job_id} value={match.job_id}>{match.jobs?.title} · {match.jobs?.company}</option>)}
                </select>
              </Field>
              <Field label="Original résumé version">
                <select className={selectClass} required value={resumeId} onChange={(event) => setResumeId(event.target.value)}>
                  <option value="">Choose a résumé</option>
                  {resumes.map((resume) => <option value={resume.id} key={resume.id}>{resumeLabel(resume)}</option>)}
                </select>
              </Field>
            </div>
            <Button type="submit" disabled={busy || matches.isPending || !jobId || !resumeId}>Create application</Button>
          </form>
        )}
    </Panel>
  );
}

function ApplicationHistory({ application }: { application: Application }) {
  const { id } = useAccount();
  const history = useQuery({
    queryKey: ["workspace", id, "application-history", application.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("application_events").select("*")
        .eq("user_id", id).eq("application_id", application.id)
        .order("revision", { ascending: false }).order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  return (
    <Panel title="Activity">
      <LoadState loading={history.isPending} error={history.error} />
      {history.data && (
        <ol className="space-y-3">
          {history.data.map((event) => {
            const detail = isRecord(event.details) ? event.details : {};
            return (
              <li key={event.id} className="rounded-md border p-3 text-sm">
                <p className="font-medium">
                  {event.kind === "draft_saved" ? `Draft v${detail.draft_version} saved`
                    : event.kind === "approval_invalidated" ? "Approval invalidated"
                    : event.kind === "created" ? "Application created" : statusLabel[event.to_status]}
                </p>
                <time className="text-xs text-muted-foreground" dateTime={event.created_at}>{new Date(event.created_at).toLocaleString()}</time>
                {detail.submission_confirmation === "user_confirmed" && <p className="mt-1">You confirmed external submission.</p>}
                {typeof detail.resume === "string" && typeof detail.cover_letter === "string" && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-primary">View saved draft</summary>
                    <p className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words">{detail.resume}</p>
                    <p className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words">{detail.cover_letter}</p>
                    {!!detail.cover_letter.trim() && <CoverLetterPrintButton draft={detail.cover_letter} />}
                  </details>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </Panel>
  );
}

function ApplicationEditor({ application, resumes, activeResumes }: { application: Application; resumes: Resume[]; activeResumes: Resume[] }) {
  const refresh = useRefreshWorkspace();
  const { toast } = useToast();
  const [resumeId, setResumeId] = useState(application.resume_id);
  const [draftResume, setDraftResume] = useState(application.draft_resume);
  const [draftLetter, setDraftLetter] = useState(application.draft_cover_letter);
  const [nameRequired, setNameRequired] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setConfirmed(false);
  }, [application.id, application.revision, application.status, application.approved_draft_version]);
  const original = resumes.find((resume) => resume.id === resumeId);
  const originalAvailable = Boolean(original && !original.archived_at && !original.deletion_pending_at);
  const canEdit = ["discovered", "shortlisted", "preparing", "ready_for_review", "approved"].includes(application.status);
  const dirty = resumeId !== application.resume_id || draftResume !== application.draft_resume || draftLetter !== application.draft_cover_letter;
  const complete = Boolean(draftResume.trim() && draftLetter.trim());
  const listingExpired = isInactiveHimalayasListing(application.jobs) || Boolean(application.jobs?.provider_closed_at || application.jobs?.provider_redacted_at ||
    (application.jobs?.provider_expires_at && Date.parse(application.jobs.provider_expires_at) <= Date.now()));
  const identity = historicalApplicationIdentity(application, application.jobs);
  const applicationUrl = safeExternalJobUrl(identity.applicationUrl);
  const sourceUrl = listingExpired ? null : safeExternalJobUrl(application.jobs?.source_url);

  async function update(commit: () => PromiseLike<{ error: unknown }>, success: string, successDescription?: string) {
    setBusy(true);
    try {
      const { error } = await commit();
      if (error) throw error;
      await refresh();
      toast({ title: success, ...(successDescription ? { description: successDescription } : {}) });
    } catch (error) {
      if (isRecord(error) && error.code === "40001") await refresh();
      toast({ variant: "destructive", title: "Could not update application", description: messageFor(error, "Please try again.") });
    } finally {
      setBusy(false);
    }
  }

  async function generate() {
    setBusy(true);
    setNameRequired(false);
    try {
      const { data, error } = await supabase.functions.invoke<unknown>("tailor-application", {
        body: { resumeId, job: application.jobs },
      });
      if (error) throw error;
      if (!isRecord(data) || typeof data.resume !== "string" || typeof data.cover_letter !== "string") {
        throw new Error("Invalid draft response");
      }
      setDraftResume(data.resume);
      setDraftLetter(data.cover_letter);
      toast({ title: "Draft generated", description: data.generation_mode === "deterministic_assisted"
        ? "A plain template uses only your selected résumé text. Verify every detail before saving and approving."
        : "Verify every detail before saving and approving." });
    } catch (error) {
      if (await functionResponseCode(error) === APPLICANT_NAME_REQUIRED) {
        setNameRequired(true);
        return;
      }
      toast({ variant: "destructive", title: "Could not generate draft", description: await invokeMessage(error, "Try again.") });
    } finally {
      setBusy(false);
    }
  }

  function transition(status: Status) {
    return update(() => supabase.rpc("transition_application", {
      p_id: application.id, p_revision: application.revision, p_status: status, p_confirm_submission: confirmed,
    }), `Application moved to ${statusLabel[status].toLowerCase()}`);
  }

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[2fr_1fr]">
      <Panel title={identity.title && identity.company ? `${identity.title} at ${identity.company}` : identity.title}>
        <p className="text-sm text-primary">{statusLabel[application.status]} · {application.draft_version ? `Draft v${application.draft_version}` : "Awaiting first draft"}</p>
        {identity.attribution && <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {sourceUrl ? <a className="text-primary underline-offset-2 hover:underline" href={sourceUrl} target="_blank" rel="noopener noreferrer">Source · {identity.attribution}</a>
            : <span>Source · {identity.attribution}{listingExpired ? " · historical" : ""}</span>}
          {applicationUrl && <a className="text-primary underline-offset-2 hover:underline" href={applicationUrl} target="_blank" rel="noopener noreferrer">
            {listingExpired ? "Historical application link · Himalayas" : application.jobs?.source.toLowerCase() === "himalayas" ? "Apply via Himalayas" : "Open job listing"}
          </a>}
        </div>}
        {listingExpired && <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          The provider listing is no longer active. This private application history keeps the title, company, and provider-supplied application link; the listing description was removed.
        </p>}
        <Field label="Original résumé version">
          <select className={selectClass} value={resumeId} disabled={!canEdit || busy}
            onChange={(event) => {
              setResumeId(event.target.value);
              setDraftResume("");
              setDraftLetter("");
              setConfirmed(false);
            }}>
            {original?.archived_at && <option value={original.id} disabled>{resumeLabel(original)} · archived historical version</option>}
            {activeResumes.map((resume) => <option value={resume.id} key={resume.id}>{resumeLabel(resume)}</option>)}
          </select>
        </Field>
        {!!original?.resume_text && (
          <details className="text-sm">
            <summary className="cursor-pointer text-primary">View original résumé text</summary>
            <p className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words">{original.resume_text}</p>
          </details>
        )}
        {original && !originalAvailable && <p className="text-sm text-muted-foreground">This résumé version is archived and remains attached to this application history. Choose an active version to create a new draft.</p>}
        {canEdit && (
          <Button type="button" variant="outline" size="sm" disabled={busy || listingExpired || !originalAvailable || !original?.resume_text.trim() || !application.jobs}
            onClick={generate}>Generate draft from selected original</Button>
        )}
        {nameRequired && <ApplicantNamePrompt />}
        {listingExpired && canEdit && <p className="text-sm text-muted-foreground">New draft generation is unavailable because this Himalayas listing is no longer active. Existing private application materials remain available for review.</p>}
        <Field label="Draft résumé">
          <Textarea maxLength={24000} rows={9} value={draftResume} readOnly={!canEdit || busy}
            onChange={(event) => { setDraftResume(event.target.value); setConfirmed(false); }} />
        </Field>
        <Field label="Draft cover letter">
          <Textarea maxLength={12000} rows={7} value={draftLetter} readOnly={!canEdit || busy}
            onChange={(event) => { setDraftLetter(event.target.value); setConfirmed(false); }} />
        </Field>
        {!!draftLetter.trim() && <CoverLetterPrintButton draft={draftLetter} />}
        {application.approved_at && (
          <p className="text-sm text-muted-foreground">
            Approved draft v{application.approved_draft_version} using {resumes.find((resume) => resume.id === application.approved_resume_id)?.label}
            {" "}v{resumes.find((resume) => resume.id === application.approved_resume_id)?.version}.
            {canEdit && " Saving material changes will invalidate this approval."}
          </p>
        )}
        {canEdit && (
          <Button disabled={busy || !dirty || draftResume.length > 24000 || draftLetter.length > 12000}
            onClick={() => update(() => supabase.rpc("save_application_draft", {
              p_id: application.id, p_revision: application.revision, p_resume_id: resumeId,
              p_draft_resume: draftResume, p_draft_cover_letter: draftLetter,
            }), "Draft saved", application.approved_at
              ? `This edit created a new draft revision and cleared approval for draft v${application.approved_draft_version}. Mark this draft ready, approve it again, then confirm again after you submit it.`
              : undefined)}>Save draft</Button>
        )}
        {application.status === "approved" && (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={confirmed} disabled={busy || dirty}
              onChange={(event) => setConfirmed(event.target.checked)} />
            I already submitted these approved materials to the employer.
          </label>
        )}
        <div className="flex flex-wrap gap-2">
          {nextStatuses[application.status].map((status) => (
            <Button type="button" key={status} size="sm" variant="outline"
              disabled={busy || dirty || (status === "submitted" && !confirmed) ||
                ((status === "ready_for_review" || status === "approved") && !complete)}
              onClick={() => transition(status)}>
              {status === "submitted" ? "Record submission" : status === "approved" ? "Approve this draft"
                : status === "ready_for_review" ? "Mark ready for review" : statusLabel[status]}
            </Button>
          ))}
        </div>
      </Panel>
      <ApplicationHistory application={application} />
    </div>
  );
}

function safeExternalJobUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? value : null;
  } catch { return null; }
}

export default function ApplicationsPage() {
  const [params, setParams] = useSearchParams();
  const selected = params.get("id");
  const initialJob = params.get("job") ?? "";
  const applications = useApplications();
  const resumes = useResumes();
  const allResumes = useAllResumes();
  const active = applications.data?.find((application) => application.id === selected) ?? applications.data?.[0];

  return (
    <>
      <PageHeading title="Applications" description="Draft and approve materials for specific jobs. Record a submission after you send it yourself." />
      <div className="space-y-4">
        <LoadState loading={applications.isPending || resumes.isPending || allResumes.isPending} error={applications.error || resumes.error || allResumes.error} />
        {resumes.data && <ApplicationCreator key={initialJob} initialJob={initialJob} resumes={resumes.data}
          onCreate={(id) => setParams({ id })} />}
        {!!applications.data?.length && (
          <Panel title="Tracked applications">
            <ul className="flex flex-wrap gap-2">
              {applications.data.map((application) => {
                const identity = historicalApplicationIdentity(application, application.jobs);
                return (
                <li key={application.id}>
                  <Button asChild variant={application.id === active?.id ? "secondary" : "outline"} className="h-auto min-h-11 whitespace-normal text-left">
                    <Link className="min-w-0 break-words" to={`?id=${application.id}`} aria-current={application.id === active?.id ? "true" : undefined}>
                      {identity.title} · {statusLabel[application.status]}
                    </Link>
                  </Button>
                </li>
              );})}
            </ul>
          </Panel>
        )}
        {active && allResumes.data && resumes.data && <ApplicationEditor key={`${active.id}:${active.revision}`} application={active} resumes={allResumes.data} activeResumes={resumes.data} />}
      </div>
    </>
  );
}
