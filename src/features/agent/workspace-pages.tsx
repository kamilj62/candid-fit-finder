import { useState } from "react";
import { Link } from "react-router-dom";
import { Bookmark, BriefcaseBusiness, FileText, Sparkles, Search, ClipboardCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import JobResultsList from "@/components/JobResultsList";
import { useAccount, useAgentResults, useApplications, useMatches, useProfile, useRefreshWorkspace, useResumes } from "./data";
import { AccountDataControls } from "./account-data-controls";
import { EmptyState, LoadState, PageHeading, Panel } from "./presentation";
import { JobActions } from "./job-actions";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { statusLabel } from "./labels";
import { AgentHistory, AgentRunForm } from "./agent-dashboard";

export function Dashboard() {
  const profile = useProfile();
  const resumes = useResumes();
  const matches = useMatches();
  const applications = useApplications();
  const agentResults = useAgentResults();
  const refresh = useRefreshWorkspace();
  const { toast } = useToast();
  async function selectResume(job: import("@/components/JobCard").Job, resumeId: string | null) {
    if (!job.id) return;
    const { error } = await supabase.rpc("set_job_match_resume_selection", { p_job_id: job.id, p_resume_id: resumeId });
    if (error) { toast({ variant: "destructive", title: "Résumé selection was not saved", description: error.message }); return; }
    void refresh();
    toast({ title: resumeId ? "Résumé selected for preparation" : "Recommended résumé restored", description: "Existing application materials and approvals were not changed." });
  }
  const trackedJobIds = new Set(applications.data?.map((application) => application.job_id) ?? []);
  const draftJobIds = new Set(agentResults.data?.flatMap((result) => result.jobs)
    .filter((job) => job.draft_resume && job.draft_cover_letter && !trackedJobIds.has(job.job_id))
    .map((job) => job.job_id) ?? []);
  for (const application of applications.data ?? []) {
    if (application.status === "ready_for_review") draftJobIds.add(application.job_id);
  }
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <PageHeading title={profile.data?.full_name ? `Welcome back, ${profile.data.full_name}` : "Your career overview"} description="A clear view of your job search, applications, and next steps." />
        <Button asChild className="rounded-xl"><Link to="/agent"><Sparkles className="size-4" />Open AI Agent</Link></Button>
      </div>
      {!profile.isPending && !resumes.isPending && !profile.error && !resumes.error && (profile.data === null || resumes.data?.length === 0) && <Panel title="Build your profile from a résumé"><p className="text-sm text-muted-foreground">Upload an original résumé to prepare a profile draft. You can edit every suggestion and confirm it before anything is saved.</p><div className="flex flex-wrap gap-2"><Button asChild size="sm"><Link to="/onboarding"><FileText className="size-4" />Start with a résumé</Link></Button><Button asChild variant="outline" size="sm"><Link to="/profile">Enter profile manually</Link></Button></div></Panel>}
      <Panel title="Recommended opportunities">
        <LoadState loading={matches.isPending} error={matches.error} />
        {matches.data?.length ? <JobResultsList jobs={matches.data.slice(0, 4)} resumeOptions={resumes.data ?? []} onResumeSelection={selectResume} actions={(job) => <JobActions job={job} />}
          compensationPreference={{ minimum: profile.data?.minimum_salary ?? null, maximum: profile.data?.maximum_salary ?? null, currency: profile.data?.salary_currency ?? null }} />
          : matches.data && <EmptyState link="/agent" action="Find opportunities with AI">Your recommendations will appear here after your first job search.</EmptyState>}
        {matches.data && matches.data.length > 4 && <Button asChild variant="outline" size="sm"><Link to="/saved">View saved jobs</Link></Button>}
      </Panel>
      <div className="my-4 grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
        <MetricCard label="Applications" value={applications.data?.length ?? "—"} icon={BriefcaseBusiness} hint="Tracked in your workspace" />
        <MetricCard label="Saved jobs" value={matches.data?.filter((job) => job.status === "saved").length ?? "—"} icon={Bookmark} hint="Roles to revisit" />
        <MetricCard label="Résumé series" value={resumes.data ? new Set(resumes.data.map((resume) => resume.series_id)).size : "—"} icon={FileText} hint="Original versions stay preserved" />
        <MetricCard label="Drafts to review" value={agentResults.data && applications.data ? draftJobIds.size : "—"} icon={Sparkles} hint="Waiting for your review" />
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div>
          <Panel title="Application progress">
          <LoadState loading={applications.isPending} error={applications.error} />
          {applications.data && (applications.data.length ? (
            <ul className="space-y-2 text-sm">
              {applications.data.slice(0, 4).map((application) => (
                <li key={application.id} className="flex flex-wrap justify-between gap-x-2">
                  <Link className="inline-flex min-h-11 min-w-0 items-center break-words text-primary hover:underline" to={`/applications?id=${application.id}`}>{application.jobs?.title}</Link>
                  <span className="text-muted-foreground">{statusLabel[application.status]}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">Track a job from search or your saved jobs to start an application.</p>)}
          <Button asChild variant="outline" size="sm"><Link to="/applications">View applications</Link></Button>
          </Panel>
          <Panel title="Candidate profile">
          <LoadState loading={resumes.isPending || profile.isPending} error={resumes.error || profile.error} />
          <p className="text-sm leading-6 text-muted-foreground">Keep your work history and preferences current so the agent can start from information you have verified.</p>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm"><Link to="/profile">Review profile</Link></Button>
            <Button asChild variant="ghost" size="sm"><Link to="/resumes">Manage résumés</Link></Button>
          </div>
          </Panel>
        </div>
      </div>
    </>
  );
}

export function AgentWorkspace() {
  const user = useAccount();
  const profile = useProfile();
  const resumes = useResumes();
  const applications = useApplications();
  const agentResults = useAgentResults();
  const refresh = useRefreshWorkspace();
  const { toast } = useToast();
  async function selectResume(jobId: string, resumeId: string | null) {
    const { error } = await supabase.rpc("set_job_match_resume_selection", { p_job_id: jobId, p_resume_id: resumeId });
    if (error) { toast({ variant: "destructive", title: "Résumé selection was not saved", description: error.message }); return; }
    void refresh();
    toast({ title: resumeId ? "Résumé selected for future preparation" : "Recommended résumé restored", description: "Any existing agent draft remains bound to the résumé used to generate it." });
  }
  return (
    <>
      <PageHeading title="AI Agent" description="Find relevant roles, compare fit, and prepare application drafts for your review." />
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-muted-foreground" aria-label="Agent workflow">
        <span className="inline-flex items-center gap-1.5"><Search className="size-3.5 text-primary" />Discover</span><span aria-hidden="true">→</span><span className="inline-flex items-center gap-1.5"><Sparkles className="size-3.5 text-primary" />Evaluate</span><span aria-hidden="true">→</span><span className="inline-flex items-center gap-1.5"><ClipboardCheck className="size-3.5 text-primary" />Prepare</span>
      </div>
      <section className="space-y-5">
        <LoadState loading={profile.isPending || resumes.isPending} error={profile.error || resumes.error} />
        {profile.data !== undefined && resumes.data && <AgentRunForm key={user.id} userId={user.id} profile={profile.data} resumes={resumes.data} onComplete={refresh} />}
      </section>
      <section className="mt-6 space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><h2 className="text-xl font-semibold tracking-tight">Agent history</h2><p className="mt-1 text-sm text-muted-foreground">Review previous results and choose whether to move a suggested draft into Applications.</p></div>
          <span className="text-xs text-muted-foreground">Your applications are never submitted automatically.</span>
        </div>
        <LoadState loading={agentResults.isPending || applications.isPending} error={agentResults.error || applications.error} />
        {agentResults.data && applications.data && <AgentHistory results={agentResults.data} applications={applications.data} resumeOptions={resumes.data ?? []}
          compensationPreference={{ minimum: profile.data?.minimum_salary ?? null, maximum: profile.data?.maximum_salary ?? null, currency: profile.data?.salary_currency ?? null }}
          onResumeSelection={selectResume} onTransferred={refresh} onRefresh={() => agentResults.refetch()} />}
      </section>
    </>
  );
}

function MetricCard({ label, value, hint, icon: Icon }: { label: string; value: number | string; hint: string; icon: typeof Sparkles }) {
  return <div className="rounded-xl border border-border bg-card p-3.5">
    <div className="flex items-start justify-between gap-3"><div><p className="text-sm font-medium text-muted-foreground">{label}</p><p className="mt-1 text-lg font-semibold tracking-tight text-foreground">{value}</p></div><span className="flex size-8 items-center justify-center rounded-lg bg-accent text-primary"><Icon className="size-4" aria-hidden="true" /></span></div>
    <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
  </div>;
}

export function SavedJobs() {
  const [scope, setScope] = useState<"saved" | "dismissed">("saved");
  const matches = useMatches(scope);
  const resumes = useResumes();
  const profile = useProfile();
  const refresh = useRefreshWorkspace();
  const { toast } = useToast();
  async function selectResume(job: import("@/components/JobCard").Job, resumeId: string | null) {
    if (!job.id) return;
    const { error } = await supabase.rpc("set_job_match_resume_selection", { p_job_id: job.id, p_resume_id: resumeId });
    if (error) { toast({ variant: "destructive", title: "Résumé selection was not saved", description: error.message }); return; }
    void refresh();
    toast({ title: resumeId ? "Résumé selected for preparation" : "Recommended résumé restored", description: "Existing application materials and approvals were not changed." });
  }
  return (
    <>
      <PageHeading title="Saved Jobs" description="Revisit roles you saved or restore dismissed listings." />
      <div className="mb-5 flex gap-2">
        <Button variant={scope === "saved" ? "default" : "outline"} onClick={() => setScope("saved")}>Saved</Button>
        <Button variant={scope === "dismissed" ? "default" : "outline"} onClick={() => setScope("dismissed")}>Dismissed</Button>
      </div>
      <LoadState loading={matches.isPending} error={matches.error} />
      {matches.data?.length ? <JobResultsList jobs={matches.data} resumeOptions={resumes.data ?? []} onResumeSelection={selectResume} actions={(job) => <JobActions job={job} />}
        compensationPreference={{ minimum: profile.data?.minimum_salary ?? null, maximum: profile.data?.maximum_salary ?? null, currency: profile.data?.salary_currency ?? null }} />
        : matches.data && <EmptyState link="/find" action="Find Jobs">No {scope} jobs yet.</EmptyState>}
    </>
  );
}

export function Settings() {
  const user = useAccount();
  return (
    <>
      <PageHeading title="Settings" />
      <Panel title="Account">
        <p className="break-words text-sm">{user.email}</p>
        <p className="text-sm text-muted-foreground">Sign out from the workspace header when you are finished on this device.</p>
        <Button asChild variant="outline" size="sm"><Link to="/profile">Edit search preferences</Link></Button>
        <div className="mt-6 border-t border-border pt-5"><AccountDataControls email={user.email ?? ""} userId={user.id} /></div>
      </Panel>
    </>
  );
}
