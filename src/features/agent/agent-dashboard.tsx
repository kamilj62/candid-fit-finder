import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2, CircleHelp, CircleAlert, X } from "lucide-react";
import { EstimatedFitIndicator, type FitRecommendation } from "@/components/EstimatedFitIndicator";
import { ScoreExplanation } from "@/components/JobCard";
import { MatchingEvidenceSummary } from "@/components/MatchingEvidenceSummary";
import { buildMatchingPresentation } from "@/lib/matching-presentation";
import { isScoreBreakdown } from "@/lib/scoring-breakdown";
import { compareCompensation, compensationForDisplay, formatCompensationItem, usesHourlyAnnualization, type CompensationPreference } from "@/lib/compensation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { functionResponseCode, isRecord } from "@/lib/function-responses";
import { ApplicantNamePrompt } from "@/components/ApplicantNamePrompt";
import { CoverLetterPrintButton } from "@/components/CoverLetterPrintButton";
import { APPLICANT_NAME_REQUIRED, confirmedApplicantName } from "../../../shared/applicant-name.ts";
import { invokeMessage, messageFor, resumeLabel, type AgentResult, useRefreshWorkspace } from "./data";
import { defaultSearchPreferences, loadSearchPreferences, saveSearchPreferences } from "./search-preferences";
import { isInactiveHimalayasListing } from "./application-history";
import { EmptyState, Field, Panel, selectClass } from "./presentation";

type Profile = Tables<"candidate_profiles">;
type Resume = Tables<"resumes">;
type ResultJob = Tables<"agent_run_jobs"> & { listing: Tables<"jobs"> | null; currentResumeId?: string | null; currentResumeOverrideId?: string | null };
const zeroCostBetaMode = import.meta.env.VITE_ZERO_COST_BETA_MODE === "true" ||
  (import.meta.env.PROD && import.meta.env.VITE_ZERO_COST_BETA_MODE !== "false");
const recommendationLabel: Record<FitRecommendation, string> = {
  apply: "Apply",
  maybe: "Review",
  skip: "Skip",
};

function toFitRecommendation(value: unknown): FitRecommendation {
  return value === "apply" || value === "skip" ? value : "maybe";
}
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

