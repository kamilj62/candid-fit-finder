import { useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronUp,
  MapPin,
  DollarSign,
  ExternalLink,
  CheckCircle2,
  CircleAlert,
  CircleHelp,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { EstimatedFitIndicator } from "@/components/EstimatedFitIndicator";
import TailoredApplication from "@/components/TailoredApplication";
import type { Tables } from "@/integrations/supabase/types";
import type { ScoreBreakdown } from "../../supabase/functions/search-jobs/fit.ts";
import { isScoreBreakdown } from "@/lib/scoring-breakdown";
import { compareCompensation, compensationForDisplay, formatCompensationItem, usesHourlyAnnualization, type CompensationDetails, type CompensationPreference } from "@/lib/compensation";
import { MatchingEvidenceSummary } from "@/components/MatchingEvidenceSummary";
import { buildMatchingPresentation } from "@/lib/matching-presentation";
export type JobScoreBreakdown = ScoreBreakdown;

function scoreRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function scoreNumber(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function scoreStrings(value: unknown, maximumItems: number, maximumLength: number): value is string[] {
  return Array.isArray(value) && value.length <= maximumItems && value.every((item) => typeof item === "string" && item.length <= maximumLength);
}

function readScoreStrings(value: unknown, maximumItems: number, maximumLength: number): string[] | undefined {
  return scoreStrings(value, maximumItems, maximumLength) ? value : undefined;
}

function safeEligibilityAssessment(value: unknown): Job["eligibilityAssessment"] | undefined {
  if (!scoreRecord(value) || !["eligible", "incompatible", "unknown", "not_required"].includes(String(value.status)) ||
      !Array.isArray(value.checks) || value.checks.length > 30) return undefined;
  const conflicts = readScoreStrings(value.conflicts, 30, 500);
  const unresolved = readScoreStrings(value.unresolved, 30, 500);
  if (!conflicts || !unresolved) return undefined;
  const checks = value.checks.flatMap((check) => {
    if (!scoreRecord(check)) return [];
    const evidence = readScoreStrings(check.evidence, 20, 500);
    const alternatives = check.alternatives === undefined ? undefined : readScoreStrings(check.alternatives, 20, 300);
    if (!scoreRecord(check) || typeof check.kind !== "string" || check.kind.length > 80 || typeof check.status !== "string" || check.status.length > 80 ||
        typeof check.requirement !== "string" || check.requirement.length > 500 || !evidence ||
        (check.alternatives !== undefined && !alternatives) ||
        (check.reasonCode !== undefined && (typeof check.reasonCode !== "string" || check.reasonCode.length > 100)) ||
        (check.explanation !== undefined && (typeof check.explanation !== "string" || check.explanation.length > 600))) return [];
    return [{ kind: check.kind, status: check.status, requirement: check.requirement, evidence,
      ...(alternatives ? { alternatives } : {}),
      ...(typeof check.reasonCode === "string" ? { reasonCode: check.reasonCode } : {}),
      ...(typeof check.explanation === "string" ? { explanation: check.explanation } : {}) }];
  });
  if (checks.length !== value.checks.length) return undefined;
  return { status: value.status as NonNullable<Job["eligibilityAssessment"]>["status"], checks,
    conflicts, unresolved };
}

function safeResumeScores(value: unknown): NonNullable<Job["resumeScores"]> {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 5).flatMap((item) => {
    if (!scoreRecord(item) || typeof item.resumeId !== "string" || item.resumeId.length > 200 || typeof item.resumeLabel !== "string" ||
        item.resumeLabel.length > 200 || typeof item.resumeCategory !== "string" || item.resumeCategory.length > 200 || (item.isDefault !== undefined && typeof item.isDefault !== "boolean") ||
        !scoreNumber(item.fitScore, 0, 100) || !scoreNumber(item.originalFitScore, 0, 100) || !scoreNumber(item.eligibilityPenalty, 0, 45) ||
        (item.recommendation !== "apply" && item.recommendation !== "maybe" && item.recommendation !== "skip")) return [];
    const penalties = Array.isArray(item.eligibilityPenalties) ? item.eligibilityPenalties.slice(0, 20).flatMap((penalty) =>
      scoreRecord(penalty) && typeof penalty.requirement === "string" && penalty.requirement.length <= 500 && scoreNumber(penalty.points, 0, 45)
        ? [{ requirement: penalty.requirement, points: penalty.points }] : []) : [];
    const boundedStrings = (candidate: unknown) => Array.isArray(candidate)
      ? candidate.slice(0, 20).filter((entry): entry is string => typeof entry === "string" && entry.length <= 1200) : [];
    return [{
      resumeId: item.resumeId, resumeLabel: item.resumeLabel, resumeCategory: item.resumeCategory, isDefault: item.isDefault === true,
      fitScore: item.fitScore, originalFitScore: item.originalFitScore, eligibilityPenalty: item.eligibilityPenalty,
      eligibilityPenalties: penalties, recommendation: item.recommendation,
      ...(safeEligibilityAssessment(item.eligibilityAssessment) ? { eligibilityAssessment: safeEligibilityAssessment(item.eligibilityAssessment) } : {}),
      reasons: boundedStrings(item.reasons), gaps: boundedStrings(item.gaps), uncertainties: boundedStrings(item.uncertainties),
      scoringBreakdown: isScoreBreakdown(item.scoringBreakdown) ? item.scoringBreakdown : undefined,
    }];
  });
}

export interface Job {
  id?: string;
  externalId?: string;
  workplace?: string;
  locationDistanceStatus?: "verified" | "unknown";
  nearestDutyStation?: string;
  nearestDutyStationMiles?: number;
  dutyStations?: Array<{ name?: string; coordinates?: { latitude: number; longitude: number } }>;
  status?: "discovered" | "saved" | "dismissed";
  resumeId?: string;
  recommendedResumeId?: string;
  resumeOverrideId?: string;
  resumeSelectionMode?: "manual" | "automatic";
  resumeSelectionReason?: string;
  resumeScores?: Array<{
    resumeId: string; resumeLabel: string; resumeCategory: string; isDefault?: boolean;
    fitScore: number; originalFitScore: number; eligibilityPenalty: number;
    eligibilityPenalties: Array<{ requirement: string; points: number }>;
    eligibilityAssessment?: Job["eligibilityAssessment"];
    scoringBreakdown?: ScoreBreakdown;
    recommendation: "apply" | "maybe" | "skip"; reasons: string[]; gaps: string[]; uncertainties: string[];
  }>;
  uncertainties?: string[];
  descriptionIncomplete?: boolean;
  descriptionTruncated?: boolean;
  descriptionCompleteness?: "full" | "excerpt" | "unknown";
  sourceAttribution?: string;
  sourceUrl?: string | null;
  applicationUrl?: string | null;
  salaryCurrency?: string | null;
  salaryPeriod?: string | null;
  salaryRanges?: Array<{ minimum: number | null; maximum: number | null; currency: string | null; period: string | null }>;
  compensationDetails?: CompensationDetails;
  expiresAt?: string | null;
  seniority?: string | null;
  employmentType?: string | null;
  geographicEligibility?: string | null;
  providerMetadata?: Record<string, unknown>;
  requiredSkills?: string[];
  preferredSkills?: string[];
  bonusSkills?: string[];
  technologyContext?: string[];
  capabilityMatches?: string[];
  capabilityEvidenceMissing?: string[];
  bonusQualificationMatches?: string[];
  bonusCapabilityMatches?: string[];
  candidateSkillEvidence?: Array<{ skill: string; evidence: string; status: "supported" | "explicitly_absent"; source?: "resume" | "profile" }>;
  candidateCapabilityEvidence?: Array<{ id: string; label: string; evidence: string; source?: "resume" | "profile" }>;
  qualificationEvidenceAssessments?: Array<{ section: "required" | "preferred" | "ambiguous" | "bonus"; qualification: string; status: "matched" | "missing_evidence" | "confirmed_gap" | "unresolved"; candidateEvidence: Array<string | { source: "resume" | "profile"; evidence: string }> }>;
  eligibilityAssessment?: { status: "eligible" | "incompatible" | "unknown" | "not_required"; checks: Array<{ kind: string; status: string; requirement: string; evidence: string[]; alternatives?: string[]; reasonCode?: string; explanation?: string }>; conflicts: string[]; unresolved: string[] };
  scoringBreakdown?: ScoreBreakdown;
  originalFitScore?: number;
  eligibilityPenalty?: number;
  eligibilityPenalties?: Array<{ requirement: string; points: number }>;
  candidateEvidenceCompleteness?: { status: "assessed"; sourceCharacters: number; recognizedSkillCount: number; recognizedCapabilityCount: number; requiredWithoutEvidenceCount: number; confirmedSkillGapCount: number };
  requirementExtractionCompleteness?: { status: "complete" | "partial" | "limited"; mandatorySignals: number; unresolvedSignals: number; descriptionComplete: boolean; unresolvedMandatoryStatements: number };
  evidenceCompleteness?: { status: "complete" | "partial" | "limited"; mandatorySignals: number; unresolvedSignals: number };
  workplaceAssessment?: { conflict: boolean; remoteEligibility?: "confirmed" | "unverified" | "not_indicated"; nearbyEligibility?: "verified" | "unknown" | "not_requested"; descriptionWorkplace: string };
  experienceAssessment?: { requirements?: Array<{ years: number; maximumYears: number | null; plus: boolean; section: string; scope: string }> };
  title: string;
  company: string;
  location: string;
  description?: string;
  url?: string | null;
  source?: string;
  postedDate?: string | null;
  category?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  compensationPreference?: CompensationPreference | null;
  score?: number;
  fitScore: number;
  reasons: string[];
  gaps: string[];
  recommendation: "apply" | "maybe" | "skip";
}

const getRecommendationLabel = (recommendation: Job["recommendation"]) => {
  if (recommendation === "apply") return "Apply";
  if (recommendation === "maybe") return "Review";
  return "Skip";
};

const getRecommendationClasses = (recommendation: Job["recommendation"]) => {
  if (recommendation === "apply") {
    return "bg-emerald-50 text-emerald-700 border-emerald-100";
  }
  if (recommendation === "maybe") {
    return "bg-amber-50 text-amber-700 border-amber-100";
  }
  return "bg-rose-50 text-rose-700 border-rose-100";
};

const getFitLabel = (score: number) => {
  if (score >= 85) return "Strong Fit";
  if (score >= 70) return "Good Fit";
  return "Stretch";
};

const formatSalary = (salaryMin?: number | null, salaryMax?: number | null, currency?: string | null, period?: string | null) => {
  const fmt = (value: number) =>
    currency && /^[A-Z]{3}$/.test(currency)
      ? new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(value)
      : new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);

  const suffix = `${currency ? "" : " · currency not specified"}${period ? ` · ${period}` : " · pay period not specified"}`;
  if (salaryMin !== null && salaryMin !== undefined && salaryMax !== null && salaryMax !== undefined) return `${fmt(salaryMin)} - ${fmt(salaryMax)}${suffix}`;
  if (salaryMin !== null && salaryMin !== undefined) return `${fmt(salaryMin)}+${suffix}`;
  if (salaryMax !== null && salaryMax !== undefined) return `Up to ${fmt(salaryMax)}${suffix}`;
  return "N/A";
};

