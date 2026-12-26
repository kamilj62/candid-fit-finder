import { useState, type ReactNode } from "react";
import {
  Activity,
  ArrowUpRight,
  Bookmark,
  BriefcaseBusiness,
  CheckCircle2,
  CircleAlert,
  CircleHelp,
  CircleUserRound,
  Clock3,
  FileText,
  LayoutDashboard,
  MapPin,
  Search,
  ShieldCheck,
  Sparkles,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { EstimatedFitIndicator, type FitRecommendation } from "@/components/EstimatedFitIndicator";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, Field, LoadState, PageHeading, Panel, selectClass } from "@/features/agent/presentation";
import defaultFixture from "./default-fixture";
import type { PreviewFixture, PreviewJob } from "./fixture-types";

type Page = "overview" | "agent" | "discover" | "applications" | "profile";
type FixtureState = "populated" | "empty" | "loading" | "error";

const navigation: { id: Page; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "agent", label: "AI Agent", icon: Sparkles },
  { id: "discover", label: "Discover Jobs", icon: Search },
  { id: "applications", label: "Applications", icon: BriefcaseBusiness },
  { id: "profile", label: "Profile & Résumés", icon: UserRound },
];

const localFixture = Object.values(import.meta.glob<PreviewFixture>("./local-fixture.ts", { eager: true, import: "default" }))[0];
const fixture = localFixture ?? defaultFixture;
const { candidate, resumes, search, jobs, applications, drafts } = fixture;

function recommendationLabel(recommendation: FitRecommendation) {
  if (recommendation === "apply") return "Apply first";
  if (recommendation === "maybe") return "Review fit";
  return "Not recommended";
}

function DataState({ state, emptyText, children }: { state: FixtureState; emptyText: string; children: ReactNode }) {
  if (state === "loading") return <LoadState loading />;
  if (state === "error") return <LoadState error={new Error("Synthetic preview error")} />;
  if (state === "empty") return <EmptyState>{emptyText}</EmptyState>;
  return <>{children}</>;
}