export function AgentRunForm({ profile, resumes, userId, onComplete }: {
  profile: Profile | null | undefined;
  resumes: Resume[];
  userId: string;
  onComplete: () => void;
}) {
  const { toast } = useToast();
  const fallback = defaultSearchPreferences(profile ?? null, resumes);
  const [initial] = useState(() => loadSearchPreferences(userId, resumes, fallback));
  const [titles, setTitles] = useState(initial.targetTitles.join(", "));
  const [titleDraft, setTitleDraft] = useState("");
  const [location, setLocation] = useState(initial.location);
  const [radiusMiles, setRadiusMiles] = useState<10 | 25 | 50>(initial.radiusMiles);
  const [searchMode, setSearchMode] = useState<Profile["search_mode"]>(initial.searchMode);
  const [seniority, setSeniority] = useState<Profile["experience_level"] | "">(initial.experienceLevel ?? "");
  const [resumeId, setResumeId] = useState(initial.resumeId);
  const [resumeSelectionMode, setResumeSelectionMode] = useState<"manual" | "automatic">(initial.resumeSelectionMode);
  const [busy, setBusy] = useState(false);
  const [nameRequired, setNameRequired] = useState(false);
  const [quota, setQuota] = useState<QuotaSnapshot | null>(null);
  const titleTags = titles.split(",").map((title) => title.trim()).filter(Boolean);
  const applicantNameMissing = !confirmedApplicantName(profile?.full_name);

  useEffect(() => {
    saveSearchPreferences(userId, {
      searchMode, location, radiusMiles, targetTitles: titles.split(",").map((title) => title.trim()).filter(Boolean).slice(0, 3),
      experienceLevel: seniority || null, resumeSelectionMode, resumeId,
    }, resumes);
  }, [userId, searchMode, location, radiusMiles, titles, seniority, resumeSelectionMode, resumeId, resumes]);

  function addTitles() {
    const additions = titleDraft.split(",").map((title) => title.trim()).filter(Boolean);
    const combined = [...new Set([...titleTags, ...additions])];
    const next = combined.join(", ");
    if (next.length <= 310) setTitles(next);
    setTitleDraft("");
  }

  function handleTitleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && titleDraft.trim()) {
      event.preventDefault();
      addTitles();
    }
  }

  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (applicantNameMissing) return;
    const targetTitles = [...new Set(titles.split(",").map((title) => title.trim()).filter(Boolean))];
    if (targetTitles.length < 1 || targetTitles.length > 3) {
      toast({ variant: "destructive", title: "Enter one to three target job titles" });
      return;
    }
    setBusy(true);
    setNameRequired(false);
    setQuota(null);
    try {
      const { data, error } = await supabase.functions.invoke("run-agent", {
        body: {
          resumeId,
          resumeSelectionMode,
          targetTitles,
          location: location.trim(),
          radiusMiles,
          searchMode,
          ...(seniority ? { seniority } : {}),
        },
      });
      const returnedQuota = isRecord(data) ? quotaSnapshot(data.quota) : null;
      setQuota(returnedQuota);
      if (error) throw error;
      if (isRecord(data) && data.code === APPLICANT_NAME_REQUIRED) setNameRequired(true);
      await onComplete();
      const state = isRecord(data) && isRecord(data.state) ? data.state : null;
      const partial = state?.status === "partial";
      const zeroCost = isRecord(data) && data.assistanceMode === "zero_cost_assisted";
      toast({
        title: partial ? "Partial agent results saved" : "Agent run saved",
        description: partial
          ? "Some provider steps were incomplete. Review the saved results and tool history below."
          : zeroCost
            ? "Deterministic matching and template drafts are ready for your review. No external AI inference was used."
            : "Review the results and any suggested drafts below.",
      });
    } catch (error) {
      if (await functionResponseCode(error) === APPLICANT_NAME_REQUIRED) {
        setNameRequired(true);
        return;
      }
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
    <Panel title="Your search mission">
      <p className="text-sm text-muted-foreground">Search and assessment settings start from your profile. Use one résumé or compare your active original versions per job.</p>
      {(applicantNameMissing || nameRequired) && <ApplicantNamePrompt />}
      {zeroCostBetaMode && <p role="note" className="mt-3 rounded-lg border border-primary/15 bg-primary/5 px-3 py-2.5 text-sm leading-5 text-foreground">Assisted mode uses existing job search, deterministic ranking, eligibility checks, and evidence explanations. Drafts use a plain template with only supplied résumé text. Optional external AI suggestions are off; review every result and draft yourself.</p>}
      {!resumes.length ? <EmptyState link="/resumes" action="Add a résumé">Add an original résumé version before starting an agent run.</EmptyState> : (
        <form onSubmit={run} className="space-y-3">
          <details open={quota !== null} className="rounded-xl border border-border bg-background px-3 py-2.5 text-sm">
            <summary className="cursor-pointer font-medium text-foreground">Run limits and account quota</summary>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">Per-run cap: 1 search, 20 jobs, 4 assessments, 3 drafts, 8 tool calls, and 90 seconds. Account quotas are enforced by the server.</p>
            {quota && <p role="status" className="mt-2 text-xs leading-5 text-muted-foreground">
              Last server snapshot at {new Date(quota.observedAt).toLocaleTimeString()}: {quota.remainingMinute === null ? `minute remaining unavailable (limit ${quota.perMinute})` : `${quota.remainingMinute} of ${quota.perMinute} minute`} runs remaining; {quota.remainingDay === null ? `daily remaining unavailable (limit ${quota.perDay})` : `${quota.remainingDay} of ${quota.perDay} daily`} runs remaining.
            </p>}
            {!quota && <p className="mt-2 text-xs text-muted-foreground">Remaining account quota is shown when confirmed by the server; the dashboard does not estimate it.</p>}
          </details>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Target job titles (up to 3)">
              <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-input bg-background px-2 py-1.5">
                {titleTags.map((title, index) => <span key={`${title}-${index}`} className="inline-flex max-w-full items-center gap-1 rounded-full bg-accent px-2 py-1 text-xs font-medium text-primary"><span className="max-w-[220px] break-words">{title}</span><button type="button" aria-label={`Remove ${title}`} onClick={() => setTitles(titleTags.filter((_, tagIndex) => tagIndex !== index).join(", "))} className="rounded-full p-0.5 hover:bg-primary/10"><X className="size-3" /></button></span>)}
                <div className="flex min-w-[145px] flex-1 gap-1">
                  <Input aria-label="Add target job title" maxLength={310} value={titleDraft} onChange={(event) => setTitleDraft(event.target.value)} onKeyDown={handleTitleKeyDown} placeholder="Add a title" className="h-7 min-w-0 border-0 px-1 shadow-none focus-visible:ring-0" />
                  <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={addTitles} disabled={!titleDraft.trim()}>Add</Button>
                </div>
              </div>
              <span className="block text-xs text-muted-foreground">Profile preferences are prefilled. Add or remove titles; one to three unique titles per run.</span>
            </Field>
            <Field label="Location">
              <Input maxLength={200} value={location} onChange={(event) => setLocation(event.target.value)} />
            </Field>
            <Field label="Nearby search radius">
              <select className={selectClass} value={radiusMiles} onChange={(event) => setRadiusMiles(Number(event.target.value) as 10 | 25 | 50)} disabled={searchMode === "remote"}>
                <option value={10}>10 miles</option><option value={25}>25 miles</option><option value={50}>50 miles</option>
              </select>
              <span className="block text-xs leading-5 text-muted-foreground">Straight-line radius from the selected community reference point where coordinates are available. Listings without coordinates are marked with unknown distance for review. Not a driving or transit estimate; your saved commute preference is unchanged.</span>
            </Field>
            <Field label={resumeSelectionMode === "automatic" ? "Starting résumé for comparison" : "Original résumé version"}>
              <select className={selectClass} required value={resumeId} onChange={(event) => setResumeId(event.target.value)}>
                {resumes.map((resume) => <option key={resume.id} value={resume.id}>{resumeLabel(resume)}</option>)}
              </select>
              <span className="block break-words text-xs leading-5 text-muted-foreground">Selected original: {resumes.find((resume) => resume.id === resumeId) ? resumeLabel(resumes.find((resume) => resume.id === resumeId)!) : "Choose a résumé version"}</span>
              {resumeSelectionMode === "automatic" && <span className="block text-xs leading-5 text-muted-foreground">When titles are omitted, this résumé helps infer search titles. Each job is compared against active versions, and the default résumé resolves ties.</span>}
            </Field>
            <Field label="Résumé selection">
              <select className={selectClass} value={resumeSelectionMode} onChange={(event) => setResumeSelectionMode(event.target.value as "manual" | "automatic")}>
                <option value="manual">Use this résumé for every job</option>
                <option value="automatic" disabled={!resumes.length}>Automatically select the best résumé per job</option>
              </select>
              {resumeSelectionMode === "automatic" && <span className="block text-xs leading-5 text-muted-foreground">The server compares the default résumé and up to four other active versions with the same eligibility rules and no extra provider searches.{resumes.length > 5 ? ` You have ${resumes.length} active versions; older versions beyond this limit are not included. Choose a specific résumé in manual mode to target one directly.` : ""}</span>}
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
          <Button type="submit" disabled={busy || !resumeId || applicantNameMissing}>{busy ? "Running…" : "Run agent"}</Button>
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
  const listingInactive = isInactiveHimalayasListing(job.listing);
  const canTransfer = hasDraft && Boolean(job.listing) && !listingInactive;

  async function transfer() {
    if (!job.listing || !job.draft_resume || !job.draft_cover_letter) return;
    setBusy(true);
    try {
      const created = await supabase.rpc("create_application", {
        p_job_id: job.job_id,
        p_resume_id: job.resume_id ?? result.resume_id,
      }).single<Tables<"applications">>();
      if (created.error) throw created.error;

      const saved = await supabase.rpc("save_application_draft", {
        p_id: created.data.id,
        p_revision: created.data.revision,
        p_resume_id: job.resume_id ?? result.resume_id,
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
  if (alreadyTracked) return <p className="mt-3 text-sm">Already in Applications: <Link className="inline-flex min-h-11 items-center text-primary hover:underline" to={`/applications?id=${alreadyTracked.id}`}>open existing application</Link>. Its materials were left unchanged.</p>;
  if (listingInactive) return <p className="mt-3 text-sm text-muted-foreground">This Himalayas listing is no longer active. The saved draft remains in your private agent history and cannot be transferred into a new application.</p>;

  return (
      <div className="mt-3 space-y-2">
      <details className="text-sm">
        <summary className="inline-flex min-h-9 cursor-pointer items-center rounded-md bg-primary px-3 py-2 font-semibold text-primary-foreground">Review drafts</summary>
        <h4 className="mt-3 font-medium">Résumé draft</h4>
        <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{job.draft_resume}</p>
        <h4 className="mt-3 font-medium">Cover letter draft</h4>
        <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{job.draft_cover_letter}</p>
        <div className="mt-3"><CoverLetterPrintButton draft={job.draft_cover_letter} /></div>
        <Button size="sm" variant="outline" className="mt-3" disabled={!canTransfer || busy} onClick={transfer}>
        {busy ? "Copying…" : "Copy draft to Applications"}
        </Button>
        <p className="mt-2 text-xs text-muted-foreground">Transfer is a separate, explicit action. It does not approve or submit anything.</p>
      </details>
    </div>
  );
}

function ResultJobCard({ result, job, application, resumeOptions, compensationPreference, onResumeSelection, onTransferred }: {
  result: NonNullable<AgentResult>;
  job: ResultJob;
  application: Tables<"applications"> | undefined;
  resumeOptions: Resume[];
  compensationPreference?: CompensationPreference | null;
  onResumeSelection: (jobId: string, resumeId: string | null) => Promise<void>;
  onTransferred: () => Promise<unknown>;
}) {
  const listing = job.listing;
  const [selectionBusy, setSelectionBusy] = useState(false);
  if (!listing) return null;
  const hasDraft = Boolean(job.draft_resume && job.draft_cover_letter);
  const eligibilityPenalties = Array.isArray(job.eligibility_penalties)
    ? job.eligibility_penalties.filter((item): item is { requirement: string; points: number } => isRecord(item) && typeof item.requirement === "string" && typeof item.points === "number")
    : [];
  const eligibilityAssessment = isRecord(job.eligibility_assessment) ? job.eligibility_assessment : null;
  const resumeScores: Array<Record<string, unknown>> = Array.isArray(job.resume_scores)
    ? job.resume_scores.slice(0, 5).flatMap((item) => {
      if (!isRecord(item) || typeof item.resumeId !== "string" || item.resumeId.length > 200 || typeof item.resumeLabel !== "string" ||
          item.resumeLabel.length > 200 || typeof item.fitScore !== "number" || !Number.isFinite(item.fitScore) || item.fitScore < 0 || item.fitScore > 100) return [];
      const textList = (value: unknown) => Array.isArray(value)
        ? value.slice(0, 20).filter((entry): entry is string => typeof entry === "string" && entry.length <= 1200) : [];
      const penalties = Array.isArray(item.eligibilityPenalties) ? item.eligibilityPenalties.slice(0, 20).flatMap((penalty) =>
        isRecord(penalty) && typeof penalty.requirement === "string" && penalty.requirement.length <= 500 && typeof penalty.points === "number" &&
        Number.isInteger(penalty.points) && penalty.points >= 0 && penalty.points <= 45
          ? [{ requirement: penalty.requirement, points: penalty.points }] : []) : [];
      return [{
        ...item,
        resumeLabel: item.resumeLabel,
        fitScore: item.fitScore,
        originalFitScore: typeof item.originalFitScore === "number" && Number.isFinite(item.originalFitScore) ? Math.max(0, Math.min(100, item.originalFitScore)) : item.fitScore,
        eligibilityPenalty: typeof item.eligibilityPenalty === "number" && Number.isFinite(item.eligibilityPenalty) ? Math.max(0, Math.min(45, item.eligibilityPenalty)) : 0,
        eligibilityPenalties: penalties,
        recommendation: item.recommendation === "apply" || item.recommendation === "skip" ? item.recommendation : "maybe",
        gaps: textList(item.gaps), uncertainties: textList(item.uncertainties),
        scoringBreakdown: isScoreBreakdown(item.scoringBreakdown) ? item.scoringBreakdown : undefined,
      }];
    })
    : [];
  const orderedResumeScores = [...resumeScores].sort((left, right) =>
    Number(right.fitScore) - Number(left.fitScore) || Number(right.resumeId === job.recommended_resume_id) - Number(left.resumeId === job.recommended_resume_id));
  const recommendedResume = orderedResumeScores.find((score) => score.resumeId === job.recommended_resume_id);
  const selectedForPreparationId = job.currentResumeOverrideId ?? job.currentResumeId ?? job.recommended_resume_id ?? job.resume_id;
  const selectedResumeFromOptions = resumeOptions.find((resume) => resume.id === selectedForPreparationId);
  const selectedResumeScoreLabel = orderedResumeScores.find((score) => score.resumeId === selectedForPreparationId)?.resumeLabel;
  const selectedForPreparationLabel = typeof selectedResumeScoreLabel === "string" ? selectedResumeScoreLabel
    : selectedResumeFromOptions ? resumeLabel(selectedResumeFromOptions) : "Selected active résumé";
  const listingInactive = isInactiveHimalayasListing(listing);
  const compensation = listingInactive ? undefined : compensationForDisplay({
    title: listing.title, description: listing.description, salaryMin: listing.salary_min, salaryMax: listing.salary_max,
    salaryCurrency: listing.salary_currency, salaryPeriod: listing.salary_period,
    providerMetadata: isRecord(listing.provider_metadata) ? listing.provider_metadata : undefined,
  });
  const comparableCompensation = compensation?.items.filter((item) => item.type === "base" || item.type === "total" || item.type === "ote") ?? [];
  const compensationItem = compensation?.conflict || comparableCompensation.length > 1 ? undefined : comparableCompensation[0] ?? compensation?.items[0];
  const compensationPreferenceResult = compareCompensation(compensationItem, compensation?.disclosure, compensationPreference);
  const displayTitle = listingInactive ? job.job_title_snapshot ?? "Listing details removed" : listing.title;
  const displayCompany = listingInactive ? job.company_snapshot ?? "Listing details removed" : listing.company;
  const displayAttribution = listingInactive ? job.source_attribution_snapshot : listing.source_attribution;
  const historicalApplicationUrl = listingInactive ? job.application_url_snapshot : null;
  const eligibilityStatus = eligibilityAssessment && (eligibilityAssessment.status === "eligible" || eligibilityAssessment.status === "incompatible" || eligibilityAssessment.status === "unknown" || eligibilityAssessment.status === "not_required")
    ? eligibilityAssessment.status : undefined;
  const stringList = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length <= 800) : [];
  const displayRecommendation = buildMatchingPresentation({
    recommendation: toFitRecommendation(job.recommendation), eligibilityStatus, evidenceUnavailable: listingInactive,
  }).recommendation;
  return (
    <li className="border-b border-border py-3 first:pt-0 last:border-0">
      <MatchingEvidenceSummary compact input={{
        recommendation: toFitRecommendation(job.recommendation),
        fitScore: typeof job.fit_score === "number" ? job.fit_score : undefined,
        eligibilityStatus,
        conflicts: stringList(eligibilityAssessment?.conflicts),
        unresolved: stringList(eligibilityAssessment?.unresolved),
        uncertainties: job.uncertainties,
        gaps: job.gaps,
        strongestEvidence: !listingInactive && recommendedResume && isScoreBreakdown(recommendedResume.scoringBreakdown)
          ? recommendedResume.scoringBreakdown.evidence.strongest.map((item) => ({ qualification: item.qualification, evidence: item.evidence, source: item.source })) : [],
        preferredQualifications: [],
        matchingReasons: job.reasons,
        recommendedResumeLabel: !listingInactive && recommendedResume ? String(recommendedResume.resumeLabel) : undefined,
        selectedResumeLabel: !listingInactive && selectedForPreparationId ? selectedForPreparationLabel : undefined,
        resumeReason: !listingInactive && recommendedResume && Array.isArray(recommendedResume.reasons) ? recommendedResume.reasons.filter((item): item is string => typeof item === "string").slice(0, 2).join("; ") : undefined,
        compensationSummary: compensation && !listingInactive
          ? `${compensation.items.length ? formatCompensationItem(compensation.items[0]) : compensation.disclosure === "unpaid" ? "Unpaid position" : compensation.disclosure === "undisclosed" ? "Compensation not disclosed" : "Compensation unavailable"}${compensation.conflict ? " · provider and description amounts differ; provider amount remains authoritative" : ""}${compensationPreferenceResult ? ` · preference: ${compensationPreferenceResult}${usesHourlyAnnualization(compensationItem, compensationPreferenceResult) ? " (40 hours/week × 52 weeks/year assumption)" : ""}` : ""}`
          : undefined,
        evidenceUnavailable: listingInactive,
      }} />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="font-medium">{displayTitle} · {displayCompany}</h4>
          <p className="text-sm text-muted-foreground">{listingInactive ? "Provider listing expired or closed" : listing.location}</p>
          {displayAttribution && <p className="mt-1 text-xs text-muted-foreground">Source · {displayAttribution}{listingInactive ? " · historical" : ""}</p>}
          {!listingInactive && !!recommendedResume && <p className="mt-1 break-words text-xs text-primary"><span className="font-semibold">Recommended résumé · </span>{String(recommendedResume.resumeLabel)}</p>}
          {!listingInactive && selectedForPreparationId && <p className="mt-0.5 break-words text-xs text-slate-600"><span className="font-semibold">Selected for preparation · </span>{selectedForPreparationLabel}</p>}
        </div>
        {listingInactive ? <p className="text-xs text-muted-foreground">Historical record · listing-based matching details removed</p>
          : <div className="flex items-center gap-2"><EstimatedFitIndicator score={job.fit_score} recommendation={displayRecommendation ?? toFitRecommendation(job.recommendation)} className="size-10" /><span className="text-right text-xs text-muted-foreground"><span className="block font-medium text-foreground">{eligibilityAssessment && typeof eligibilityAssessment.status === "string" ? "Eligibility-adjusted fit" : "Stored fit · eligibility not assessed"} · {job.fit_score}/100</span>{recommendationLabel[displayRecommendation ?? toFitRecommendation(job.recommendation)]}</span></div>}
      </div>
      {!listingInactive && <details className="mt-2 text-xs text-muted-foreground"><summary className="min-h-9 cursor-pointer py-2 font-medium text-primary">Score and eligibility details</summary>{eligibilityAssessment && typeof eligibilityAssessment.status === "string" && <p>Original matching score · {job.original_fit_score}/100</p>}<p>Recommendation · {recommendationLabel[displayRecommendation ?? toFitRecommendation(job.recommendation)]}</p><p>Mandatory eligibility · {eligibilityAssessment && typeof eligibilityAssessment.status === "string" ? eligibilityAssessment.status : "not assessed"}</p>{eligibilityPenalties.map((item, index) => <p key={`${item.requirement}-${index}`}>−{item.points} points · {item.requirement} is unconfirmed</p>)}</details>}
      {!listingInactive && recommendedResume && isScoreBreakdown(recommendedResume.scoringBreakdown) && recommendedResume.scoringBreakdown.recommendation === displayRecommendation && <ScoreExplanation
        breakdown={recommendedResume.scoringBreakdown}
        compact
        gaps={Array.isArray(recommendedResume.gaps) ? recommendedResume.gaps.filter((item): item is string => typeof item === "string") : []}
        uncertainties={Array.isArray(recommendedResume.uncertainties) ? recommendedResume.uncertainties.filter((item): item is string => typeof item === "string") : []}
      />}
      {!listingInactive && !!resumeScores.length && <details className="mt-2 rounded-lg border border-blue-200 bg-blue-50/60 p-3 text-sm">
        <summary className="min-h-9 cursor-pointer font-semibold text-primary">{hasDraft ? "Résumé comparison · recommended version used for this draft" : "Résumé comparison"}</summary>
        <div className="mt-2 space-y-2">{orderedResumeScores.map((score) => <div key={String(score.resumeId)} className="rounded-md border border-blue-100 bg-white p-2">
          <p className="font-medium">{String(score.resumeLabel)} · {String(score.fitScore)}/100{score.resumeId === job.resume_id ? " · used for this run" : ""}</p>
          <p className="text-xs text-muted-foreground">{recommendationLabel[buildMatchingPresentation({ recommendation: toFitRecommendation(score.recommendation), eligibilityStatus }).recommendation ?? toFitRecommendation(score.recommendation)]} recommendation.{hasDraft && " Switching a résumé for future preparation does not rewrite this saved draft."}</p>
          <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] font-medium">
            {score.resumeId === job.recommended_resume_id && <span className="rounded-full bg-blue-50 px-2 py-0.5 text-primary">Recommended</span>}
            {score.resumeId === selectedForPreparationId && <span role="status" className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-800">Selected for preparation</span>}
          </div>
          {displayRecommendation !== "skip" && score.resumeId !== selectedForPreparationId && resumeOptions.some((resume) => resume.id === score.resumeId && !resume.archived_at && !resume.deletion_pending_at) && <Button type="button" size="sm" variant="outline" className="mt-2" disabled={selectionBusy} onClick={async () => { setSelectionBusy(true); try { await onResumeSelection(job.job_id, String(score.resumeId)); } finally { setSelectionBusy(false); } }}>Use for future preparation</Button>}
          {job.currentResumeOverrideId === score.resumeId && <Button type="button" size="sm" variant="ghost" className="ml-2 mt-2" disabled={selectionBusy} onClick={async () => { setSelectionBusy(true); try { await onResumeSelection(job.job_id, null); } finally { setSelectionBusy(false); } }}>Restore recommended</Button>}
        </div>)}</div>
      </details>}
      {listingInactive ? isValidListingUrl(historicalApplicationUrl) && <a className="mt-2 inline-flex min-h-9 items-center text-sm font-medium text-primary hover:underline" href={historicalApplicationUrl!} target="_blank" rel="noopener noreferrer">Historical application link · Himalayas</a>
        : isValidListingUrl(listing.url) && <a className="mt-2 inline-flex min-h-9 items-center text-sm font-medium text-primary hover:underline" href={listing.url} target="_blank" rel="noopener noreferrer">View job listing</a>}
      {!listingInactive && <details className="mt-2 rounded-lg border border-border px-3 py-1">
        <summary className="min-h-9 cursor-pointer content-center text-sm font-medium text-primary">Additional matching evidence</summary>
        <div className="mt-2 space-y-2 text-sm">
        <section><h5 className="flex items-center gap-1.5 font-medium"><CheckCircle2 className="size-4 text-emerald-700" />Matching qualifications</h5><ul className="mt-1 space-y-1 pl-5 text-muted-foreground">{job.reasons.map((reason, index) => <li key={`${index}-${reason}`}>{reason}</li>)}</ul></section>
        <section><h5 className="flex items-center gap-1.5 font-medium"><CircleAlert className="size-4 text-amber-700" />Qualification gaps</h5><ul className="mt-1 space-y-1 pl-5 text-muted-foreground">{job.gaps.length ? job.gaps.map((gap, index) => <li key={`${index}-${gap}`}>{gap}</li>) : <li>No gaps identified in available details.</li>}</ul></section>
        <section><h5 className="flex items-center gap-1.5 font-medium"><CircleHelp className="size-4 text-slate-500" />Unconfirmed requirements</h5><ul className="mt-1 space-y-1 pl-5 text-muted-foreground">{job.uncertainties.length ? job.uncertainties.map((item, index) => <li key={`${index}-${item}`}>{item}</li>) : <li>None recorded.</li>}</ul></section>
        </div>
      </details>}
      {!listingInactive && <p className="mt-2 text-xs text-muted-foreground">Estimated fit is a heuristic score based on résumé evidence and listing details, not a probability of getting hired.</p>}
          {hasDraft && job.resume_id && <p className="mt-2 text-xs text-muted-foreground">Draft prepared with the résumé version selected for this job. Transferring this draft will keep that résumé version bound to the new application.</p>}
          {!listingInactive && job.assessment && <details className="mt-3 text-sm"><summary className="cursor-pointer font-medium text-primary">AI assessment · {job.verdict ?? "Review"}</summary><p className="mt-2 leading-6 text-muted-foreground">{job.assessment}</p></details>}
      <TransferDraft result={result} job={job} alreadyTracked={application} onTransferred={onTransferred} />
    </li>
  );
}

function isValidListingUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function AgentHistory({ results, applications, resumeOptions = [], compensationPreference, onResumeSelection = async () => {}, onTransferred, onRefresh }: {
  results: NonNullable<AgentResult>[];
  applications: Tables<"applications">[];
  resumeOptions?: Resume[];
  compensationPreference?: CompensationPreference | null;
  onResumeSelection?: (jobId: string, resumeId: string | null) => Promise<void>;
  onTransferred: () => Promise<unknown>;
  onRefresh: () => Promise<unknown>;
}) {
  const [latest, ...older] = results;
  const renderResult = (result: NonNullable<AgentResult>, isLatest: boolean) => (
    <li key={result.run_id}>
      <Panel title={`${isLatest ? "Latest recommendations" : resultStatus[result.status] ?? result.status} · ${new Date(result.created_at).toLocaleString()}`}>
        <p className="text-sm text-muted-foreground">Original résumé version · {result.jobs.length} evaluated jobs · {resultStatus[result.status] ?? result.status}</p>
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Execution details</summary>
          {isRecord(result.usage) && <p className="mt-2 text-xs text-muted-foreground">Tool calls: {typeof result.usage.toolCalls === "number" ? result.usage.toolCalls : 0} · Searches: {typeof result.usage.searches === "number" ? result.usage.searches : 0} · Assessments: {typeof result.usage.assessments === "number" ? result.usage.assessments : 0} · Drafts: {typeof result.usage.drafts === "number" ? result.usage.drafts : 0}</p>}
          {Array.isArray(result.events) && result.events.length > 0 && <ol className="mt-2 space-y-1 text-muted-foreground">{result.events.map((event, index) => isRecord(event) && typeof event.message === "string" ? <li key={`${index}-${event.timestamp ?? "event"}`}>{typeof event.tool === "string" ? `${event.tool}: ` : ""}{event.message}</li> : null)}</ol>}
        </details>
        {result.jobs.length ? <ol className="divide-y divide-border">{result.jobs.map((job) => <ResultJobCard key={`${result.run_id}-${job.job_id}`} result={result} job={job} application={applications.find((item) => item.job_id === job.job_id)} resumeOptions={resumeOptions} compensationPreference={compensationPreference} onResumeSelection={onResumeSelection} onTransferred={onTransferred} />)}</ol> : <p className="text-sm text-muted-foreground">This run did not return jobs. Its status and tool history are saved.</p>}
      </Panel>
    </li>
  );
  return (
    <div className="space-y-3">
      <div className="flex justify-end"><Button type="button" size="sm" variant="outline" onClick={() => void onRefresh()}>Refresh history</Button></div>
      {!latest ? <EmptyState link="/find" action="Find Jobs">Your saved agent runs, assessments, and suggested drafts will appear here.</EmptyState> : <ol className="space-y-3">
        {renderResult(latest, true)}
        {older.length > 0 && <li><details><summary className="cursor-pointer rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium">Previous executions ({older.length})</summary><ol className="mt-3 space-y-3">{older.map((result) => renderResult(result, false))}</ol></details></li>}
      </ol>}
    </div>
  );
}