export function ScoreExplanation({
  breakdown,
  compact = false,
  gaps = [],
  uncertainties = [],
}: {
  breakdown: ScoreBreakdown;
  compact?: boolean;
  gaps?: string[];
  uncertainties?: string[];
}) {
  if (!isScoreBreakdown(breakdown)) {
    return <p className="text-xs text-muted-foreground">Detailed score components are unavailable for this result.</p>;
  }
  const { components, evidence } = breakdown;
  const entries = [
    ["Title relevance", components.titleRelevance.points, components.titleRelevance.maximum],
    ["Required skill and capability coverage", components.mandatoryCoverage.points, components.mandatoryCoverage.maximum],
    ["Skill evidence breadth", components.skillEvidenceBreadth.points, components.skillEvidenceBreadth.maximum],
    ["Preferred qualifications", components.preferredQualifications.points, components.preferredQualifications.maximum],
    ["Seniority alignment", components.seniorityAlignment.points, components.seniorityAlignment.maximum],
    ["Workplace alignment", components.workplaceAlignment.points, components.workplaceAlignment.maximum],
    ["Bonus qualifications", components.bonusQualifications.points, components.bonusQualifications.maximum],
  ] as const;
  const statusLabel = breakdown.recommendation === "apply" ? "Apply" : breakdown.recommendation === "skip" ? "Skip" : "Review";
  return <details className={cn("rounded-lg border border-border bg-white p-3 text-xs", compact && "mt-2")}>
    <summary className="min-h-9 cursor-pointer content-center font-semibold text-primary">{compact ? "Score details" : "How this score was calculated"}</summary>
    <div className="mt-2 space-y-2 leading-5 text-muted-foreground">
      <p><span className="font-medium text-foreground">Raw overall matching points · {breakdown.rawScore.toFixed(1)}</span> before the existing score cap; this includes title, qualification, seniority, and workplace terms.</p>
      {breakdown.scoreCap.applied
        ? <p><span className="font-medium text-amber-900">Cap · {breakdown.scoreCap.value}/100</span> removed {breakdown.scoreCap.pointsRemoved.toFixed(1)} points because {breakdown.scoreCap.reason}</p>
        : <p>Cap · no score cap reduced this result.</p>}
      <dl className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
        {entries.map(([label, points, maximum]) => <div key={label} className="flex justify-between gap-2 border-b border-slate-100 py-1">
          <dt>{label}</dt><dd className="shrink-0 font-medium text-foreground">{points.toFixed(1)} / {maximum}</dd>
        </div>)}
      </dl>
      <p>Required evidence · {evidence.matchedRequiredSkills}/{evidence.totalRequiredSkills} skill groups and {evidence.matchedRequiredCapabilities}/{evidence.totalRequiredCapabilities} capability groups matched.</p>
      {breakdown.eligibilityPenalty > 0 && <p className="font-medium text-amber-900">Mandatory eligibility adjustment · −{breakdown.eligibilityPenalty} points: {breakdown.eligibilityPenalties.map((item) => item.requirement).join("; ")}</p>}
      <p><span className="font-medium text-foreground">Final adjusted score · {breakdown.finalAdjustedScore}/100 · {statusLabel}</span></p>
      <ul className="list-disc space-y-0.5 pl-4">{breakdown.recommendationReasons.map((reason, index) => <li key={`${index}-${reason}`}>{reason}</li>)}</ul>
      {!!evidence.strongest.length && <div><p className="font-medium text-foreground">Strongest demonstrated qualifications</p><ul className="mt-1 space-y-1">{evidence.strongest.slice(0, compact ? 2 : 4).map((item, index) => <li key={`${item.qualification}-${item.source}-${index}`}><span className="font-medium text-foreground">{item.qualification}</span> · {item.source === "profile" ? "confirmed profile" : "selected résumé"}<span className="block break-words">“{item.evidence}”</span></li>)}</ul></div>}
      {!!gaps.length && <div><p className="font-medium text-foreground">Important gaps</p><ul className="list-disc pl-4">{gaps.slice(0, 4).map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div>}
      {!!uncertainties.length && <div><p className="font-medium text-foreground">Unconfirmed requirements</p><ul className="list-disc pl-4">{uncertainties.slice(0, 4).map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div>}
    </div>
  </details>;
}

const getJobLink = (job: Job) => {
  const destination = job.applicationUrl ?? job.url;
  if (!destination) return "";

  try {
    const { protocol } = new URL(destination);
    return protocol === "https:" || protocol === "http:" ? destination : "";
  } catch {
    return "";
  }

};

const getJobLinkLabel = (url: string, source?: string) => {
  if (!url) return "Link unavailable";
  if (source?.toLowerCase() === "himalayas") return "Apply via Himalayas";
  if (source?.toLowerCase() === "usajobs") return "Apply via USAJOBS";

  try {
    const hostname = new URL(url).hostname.toLowerCase();
    if (hostname.includes("indeed.")) return "Open on Indeed";
    if (hostname.includes("adzuna.")) return "Open on Adzuna";
    if (hostname === "jobicy.com" || hostname.endsWith(".jobicy.com")) return "View on Jobicy";
    if (hostname === "himalayas.app" || hostname.endsWith(".himalayas.app")) return "Apply on Himalayas";
    if (hostname.includes("linkedin.")) return "Open on LinkedIn";
    if (hostname.includes("greenhouse.")) return "Open on Greenhouse";
    if (hostname.includes("lever.")) return "Open on Lever";
    return "Open Job Posting";
  } catch {
    return "Open Job Posting";
  }
};

const JobCard = ({
  job,
  rank,
  resume,
  resumeId,
  actions,
  resumeOptions,
  compensationPreference,
  onResumeSelection,
}: {
  job: Job;
  rank: number;
  resume?: string;
  resumeId?: string;
  actions?: ReactNode;
  resumeOptions?: Tables<"resumes">[];
  compensationPreference?: CompensationPreference | null;
  onResumeSelection?: (job: Job, resumeId: string | null) => Promise<void>;
}) => {
  const [expanded, setExpanded] = useState(false);
  const [selectionBusy, setSelectionBusy] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const jobLink = getJobLink(job);
  const linkLabel = getJobLinkLabel(jobLink, job.source ?? job.sourceAttribution);
  const salaryText = formatSalary(job.salaryMin, job.salaryMax, job.salaryCurrency, job.salaryPeriod);
  const salaryRangeTexts = job.salaryRanges?.map((range) => formatSalary(range.minimum, range.maximum, range.currency, range.period))
    .filter((value) => value !== "N/A") ?? [];
  const cachedCompensation = job.compensationDetails ?? job.providerMetadata?.compensationDetails;
  const compensationDetails = cachedCompensation !== undefined || job.description ? compensationForDisplay({
    title: job.title, description: job.description ?? "", salaryMin: job.salaryMin ?? null, salaryMax: job.salaryMax ?? null,
    salaryCurrency: job.salaryCurrency, salaryPeriod: job.salaryPeriod, salaryRanges: job.salaryRanges,
    descriptionCompleteness: job.descriptionCompleteness, descriptionTruncated: job.descriptionTruncated, providerMetadata: job.providerMetadata,
  }, cachedCompensation) : undefined;
  const compensationItems = compensationDetails?.items ?? [];
  const comparableItems = compensationItems.filter((item) => item.type === "base" || item.type === "total" || item.type === "ote");
  const primaryCompensation = compensationDetails?.conflict || comparableItems.length > 1 ? undefined : comparableItems[0] ?? compensationItems[0];
  const compensationPreferenceResult = compareCompensation(primaryCompensation, compensationDetails?.disclosure, compensationPreference);
  const federal = job.providerMetadata?.provider === "usajobs" ? job.providerMetadata : null;
  const effectiveResumeId = job.resumeId ?? resumeId;
  const resumeScores = safeResumeScores(job.resumeScores);
  const eligibilityAssessment = safeEligibilityAssessment(job.eligibilityAssessment);
  const scoringBreakdown = isScoreBreakdown(job.scoringBreakdown) ? job.scoringBreakdown : undefined;
  const effectiveResume = job.resumeId
    ? resumeOptions?.find((item) => item.id === job.resumeId)?.resume_text
    : resume;
  const effectiveResumeLabel = resumeScores.find((score) => score.resumeId === effectiveResumeId)?.resumeLabel ??
    resumeOptions?.find((item) => item.id === effectiveResumeId)?.label ?? "the selected résumé";
  const activeResumeOptions = resumeOptions?.filter((item) => !item.archived_at && !item.deletion_pending_at && item.resume_text.trim()) ?? [];
  const recommendedResumeScore = resumeScores.find((score) => score.resumeId === job.recommendedResumeId) ?? resumeScores[0];
  const orderedResumeScores = [...resumeScores].sort((left, right) =>
    right.fitScore - left.fitScore || Number(right.resumeId === job.recommendedResumeId) - Number(left.resumeId === job.recommendedResumeId));
  const selectedForPreparationId = job.resumeOverrideId ?? job.recommendedResumeId ?? job.resumeId ?? resumeId;
  const safeSourceUrl = (() => {
    try {
      if (!job.sourceUrl) return null;
      const url = new URL(job.sourceUrl);
      return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
    } catch { return null; }
  })();
  const providerName = String(job.providerMetadata?.provider ?? job.source ?? "").toLowerCase();
  const expiryTime = job.expiresAt ? Date.parse(job.expiresAt) : Number.NaN;
  const providerEvidenceUnavailable = providerName === "himalayas" && (
    Boolean(job.providerMetadata?.provider_redacted_at ?? job.providerMetadata?.providerRedactedAt ?? job.providerMetadata?.provider_closed_at ?? job.providerMetadata?.providerClosedAt) ||
    !Number.isFinite(expiryTime) || expiryTime <= Date.now()
  );
  const matchingPresentation = buildMatchingPresentation({
    recommendation: job.recommendation,
    fitScore: job.fitScore,
    eligibilityStatus: eligibilityAssessment?.status,
    conflicts: eligibilityAssessment?.conflicts,
    unresolved: eligibilityAssessment?.unresolved,
    uncertainties: job.uncertainties,
    gaps: job.gaps,
    strongestEvidence: scoringBreakdown?.evidence.strongest.map((item) => ({ qualification: item.qualification, evidence: item.evidence, source: item.source })),
    preferredQualifications: job.preferredSkills,
    matchingReasons: job.reasons,
    recommendedResumeLabel: job.resumeSelectionMode === "automatic" ? recommendedResumeScore?.resumeLabel : undefined,
    selectedResumeLabel: effectiveResumeId ? effectiveResumeLabel : undefined,
    resumeReason: job.resumeSelectionReason,
    compensationSummary: compensationDetails
      ? `${compensationItems.length ? formatCompensationItem(compensationItems[0]) : compensationDetails.disclosure === "unpaid" ? "Unpaid position" : compensationDetails.disclosure === "undisclosed" ? "Compensation not disclosed" : "Compensation unavailable"}${compensationDetails.conflict ? " · provider and description amounts differ; provider amount remains authoritative" : ""}${compensationPreferenceResult ? ` · preference: ${compensationPreferenceResult}${usesHourlyAnnualization(primaryCompensation, compensationPreferenceResult) ? " (40 hours/week × 52 weeks/year assumption)" : ""}` : ""}`
      : undefined,
    evidenceUnavailable: providerEvidenceUnavailable,
  });
  const displayRecommendation = matchingPresentation.recommendation ?? job.recommendation;

  return (
    <article className="overflow-hidden rounded-2xl border border-border bg-card shadow-[0_2px_12px_-8px_rgba(15,23,42,0.2)] transition-shadow hover:shadow-[0_8px_24px_-16px_rgba(15,23,42,0.28)]">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-start gap-3 px-4 py-4 text-left sm:gap-4 sm:px-5 sm:py-5"
      >
        {providerEvidenceUnavailable
          ? <span className="shrink-0 rounded-full border px-2 py-1 text-xs font-semibold">Historical listing</span>
          : <EstimatedFitIndicator score={job.fitScore} recommendation={displayRecommendation} />}

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">#{rank}</span>
            <h3 className="truncate text-base font-semibold tracking-tight text-foreground">
              {providerEvidenceUnavailable ? "Listing expired or closed" : job.title}
            </h3>
          </div>

          <p className="mt-0.5 break-words text-sm text-muted-foreground">{providerEvidenceUnavailable ? "Listing details removed" : job.company}</p>

          {!providerEvidenceUnavailable && job.resumeSelectionMode === "automatic" && job.recommendedResumeId && <div className="mt-1.5 space-y-0.5 text-xs">
            <p className="break-words text-primary"><span className="font-semibold">Recommended résumé · </span>{recommendedResumeScore?.resumeLabel ?? "Recommended active résumé"}</p>
            {job.resumeOverrideId && <p className="break-words text-slate-600"><span className="font-semibold">Selected for preparation · </span>{effectiveResumeLabel}</p>}
          </div>}

          {!providerEvidenceUnavailable && <div className="mt-1">
            <span
              className={cn(
                "inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold",
                getRecommendationClasses(displayRecommendation)
              )}
            >
              {getRecommendationLabel(displayRecommendation)}
            </span>
          </div>}

          {!providerEvidenceUnavailable && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
            {!providerEvidenceUnavailable && <span className="flex items-center gap-1">
              <MapPin className="h-3 w-3" />
              {job.location}
            </span>}
            {job.locationDistanceStatus === "verified" && <span>Nearest verified duty station{job.nearestDutyStation ? ` · ${job.nearestDutyStation}` : ""}{job.nearestDutyStationMiles !== undefined ? ` · ${job.nearestDutyStationMiles} mi straight-line distance` : ""} · not a commute estimate</span>}
            {job.locationDistanceStatus === "unknown" && <span className="font-medium text-amber-800">Distance unknown · verify listing location</span>}
            {job.workplace && job.workplace !== "unknown" && (
              <span className="capitalize">{job.workplace === "onsite" ? "On-site" : job.workplace}</span>
            )}
            {job.seniority && <span>{job.seniority}</span>}
            {job.employmentType && <span>{job.employmentType}</span>}
            {job.geographicEligibility && <span>Geographic restriction · {job.geographicEligibility}</span>}
            {job.providerMetadata?.provider === "usajobs" && typeof job.providerMetadata.workplaceArrangement === "string" && job.providerMetadata.workplaceArrangement === "telework" && <span>Telework eligible · onsite schedule not inferred</span>}
            {job.providerMetadata?.provider === "usajobs" && job.providerMetadata.workplaceMetadataConflict === true && <span className="font-medium text-amber-800">USAJOBS workplace fields conflict · confirm the current arrangement on the announcement</span>}
            {job.workplaceAssessment?.conflict && <span className="font-medium text-amber-800">Workplace conflict · remote eligibility unverified</span>}
            {job.workplaceAssessment?.nearbyEligibility === "verified" && <span>Nearby eligibility · distance verified</span>}

            <span className="flex items-center gap-1">
              <DollarSign className="h-3 w-3" />
              {compensationItems.length
                ? `${formatCompensationItem(compensationItems[0])}${compensationItems.length > 1 ? ` · ${compensationItems.length - 1} additional compensation item(s)` : ""}`
                : compensationDetails?.disclosure === "unpaid" ? "Unpaid position"
                : compensationDetails?.disclosure === "undisclosed" ? "Compensation not disclosed"
                : compensationDetails ? "Compensation unavailable"
                : salaryRangeTexts.length ? salaryRangeTexts.join("; ")
                : salaryText === "N/A" ? "Compensation unavailable" : salaryText}
            </span>
            {compensationPreferenceResult && <span className="font-medium">Compensation · {compensationPreferenceResult}{usesHourlyAnnualization(primaryCompensation, compensationPreferenceResult) ? " · hourly equivalent assumes 40 hours/week × 52 weeks/year" : ""}</span>}

            {!providerEvidenceUnavailable && <span className="font-medium text-foreground">Estimated fit · {!eligibilityAssessment ? "Eligibility not assessed" : eligibilityAssessment.status === "unknown" ? "Review required" : eligibilityAssessment.status === "incompatible" ? "Not eligible" : getFitLabel(job.fitScore)}</span>}
            {job.sourceAttribution && (safeSourceUrl ? <a href={safeSourceUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-2 hover:underline">Source · {job.sourceAttribution}</a> : <span>Source · {job.sourceAttribution}</span>)}
            {job.sourceAttribution === "USAJOBS" && <span>Candidate Fit Finder is not affiliated with or endorsed by OPM.</span>}
            {federal && typeof federal.whoMayApply === "string" && federal.whoMayApply && <span>Applicant scope · {federal.whoMayApply}</span>}
            {federal && typeof federal.payPlan === "string" && federal.payPlan && <span>Pay plan · {federal.payPlan}</span>}
            {federal && Array.isArray(federal.jobGrades) && federal.jobGrades.length > 0 && <span>Published grades · {federal.jobGrades.filter((grade): grade is string => typeof grade === "string").join(", ")} (not mapped to seniority)</span>}
            {federal && (typeof federal.lowGrade === "string" || typeof federal.highGrade === "string") && <span>Federal grade · {String(federal.lowGrade ?? "")}{federal.highGrade && federal.highGrade !== federal.lowGrade ? `–${String(federal.highGrade)}` : ""} (not mapped to seniority)</span>}
            {federal && typeof federal.securityClearance === "string" && federal.securityClearance && <span>Clearance · {federal.securityClearance}</span>}
            {federal && Array.isArray(federal.hiringPaths) && federal.hiringPaths.length > 0 && <span>Hiring paths · {federal.hiringPaths.filter((item): item is string => typeof item === "string").join(", ")}</span>}
            {federal && Array.isArray(federal.remoteStateRestrictions) && federal.remoteStateRestrictions.length > 0 && <span>Remote work restricted to · {federal.remoteStateRestrictions.filter((item): item is string => typeof item === "string").join(", ")}</span>}
            {federal?.remoteStateRestrictionDetected === true && (!Array.isArray(federal.remoteStateRestrictions) || federal.remoteStateRestrictions.length === 0) && <span className="font-medium text-amber-800">Remote state restriction · verify eligible states in the announcement</span>}
          </div>}
          {providerEvidenceUnavailable && job.sourceAttribution && <p className="mt-2 text-xs text-muted-foreground">Source · {job.sourceAttribution} · historical</p>}
        </div>

        <div className="shrink-0 text-muted-foreground">
          {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </div>
      </button>

      {expanded && (
        <div className="space-y-4 border-t border-border px-4 pb-5 pt-4 sm:px-5">
          <MatchingEvidenceSummary input={{ recommendation: job.recommendation }} presentation={matchingPresentation} />
          {providerEvidenceUnavailable ? <p className="text-xs text-muted-foreground">Listing-based score, résumé comparisons, qualification evidence, and application preparation are unavailable for this expired or redacted listing.</p> : <>
          <details className="rounded-lg border border-border bg-white px-3 py-2">
            <summary className="min-h-9 cursor-pointer content-center text-sm font-semibold text-primary">Additional score, résumé, and listing details</summary>
            <div className="mt-3 space-y-4">
          {compensationDetails && <section className="rounded-lg border border-border bg-muted/20 p-3 text-xs" aria-label="Compensation details">
            <h4 className="font-semibold text-foreground">Compensation details</h4>
            {compensationDetails.disclosure === "unpaid" && <p className="mt-1">The listing explicitly describes this role as unpaid.</p>}
            {compensationDetails.disclosure === "undisclosed" && <p className="mt-1">The employer says compensation is not disclosed.</p>}
            {compensationDetails.disclosure === "unknown" && !compensationDetails.items.length && <p className="mt-1">No reliable compensation amount was identified.</p>}
            {compensationItems.map((item, index) => <p key={`${item.source}-${item.type}-${index}`} className="mt-1">{formatCompensationItem(item)}</p>)}
            {compensationDetails.conflict && <p className="mt-2 font-medium text-amber-800">Provider fields and description differ. Provider-reported amounts remain authoritative; the description amount is shown separately.</p>}
            {compensationDetails.notes.map((note) => <p key={note} className="mt-1 text-amber-800">{note}</p>)}
            {compensationPreferenceResult && <p className="mt-2 font-medium">Compared with your annual preference: {compensationPreferenceResult}{usesHourlyAnnualization(primaryCompensation, compensationPreferenceResult) ? " (hourly equivalence assumes 40 hours/week × 52 weeks/year)" : ""}. This does not affect eligibility or fit scores.</p>}
          </section>}
          <div className="rounded-md bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            <p><span className="font-medium text-foreground">{eligibilityAssessment ? "Eligibility-adjusted overall fit" : "Stored matching score"} · {job.fitScore}/100</span> · heuristic, not a hiring probability</p>
            {!eligibilityAssessment && <p className="mt-1">Mandatory eligibility was not recorded for this saved result; this score is not represented as eligibility-adjusted.</p>}
            <p className="mt-1">Recommendation · {getRecommendationLabel(displayRecommendation)}</p>
            {job.originalFitScore !== undefined && <p className="mt-1">Original matching score · {job.originalFitScore}/100</p>}
            {eligibilityAssessment && eligibilityAssessment.status !== "not_required" && <p className="mt-1">Mandatory eligibility · {eligibilityAssessment.status === "eligible" ? "Eligible based on available evidence" : eligibilityAssessment.status === "incompatible" ? "Confirmed incompatibility · Skip" : "Unresolved · Review"}</p>}
            {!!job.eligibilityPenalties?.length && <ul className="mt-1 space-y-0.5">{job.eligibilityPenalties.map((item, index) => <li key={`${item.requirement}-${index}`}>−{item.points} points · {item.requirement} is unconfirmed</li>)}</ul>}
          </div>
          {scoringBreakdown && scoringBreakdown.recommendation === displayRecommendation
            ? <ScoreExplanation breakdown={scoringBreakdown} gaps={job.gaps} uncertainties={job.uncertainties ?? []} />
            : <p className="text-xs text-muted-foreground">{scoringBreakdown ? "The stored score explanation does not align with the eligibility-consistent displayed recommendation, so its detailed recommendation breakdown is not shown." : "Detailed score components were not stored for this saved result; historical components are not reconstructed."}</p>}
          {job.resumeSelectionMode === "automatic" && job.recommendedResumeId && <section className="rounded-xl border border-blue-200 bg-blue-50/60 p-3" aria-label="Résumé selection for this job">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h4 className="text-sm font-semibold text-primary">Recommended résumé</h4>
                <p className="mt-1 break-words text-sm text-slate-700">{recommendedResumeScore?.resumeLabel ?? "Recommended active résumé"}</p>
                <p className="mt-1 text-xs text-muted-foreground">{job.resumeSelectionReason ?? "Selected using eligibility-adjusted fit."} This choice does not change existing application materials.</p>
                <p className="mt-1 break-words text-xs font-medium text-slate-700"><span className="text-primary">Selected for preparation · </span>{effectiveResumeLabel}</p>
                {!!recommendedResumeScore?.reasons.length && <p className="mt-1 text-xs text-slate-700">Why this version: {recommendedResumeScore.reasons.slice(0, 2).join("; ")}</p>}
              </div>
              <details className="w-full border-t border-blue-100 pt-2 sm:w-auto sm:border-0 sm:pt-0">
                <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold text-primary">Compare résumé scores</summary>
                <div className="mt-2 space-y-2 sm:min-w-80">
                  {orderedResumeScores.map((score) => {
                    const isRecommended = score.resumeId === job.recommendedResumeId;
                    const isSelected = score.resumeId === selectedForPreparationId;
                    const scoreDisplayRecommendation = buildMatchingPresentation({ recommendation: score.recommendation, eligibilityStatus: eligibilityAssessment?.status ?? score.eligibilityAssessment?.status }).recommendation ?? score.recommendation;
                    const canSelect = displayRecommendation !== "skip" && resumeOptions?.some((option) => option.id === score.resumeId && !option.archived_at && !option.deletion_pending_at);
                    return <div key={score.resumeId} className="rounded-lg border border-blue-100 bg-white p-2.5 text-sm">
                      <div className="flex items-start justify-between gap-2"><span className="min-w-0 break-words font-medium">{score.resumeLabel}</span><span className="shrink-0 font-semibold">{score.fitScore}/100</span></div>
                      <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] font-medium">
                        {isRecommended && <span className="rounded-full bg-blue-50 px-2 py-0.5 text-primary">Recommended</span>}
                        {isSelected && <span role="status" className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-800">Selected for preparation</span>}
                      </div>
                      <p className="text-xs text-muted-foreground">{getRecommendationLabel(scoreDisplayRecommendation)} · {score.eligibilityPenalty ? `${score.eligibilityPenalty} eligibility penalty` : "No unknown-eligibility penalty"}</p>
                      {score.eligibilityPenalties.map((penalty, index) => <p key={`${score.resumeId}-${index}`} className="text-xs text-amber-800">−{penalty.points}: {penalty.requirement}</p>)}
                      {!!score.gaps.length && <p className="mt-1 text-xs text-muted-foreground">Gaps: {score.gaps.slice(0, 3).join("; ")}</p>}
                      {score.scoringBreakdown && score.scoringBreakdown.recommendation === scoreDisplayRecommendation && <ScoreExplanation breakdown={score.scoringBreakdown} compact gaps={score.gaps} uncertainties={score.uncertainties} />}
                      {!isSelected && canSelect && onResumeSelection && <button type="button" disabled={selectionBusy} onClick={async () => { setSelectionError(null); setSelectionBusy(true); try { await onResumeSelection(job, score.resumeId); } catch { setSelectionError("The résumé choice could not be saved. Refresh the page and try again."); } finally { setSelectionBusy(false); } }} className="mt-2 min-h-11 rounded-lg border border-primary/20 px-3 text-xs font-semibold text-primary hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Use this résumé for application preparation</button>}
                      {isSelected && job.resumeOverrideId === score.resumeId && onResumeSelection && <button type="button" disabled={selectionBusy} onClick={async () => { setSelectionError(null); setSelectionBusy(true); try { await onResumeSelection(job, null); } catch { setSelectionError("The résumé choice could not be saved. Refresh the page and try again."); } finally { setSelectionBusy(false); } }} className="mt-2 min-h-11 rounded-lg px-3 text-xs font-medium text-muted-foreground hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Restore recommended résumé</button>}
                    </div>;
                  })}
                  {displayRecommendation !== "skip" && activeResumeOptions.length > resumeScores.length && onResumeSelection && <label className="block text-xs font-medium text-slate-700">Choose any active résumé for preparation
                    <select aria-label="Choose any active résumé for preparation" className="mt-1 min-h-11 w-full rounded-lg border border-blue-200 bg-white px-3 text-sm" value={effectiveResumeId ?? job.recommendedResumeId} disabled={selectionBusy} onChange={async (event) => { const selectedId = event.target.value; setSelectionError(null); setSelectionBusy(true); try { await onResumeSelection(job, selectedId); } catch { setSelectionError("The résumé choice could not be saved. Refresh the page and try again."); } finally { setSelectionBusy(false); } }}>
                      {activeResumeOptions.map((item) => <option key={item.id} value={item.id}>{item.label} · v{item.version} · {item.category}</option>)}
                    </select>
                  </label>}
                  {recommendedResumeScore && <p className="text-xs text-muted-foreground">Recommended résumé original matching score: {recommendedResumeScore.originalFitScore}/100 before mandatory eligibility penalties.</p>}
                  {selectionError && <p role="alert" className="text-xs text-destructive">{selectionError}</p>}
                </div>
              </details>
            </div>
          </section>}
          {job.description && (
            <p className="whitespace-pre-line break-words text-sm leading-6 text-foreground/80">
              {job.description}
            </p>
          )}
          {!!job.dutyStations?.length && <div className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">All announced duty stations · </span>
            {job.dutyStations.map((station) => station.name).filter(Boolean).join("; ")}
          </div>}
          {job.descriptionCompleteness !== "full" && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-950">
            {job.descriptionCompleteness === "excerpt" ? "This provider supplied an excerpt, so requirements may be missing." : "The completeness of this description is unknown. Requirements not shown cannot be assumed satisfied."}
          </p>}

          <div>
            <h4 className="flex items-center gap-1.5 text-sm font-semibold"><CheckCircle2 className="size-4 text-emerald-700" />Matching qualifications</h4>
            <ul className="mt-1 space-y-1 pl-5 text-sm text-muted-foreground">{job.reasons.map((reason, i) => <li key={`${i}-${reason}`}>{reason}</li>)}</ul>
          </div>

          {job.gaps.length > 0 && (
            <div>
              <h4 className="flex items-center gap-1.5 text-sm font-semibold"><CircleAlert className="size-4 text-amber-700" />Qualification gaps</h4>
              <ul className="mt-1 space-y-1 pl-5 text-sm text-muted-foreground">{job.gaps.map((gap, i) => <li key={`${i}-${gap}`}>{gap}</li>)}</ul>
            </div>
          )}

          {eligibilityAssessment && eligibilityAssessment.status !== "not_required" && <div className="rounded-md border border-border bg-muted/20 p-3">
            <h4 className="text-sm font-semibold">Mandatory eligibility · {eligibilityAssessment.status === "eligible" ? "evidence found" : eligibilityAssessment.status === "incompatible" ? "confirmed conflict" : "needs review"}</h4>
            <ul className="mt-1 space-y-1 text-xs text-muted-foreground">{eligibilityAssessment.checks.map((check, index) => <li key={`${check.kind}-${index}`}><span className="font-medium text-foreground">{check.status}</span> · {check.requirement}{check.evidence.length ? ` — ${check.evidence.join("; ")}` : ""}{check.explanation ? <span className="block pl-2">{check.explanation}</span> : null}</li>)}</ul>
            <p className="mt-2 text-[11px] text-muted-foreground">Profile evidence and résumé evidence are assessed separately. Unconfirmed eligibility is sent to review.</p>
          </div>}

          {!!job.uncertainties?.length && (
            <div className="text-sm">
              <h4 className="flex items-center gap-1.5 font-semibold"><CircleHelp className="size-4 text-slate-500" />Unconfirmed requirements</h4>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
                {job.uncertainties.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>
          )}
          {!!job.requiredSkills?.length && <p className="text-xs text-muted-foreground">Required skills · {job.requiredSkills.join(", ")}</p>}
          {!!job.preferredSkills?.length && <p className="text-xs text-muted-foreground">Preferred skills · {job.preferredSkills.join(", ")}</p>}
          {!!job.bonusSkills?.length && <p className="text-xs text-muted-foreground">Bonus qualifications · {job.bonusSkills.join(", ")}</p>}
          {!!job.technologyContext?.length && <p className="text-xs text-muted-foreground">Technologies mentioned in the role · {job.technologyContext.join(", ")}. These are not treated as mandatory qualifications.</p>}
          {!!job.bonusQualificationMatches?.length && <p className="text-xs text-emerald-800">Matched bonus qualifications · {job.bonusQualificationMatches.join(", ")}</p>}
          {!!job.bonusCapabilityMatches?.length && <p className="text-xs text-emerald-800">Matched bonus capabilities · {job.bonusCapabilityMatches.join(", ")}</p>}
          {job.evidenceCompleteness && <p className="text-xs text-muted-foreground">Requirement evidence · {job.evidenceCompleteness.status}{job.evidenceCompleteness.unresolvedSignals ? ` (${job.evidenceCompleteness.unresolvedSignals} unresolved signal${job.evidenceCompleteness.unresolvedSignals === 1 ? "" : "s"})` : ""}</p>}
          {job.requirementExtractionCompleteness && <p className="text-xs text-muted-foreground">Listing requirement analysis · {job.requirementExtractionCompleteness.status}{job.requirementExtractionCompleteness.unresolvedSignals ? ` (${job.requirementExtractionCompleteness.unresolvedSignals} unresolved item${job.requirementExtractionCompleteness.unresolvedSignals === 1 ? "" : "s"})` : ""}</p>}
          {job.candidateEvidenceCompleteness && <p className="text-xs text-muted-foreground">Résumé evidence review · {job.candidateEvidenceCompleteness.recognizedSkillCount} skills and {job.candidateEvidenceCompleteness.recognizedCapabilityCount} capabilities recognized. Missing résumé evidence is not proof of a qualification gap.</p>}
          {!!job.candidateSkillEvidence?.filter((item) => item.status === "supported").length && (
            <div>
              <h4 className="text-sm font-semibold">Candidate evidence recognized</h4>
              <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
                {job.candidateSkillEvidence.filter((item) => item.status === "supported").slice(0, 8).map((item) => (
                  <li key={`skill-${item.source ?? "resume"}-${item.skill}`}><span className="font-medium text-foreground">{item.skill}</span> · {item.source === "profile" ? "Confirmed profile" : "Selected résumé"} · “{item.evidence}”</li>
                ))}
              </ul>
            </div>
          )}
          {!!job.candidateCapabilityEvidence?.length && (
            <div>
              <h4 className="text-sm font-semibold">Engineering capability evidence</h4>
              <p className="mt-1 text-xs text-muted-foreground">Capability matches are inferred from implementation or operational activity in the selected résumé or confirmed profile. Tool mentions alone appear as skills.</p>
              <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
                {job.candidateCapabilityEvidence.slice(0, 6).map((item) => (
                  <li key={`capability-${item.source ?? "resume"}-${item.id}`}><span className="font-medium text-foreground">{item.label}</span> · {item.source === "profile" ? "Confirmed profile" : "Selected résumé"} · “{item.evidence}”</li>
                ))}
              </ul>
            </div>
          )}
          {!!job.experienceAssessment?.requirements?.length && <p className="text-xs text-muted-foreground">Experience stated in listing · {job.experienceAssessment.requirements.map((item) => `${item.years}${item.maximumYears !== null ? `–${item.maximumYears}` : ""}${item.plus ? "+" : ""} years ${item.scope} (${item.section})`).join("; ")}</p>}
            </div>
          </details>

          {jobLink ? (
            <a
              href={jobLink}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-primary/20 bg-accent px-3 py-2.5 text-sm font-semibold text-accent-foreground transition-colors hover:bg-primary/10"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {linkLabel}
            </a>
          ) : (
            <div className="flex w-full items-center justify-center gap-2 rounded-xl border border-border bg-muted/50 px-3 py-2.5 text-sm font-medium text-muted-foreground">
              <ExternalLink className="h-3.5 w-3.5" />
              Link unavailable
            </div>
          )}

          {actions}
          {providerEvidenceUnavailable ? <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">Application preparation is unavailable because listing evidence has expired or was removed.</p> : displayRecommendation === "skip" ? <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900">Draft preparation is unavailable for a Skip recommendation. Choosing another résumé version does not bypass mandatory eligibility or fit safeguards.</p> : effectiveResume && (
            <div className="pt-2 border-t border-border">
              <p className="mb-2 text-xs text-muted-foreground">{displayRecommendation === "maybe"
                ? `Manual draft preparation only · verify the unresolved listing and candidate evidence first. The selected résumé is ${effectiveResumeLabel}. This does not approve or submit an application.`
                : `You can prepare a draft for review using ${effectiveResumeLabel}. Existing approved materials are unchanged; this does not submit an application.`}</p>
              <TailoredApplication job={job} resume={effectiveResume} resumeId={effectiveResumeId} />
            </div>
          )}
          </>}
        </div>
      )}
    </article>
  );
};

export default JobCard;