function StatePicker({ state, onChange }: { state: FixtureState; onChange: (value: FixtureState) => void }) {
  const options: { id: FixtureState; label: string }[] = [
    { id: "populated", label: "Populated" },
    { id: "empty", label: "Empty" },
    { id: "loading", label: "Loading" },
    { id: "error", label: "Error" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Preview fixture state">
      <span className="mr-1 text-xs font-medium text-muted-foreground">Show state</span>
      {options.map((option) => (
        <Button key={option.id} type="button" size="sm" variant={state === option.id ? "default" : "outline"}
          aria-pressed={state === option.id} onClick={() => onChange(option.id)} className="h-8 rounded-lg px-2.5 text-xs">
          {option.label}
        </Button>
      ))}
    </div>
  );
}

function Metric({ label, value, note, icon: Icon }: { label: string; value: string; note: string; icon: typeof Sparkles }) {
  return (
    <div className="rounded-xl border border-border bg-card p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div><p className="text-sm text-muted-foreground">{label}</p><p className="mt-1 text-lg font-semibold tracking-tight">{value}</p></div>
        <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-primary"><Icon className="size-4" aria-hidden="true" /></span>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

function RecommendationCard({ job, rank }: { job: PreviewJob; rank: number }) {
  const [saved, setSaved] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [reviewingDrafts, setReviewingDrafts] = useState(false);
  const [transferNotice, setTransferNotice] = useState(false);
  const [listingNotice, setListingNotice] = useState(false);
  return (
    <article className="border-b border-border py-3 first:pt-0 last:border-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 gap-3">
          <EstimatedFitIndicator score={job.score} recommendation={job.recommendation} className="size-10" />
          <div className="min-w-0">
            <p className="text-xs font-medium text-muted-foreground">Estimated fit · {recommendationLabel(job.recommendation)}</p>
            <h3 className="mt-1 font-semibold tracking-tight">{job.title}</h3>
            <p className="mt-0.5 text-sm text-muted-foreground">{job.company}</p>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1"><MapPin className="size-3.5" />{job.location}</span><span>{job.salary}</span><span>{job.posted}</span>
            </div>
          </div>
        </div>
      </div>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)} className="mt-3 text-sm font-semibold text-primary hover:underline">
        {expanded ? "Hide fit details" : "Review fit details"}
      </button>
      {expanded && <div className="mt-3 space-y-3 border-t border-border pt-3 text-sm">
        <section><h4 className="flex items-center gap-1.5 font-semibold"><CheckCircle2 className="size-4 text-emerald-700" />Matching qualifications</h4><ul className="mt-1 space-y-1 pl-5 text-muted-foreground">{job.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></section>
        <section><h4 className="flex items-center gap-1.5 font-semibold"><CircleAlert className="size-4 text-amber-700" />Qualification gaps</h4><ul className="mt-1 space-y-1 pl-5 text-muted-foreground">{job.gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul></section>
        <section><h4 className="flex items-center gap-1.5 font-semibold"><CircleHelp className="size-4 text-slate-500" />Unconfirmed requirements</h4><ul className="mt-1 space-y-1 pl-5 text-muted-foreground">{job.unknowns.map((unknown) => <li key={unknown}>{unknown}</li>)}</ul></section>
        <details><summary className="cursor-pointer font-semibold text-primary">AI assessment · {job.recommendation === "apply" ? "Strong alignment" : job.recommendation === "maybe" ? "Review fit" : "Low alignment"}</summary><p className="mt-2 leading-6 text-muted-foreground">{job.assessment}</p></details>
        <p className="text-xs text-muted-foreground">Estimated fit is a heuristic score based on résumé evidence and listing details, not a probability of getting hired.</p>
      </div>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {rank === 1 && <Button type="button" size="sm" onClick={() => setReviewingDrafts(!reviewingDrafts)} className="rounded-lg">{reviewingDrafts ? "Hide drafts" : "Review drafts"}</Button>}
        <Button type="button" variant={saved ? "secondary" : "outline"} size="sm" onClick={() => setSaved(!saved)} className="rounded-lg"><Bookmark className="mr-1.5 size-3.5" />{saved ? "Saved in preview" : "Save in preview"}</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setListingNotice(!listingNotice)} className="rounded-lg">View sample listing <ArrowUpRight className="ml-1 size-3.5" /></Button>
      </div>
      {listingNotice && <p role="status" className="mt-2 text-xs text-muted-foreground">Synthetic listing preview only. No external page or service was contacted.</p>}
        {rank === 1 && reviewingDrafts && <div className="mt-3 space-y-2 border-t border-border pt-3 text-sm"><p className="font-semibold">Suggested résumé and cover letter drafts</p><p className="text-xs text-muted-foreground">Synthetic preview only. Transfer remains a separate user action in the real workspace.</p><details><summary className="cursor-pointer text-primary">Read suggested materials</summary><p className="mt-2 font-medium">Résumé draft</p><p className="mt-1 whitespace-pre-wrap text-muted-foreground">{drafts.resume}</p><p className="mt-3 font-medium">Cover letter draft</p><p className="mt-1 whitespace-pre-wrap text-muted-foreground">{drafts.coverLetter}</p></details><Button type="button" size="sm" variant="outline" onClick={() => setTransferNotice(true)}>Preview explicit transfer action</Button>{transferNotice && <p role="status" className="text-xs text-muted-foreground">Preview only — no application was created or changed.</p>}</div>}
    </article>
  );
}

function ApplicationRows({ state }: { state: FixtureState }) {
  return <DataState state={state} emptyText="No applications in this fixture state. A real workspace would show the applications you choose to track here.">
    <div className="divide-y divide-border">{applications.map((application) => (
      <div key={application.company} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
        <div><p className="font-medium">{application.role}</p><p className="mt-0.5 text-sm text-muted-foreground">{application.company} · {application.updated}</p></div>
        <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${application.tone === "emerald" ? "border-emerald-100 bg-emerald-50 text-emerald-800" : application.tone === "sky" ? "border-sky-100 bg-sky-50 text-sky-800" : application.tone === "amber" ? "border-amber-100 bg-amber-50 text-amber-800" : "border-border bg-muted text-muted-foreground"}`}>{application.status}</span>
      </div>
    ))}</div>
  </DataState>;
}

function Overview({ state, onOpenAgent }: { state: FixtureState; onOpenAgent: () => void }) {
  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <PageHeading title={`Welcome, ${candidate.name}`} description="Your career transition, organized around roles that fit your current skills and experience." />
      <Button type="button" onClick={onOpenAgent} className="rounded-xl"><Sparkles className="mr-2 size-4" />Open AI Agent</Button>
    </div>
    <Panel title="Recommended opportunities">
      <DataState state={state} emptyText="No recommendations in this fixture state. Run a search from AI Agent to see matching roles here.">
        <div className="divide-y divide-border">{jobs.slice(0, 2).map((job, index) => <RecommendationCard key={job.id} job={job} rank={index + 1} />)}</div>
      </DataState>
      <Button type="button" variant="outline" size="sm" onClick={onOpenAgent} className="rounded-lg">See all recommendations <ArrowUpRight className="ml-1 size-3.5" /></Button>
    </Panel>
    <div className="my-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Metric label="Applications" value={state === "empty" ? "0" : String(applications.length)} note="Synthetic tracking examples" icon={BriefcaseBusiness} />
      <Metric label="Roles in this preview" value={state === "empty" ? "0" : String(jobs.length)} note="Strong, potential, and unsuitable examples" icon={Sparkles} />
      <Metric label="Original résumés" value={String(resumes.length)} note="AI/ML Engineer and Software Engineer" icon={FileText} />
      <Metric label="Drafts to review" value={state === "empty" ? "0" : "1"} note="Waiting for your review" icon={Clock3} />
    </div>
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <div className="space-y-3">
        <Panel title="Application progress"><ApplicationRows state={state} /></Panel>
      </div>
      <div>
        <Panel title="Your profile"><div className="flex items-start gap-3"><span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-primary"><CircleUserRound className="size-5" /></span><div><p className="font-medium">{candidate.name}</p><p className="mt-0.5 text-sm text-muted-foreground">{candidate.experienceLevel} · {candidate.location}</p><p className="mt-2 text-xs text-muted-foreground"><ShieldCheck className="mr-1 inline size-3.5" />Candidate details shown as local preview fixtures</p></div></div></Panel>
      </div>
    </div>
  </>;
}

function AgentPage({ state }: { state: FixtureState }) {
  const [message, setMessage] = useState("");
  const [titles, setTitles] = useState(candidate.preferredTitles);
  const [titleDraft, setTitleDraft] = useState("");
  const [location, setLocation] = useState(search.location);
  const [resume, setResume] = useState(search.resumeId);
  return <>
    <PageHeading title="AI Agent" description="Search, assess fit, and prepare suggested materials for your review. This isolated preview uses fixture data only." />
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-muted-foreground" aria-label="Agent workflow"><span className="inline-flex items-center gap-1.5"><Search className="size-3.5 text-primary" />Discover</span><span aria-hidden="true">→</span><span className="inline-flex items-center gap-1.5"><Sparkles className="size-3.5 text-primary" />Evaluate</span><span aria-hidden="true">→</span><span className="inline-flex items-center gap-1.5"><FileText className="size-3.5 text-primary" />Prepare</span></div>
    <Panel title="Your search mission">
      <details className="rounded-lg border border-border px-3 py-2 text-sm"><summary className="cursor-pointer font-medium">Run limits and quota</summary><p className="mt-2 text-xs leading-5 text-muted-foreground">Per-run limits are enforced by the server. Account quota is confirmed by the server and is never estimated by this interface.</p></details>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Field label="Target job titles (up to 3)"><div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-input bg-background px-2 py-1.5">{titles.map((item, index) => <span key={`${item}-${index}`} className="inline-flex max-w-full items-center gap-1 rounded-full bg-accent px-2 py-1 text-xs font-medium text-primary"><span className="max-w-[220px] break-words">{item}</span><button type="button" aria-label={`Remove ${item}`} onClick={() => setTitles(titles.filter((_, i) => i !== index))} className="rounded-full px-1 hover:bg-primary/10">×</button></span>)}<div className="flex min-w-[140px] flex-1 gap-1"><Input aria-label="Add target job title" maxLength={310} value={titleDraft} onChange={(event) => setTitleDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && titleDraft.trim()) { event.preventDefault(); const next = [...new Set([...titles, titleDraft.trim()])]; if (next.length <= 3 && next.join(", ").length <= 310) setTitles(next); setTitleDraft(""); } }} placeholder="Add a title" className="h-7 min-w-0 border-0 px-1 shadow-none focus-visible:ring-0" /><Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={!titleDraft.trim()} onClick={() => { const next = [...new Set([...titles, titleDraft.trim()])]; if (next.length <= 3 && next.join(", ").length <= 310) setTitles(next); setTitleDraft(""); }}>Add</Button></div></div></Field>
        <Field label="Location"><Input value={location} onChange={(event) => setLocation(event.target.value)} /></Field>
        <Field label="Original résumé version"><select className={selectClass} value={resume} onChange={(event) => setResume(event.target.value)}>{resumes.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.version} · Original</option>)}</select><span className="block break-words text-xs leading-5 text-muted-foreground">Selected original: {resumes.find((item) => item.id === resume)?.label} · {resumes.find((item) => item.id === resume)?.version} · Original</span></Field>
        <Field label="Search area"><select className={selectClass} defaultValue={search.searchArea}><option value="both">Remote and nearby</option><option value="remote">Remote only</option><option value="nearby">Nearby only</option></select></Field>
        <Field label="Seniority preference"><select className={selectClass} defaultValue={search.seniority}><option value="entry">Entry-level and junior</option><option value="mid">Mid-level</option><option value="senior">Senior</option></select></Field>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => setMessage("Local preview action only — no agent or API was called.")} className="rounded-xl"><Sparkles className="mr-2 size-4" />Preview sample run</Button>
        <span className="text-xs text-muted-foreground">Original résumé versions are immutable. This control does not start a real run.</span>
      </div>
      {message && <p role="status" className="mt-3 text-sm text-primary">{message}</p>}
    </Panel>
    <Panel title="Latest recommendations"><DataState state={state} emptyText="No recommendations in this fixture state. Historical runs remain available below."><div className="divide-y divide-border">{jobs.slice(0, 2).map((job, index) => <RecommendationCard key={job.id} job={job} rank={index + 1} />)}</div></DataState></Panel>
    <details className="mt-4"><summary className="cursor-pointer rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium">Previous executions (2)</summary><div className="mt-3 space-y-3"><Panel title="Completed · Today at 9:42 AM"><p className="text-sm text-muted-foreground">Original résumé · {resumes[0]?.label} {resumes[0]?.version} · {jobs.length} example jobs evaluated · 1 suggested draft</p></Panel><Panel title="Partial · Yesterday at 4:18 PM"><div className="flex items-start gap-3 text-sm"><Activity className="mt-0.5 size-4 shrink-0 text-amber-700" /><p className="leading-6 text-muted-foreground">Two listings were assessed. One provider result was unavailable, so the results may be incomplete. The agent did not rerun automatically.</p></div></Panel></div></details>
  </>;
}

function ApplicationsPage({ state }: { state: FixtureState }) {
  return <><PageHeading title="Applications" description="Track the status and next step for each opportunity you choose to pursue." />
    <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Metric label="In progress" value={state === "empty" ? "0" : String(applications.length)} note="Synthetic tracked examples" icon={Activity} /><Metric label="Interviews" value="0" note="No interview example in this fixture" icon={CheckCircle2} /><Metric label="Offers" value="0" note="No offer example in this fixture" icon={BriefcaseBusiness} /><Metric label="Submitted" value="0" note="No submission example in this fixture" icon={ArrowUpRight} /></div>
    <Panel title="Your application pipeline"><DataState state={state} emptyText="No applications in this fixture. Create one only after choosing a job and original résumé in the authenticated workspace."><div className="space-y-2">{applications.map((application, index) => <div key={application.company} className="grid gap-2 rounded-xl border border-border bg-white p-3 sm:grid-cols-[1fr_auto_auto] sm:items-center sm:p-4"><div><p className="font-semibold">{application.role}</p><p className="mt-0.5 text-sm text-muted-foreground">{application.company}</p></div><span className="rounded-full border border-border bg-background px-2.5 py-1 text-xs font-medium">{application.status}</span><span className="text-xs text-muted-foreground">{application.updated}</span>{index === 1 && <div className="sm:col-span-3"><div className="flex flex-wrap gap-2 text-xs">{["Discovered", "Shortlisted", "Preparing", "Ready for review", "Approved"].map((step, stepIndex) => <span key={step} className={`rounded-full px-2 py-1 ${stepIndex < 4 ? "bg-accent text-primary" : "bg-muted text-muted-foreground"}`}>{step}</span>)}</div><p className="mt-2 text-xs text-muted-foreground">Approval is bound to this job, résumé version, and draft revision. Submission requires your confirmation.</p></div>}</div>)}</div></DataState></Panel>
  </>;
}

function ProfilePage({ state }: { state: FixtureState }) {
  return <><PageHeading title="Profile & Résumés" description="A local synthetic example of an early-career candidate profile and two immutable original résumé versions." />
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)]">
      <Panel title="Candidate profile"><DataState state={state} emptyText="No candidate profile in this fixture state.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name"><Input readOnly value={candidate.name} /></Field>
          <Field label="Preferred titles"><Input readOnly value={candidate.preferredTitles.join(", ")} /></Field>
          <Field label="Experience level"><Input readOnly value={candidate.experienceLevel} /></Field>
          <Field label="Location"><Input readOnly value={candidate.location} /></Field>
          <Field label="Workplace preference"><Input readOnly value={candidate.workplacePreference} /></Field>
          <Field label="Technical qualifications"><Textarea readOnly rows={4} value={candidate.technicalQualifications.join(", ")} /></Field>
        </div>
        <div className="mt-4 space-y-3 text-sm">
          <section className="rounded-lg border border-border bg-background p-3"><h3 className="font-semibold">Education & training</h3><ul className="mt-1 list-inside list-disc leading-6 text-muted-foreground">{candidate.educationAndTraining.map((item) => <li key={item}>{item}</li>)}</ul></section>
          <section className="rounded-lg border border-border bg-background p-3"><h3 className="font-semibold">Independent projects</h3><p className="mt-1 leading-6 text-muted-foreground">{candidate.projects.join(" · ")}</p></section>
          <section className="rounded-lg border border-border bg-background p-3"><h3 className="font-semibold">Previous experience</h3><p className="mt-1 text-muted-foreground">{candidate.previousExperience}</p></section>
        </div>
      </DataState></Panel>
      <Panel title="Original résumé versions"><DataState state={state} emptyText="No original résumé versions in this fixture state."><div className="space-y-3">{resumes.map((item, index) => <article key={item.id} className="rounded-lg border border-border bg-white p-3"><div className="flex items-start justify-between gap-2"><div><p className="font-semibold">{item.label} · {item.version}</p><p className="mt-0.5 text-xs text-muted-foreground">Original version · synthetic preview fixture</p></div>{index === 0 && <span className="rounded-full bg-accent px-2.5 py-1 text-xs font-semibold text-primary">Selected for preview</span>}</div><p className="mt-3 text-xs text-muted-foreground"><ShieldCheck className="mr-1 inline size-3.5" />Originals remain immutable; generated drafts are separate.</p></article>)}</div></DataState></Panel>
    </div></>;
}

function DiscoverPage({ state }: { state: FixtureState }) {
  return <><PageHeading title="Discover Jobs" description="Review synthetic role examples by estimated fit, supporting evidence, gaps, and information still to verify." /><Panel title="Recommended roles"><DataState state={state} emptyText="No jobs in this fixture state. The local preview uses synthetic role examples only."><div className="space-y-3">{jobs.map((job, index) => <RecommendationCard key={job.id} job={job} rank={index + 1} />)}</div></DataState></Panel></>;
}

export default function VisualPreview() {
  const [page, setPage] = useState<Page>("overview");
  const [state, setState] = useState<FixtureState>("populated");
  return <div className="min-h-screen bg-background md:flex">
    <aside className="border-b border-sidebar-border bg-sidebar md:sticky md:top-0 md:flex md:h-screen md:w-[232px] md:shrink-0 md:flex-col md:border-b-0 md:border-r">
      <div className="flex h-[72px] items-center gap-3 border-b border-sidebar-border px-4"><img src="/compass-logo.svg" alt="" className="size-10 rounded-xl" /><div className="min-w-0"><p className="truncate text-sm font-semibold tracking-tight">Candidate Fit Finder</p><p className="text-xs text-muted-foreground">Your AI career navigator</p></div></div>
      <nav aria-label="Preview workspace" className="flex gap-1 overflow-x-auto p-2 md:flex-1 md:flex-col md:px-3 md:py-4">{navigation.map(({ id, label, icon: Icon }) => <button key={id} type="button" aria-current={page === id ? "page" : undefined} onClick={() => setPage(id)} className={`flex min-h-10 shrink-0 items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium transition-colors md:w-full ${page === id ? "bg-primary text-primary-foreground shadow-sm" : "text-sidebar-foreground hover:bg-muted"}`}><Icon className="size-[18px] shrink-0" aria-hidden="true" /><span>{label}</span></button>)}</nav>
      <div className="hidden border-t border-sidebar-border p-4 text-xs leading-5 text-muted-foreground md:block">Fixture-only workspace. No account or backend connection.</div>
    </aside>
    <div className="min-w-0 flex-1">
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-background/95 px-4 py-3 backdrop-blur sm:px-6 lg:px-9">
        <div className="flex items-center gap-2"><span className="inline-flex items-center gap-1.5 rounded-full border border-primary/15 bg-white px-2.5 py-1 text-xs font-semibold text-primary"><ShieldCheck className="size-3.5" />Local visual preview</span><span className="hidden text-xs text-muted-foreground sm:inline">Synthetic fixture · isolated from auth and data services</span></div>
        <StatePicker state={state} onChange={setState} />
      </header>
      <main className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 sm:py-8 lg:px-9">
        {page === "overview" && <Overview state={state} onOpenAgent={() => setPage("agent")} />}
        {page === "agent" && <AgentPage state={state} />}
        {page === "discover" && <DiscoverPage state={state} />}
        {page === "applications" && <ApplicationsPage state={state} />}
        {page === "profile" && <ProfilePage state={state} />}
        <footer className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-4 text-xs text-muted-foreground"><CheckCircle2 className="size-3.5 text-emerald-700" /><span>No backend client imported</span><span>·</span><span>Buttons are local preview interactions only</span><span>·</span><span>Not included in production build</span></footer>
      </main>
    </div>
  </div>;
}
