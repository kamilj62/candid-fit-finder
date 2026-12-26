import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import JobResultsList from "@/components/JobResultsList";
import { useAccount, useAgentResults, useApplications, useMatches, useProfile, useRefreshWorkspace, useResumes } from "./data";
import { EmptyState, LoadState, PageHeading, Panel } from "./presentation";
import { JobActions } from "./job-actions";
import { statusLabel } from "./labels";
import { AgentHistory, AgentRunForm } from "./agent-dashboard";

export function Dashboard() {
  const profile = useProfile();
  const resumes = useResumes();
  const matches = useMatches();
  const applications = useApplications();
  const agentResults = useAgentResults();
  const refresh = useRefreshWorkspace();
  return (
    <>
      <PageHeading title="Dashboard" description={profile.data?.full_name
        ? `Welcome, ${profile.data.full_name}.` : "Manage your candidate profile, job matches, and application drafts."} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Panel title="Applications">
          <LoadState loading={applications.isPending} error={applications.error} />
          {applications.data && (applications.data.length ? (
            <ul className="space-y-2 text-sm">
              {applications.data.slice(0, 4).map((application) => (
                <li key={application.id} className="flex flex-wrap justify-between gap-x-2">
                  <Link className="text-primary hover:underline" to={`/applications?id=${application.id}`}>{application.jobs?.title}</Link>
                  <span className="text-muted-foreground">{statusLabel[application.status]}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">Track a job from search or your saved jobs to start an application.</p>)}
          <Button asChild variant="outline" size="sm"><Link to="/applications">View applications</Link></Button>
        </Panel>
        <Panel title="Candidate details">
          <LoadState loading={resumes.isPending || profile.isPending} error={resumes.error || profile.error} />
          {resumes.data && <p className="text-sm">{new Set(resumes.data.map((resume) => resume.series_id)).size} résumé series</p>}
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm"><Link to="/resumes">Manage résumés</Link></Button>
            <Button asChild variant="outline" size="sm"><Link to="/profile">Edit profile</Link></Button>
          </div>
        </Panel>
      </div>
      <section className="mt-6">
        <LoadState loading={profile.isPending || resumes.isPending} error={profile.error || resumes.error} />
        {profile.data !== undefined && resumes.data && (
          <AgentRunForm key={profile.data?.updated_at ?? "new"} profile={profile.data} resumes={resumes.data} onComplete={refresh} />
        )}
      </section>
      <section className="mt-6 space-y-4">
        <div>
          <h2 className="font-mono text-xl font-semibold">Agent history</h2>
          <p className="mt-1 text-sm text-muted-foreground">Review past matches and assessments. Copy a suggested draft into Applications only when you choose.</p>
        </div>
        <LoadState loading={agentResults.isPending || applications.isPending} error={agentResults.error || applications.error} />
        {agentResults.data && applications.data && <AgentHistory results={agentResults.data} applications={applications.data} onTransferred={refresh} onRefresh={() => agentResults.refetch()} />}
      </section>
      <section className="mt-6">
        <LoadState loading={matches.isPending} error={matches.error} />
        {matches.data?.length ? <JobResultsList jobs={matches.data} actions={(job) => <JobActions job={job} />} />
          : matches.data && <EmptyState link="/find" action="Find Jobs">Your recent matches will appear here.</EmptyState>}
      </section>
    </>
  );
}

export function SavedJobs() {
  const [scope, setScope] = useState<"saved" | "dismissed">("saved");
  const matches = useMatches(scope);
  return (
    <>
      <PageHeading title="Saved Jobs" description="Revisit roles you saved or restore dismissed listings." />
      <div className="mb-5 flex gap-2">
        <Button variant={scope === "saved" ? "default" : "outline"} onClick={() => setScope("saved")}>Saved</Button>
        <Button variant={scope === "dismissed" ? "default" : "outline"} onClick={() => setScope("dismissed")}>Dismissed</Button>
      </div>
      <LoadState loading={matches.isPending} error={matches.error} />
      {matches.data?.length ? <JobResultsList jobs={matches.data} actions={(job) => <JobActions job={job} />} />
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
      </Panel>
    </>
  );
}
