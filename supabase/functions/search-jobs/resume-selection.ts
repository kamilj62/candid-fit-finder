import { extractSkills } from "./fit.ts";
import { applySearchRankingPolicy, fairWithinScoreBands, type RankedSearchListing, type SearchPolicyInput, type SearchPolicyListing } from "./policy.ts";

export type ResumeCandidate = {
  id: string;
  label: string;
  category: string;
  version: number;
  isDefault: boolean;
  resumeText: string;
};
export type ResumeScoreSummary = {
  resumeId: string;
  resumeLabel: string;
  resumeCategory: string;
  isDefault: boolean;
  fitScore: number;
  originalFitScore: number;
  eligibilityPenalty: number;
  eligibilityPenalties: Array<{ requirement: string; points: number }>;
  recommendation: "apply" | "maybe" | "skip";
  eligibilityAssessment: RankedSearchListing["eligibilityAssessment"];
  reasons: string[];
  gaps: string[];
  uncertainties: string[];
};
export type AutoRankedListing<T extends SearchPolicyListing> = RankedSearchListing<T> & {
  resumeId: string;
  recommendedResumeId: string;
  resumeSelectionMode: "automatic";
  resumeScores: ResumeScoreSummary[];
  resumeSelectionReason: string;
};
export type AutomaticResumeResult<T extends SearchPolicyListing> = {
  primary: AutoRankedListing<T>[];
  recommended: AutoRankedListing<T>[];
  reviewRequired: AutoRankedListing<T>[];
  notRecommended: AutoRankedListing<T>[];
  excludedSeniority: RankedSearchListing<T>[];
  notRecommendedCount: number;
  excludedSeniorityCount: number;
};

/** One provider batch, at most five active résumé versions, and the production score policy. */
export function applyAutomaticResumeRanking<T extends SearchPolicyListing & { source?: string }>(
  listings: T[],
  input: SearchPolicyInput,
  resumes: ResumeCandidate[],
): AutomaticResumeResult<T> {
  // Use one candidate-level source for mandatory eligibility across this
  // comparison. Per-version résumé text still drives its own fit score and is
  // never merged with another version's contents.
  const eligibilityResume = input.eligibilityResume ?? input.resume;
  const boundedResumes = [...resumes].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) ||
    b.version - a.version || a.id.localeCompare(b.id)).slice(0, 5);
  const comparisons = boundedResumes.map((resume) => {
    const result = applySearchRankingPolicy(listings, {
      ...input,
      eligibilityResume,
      resume: resume.resumeText,
      resumeSkills: extractSkills(resume.resumeText),
    }, { titleFairness: true, separateNotRecommended: false, limit: 120 });
    const byKey = new Map([...result.primary, ...result.notRecommended].map((job) => [listingKey(job), job]));
    return { resume, byKey, result };
  });
  const compare = (left: ResumeScoreSummary, right: ResumeScoreSummary) => {
    const order = { apply: 0, maybe: 1, skip: 2 };
    return order[left.recommendation] - order[right.recommendation] || right.fitScore - left.fitScore ||
      Number(right.isDefault) - Number(left.isDefault) ||
      boundedResumes.find((item) => item.id === right.resumeId)!.version - boundedResumes.find((item) => item.id === left.resumeId)!.version ||
      left.resumeId.localeCompare(right.resumeId);
  };
  const selectedByKey = new Map<string, AutoRankedListing<T>>();
  for (const listing of listings) {
    const rows = comparisons.flatMap(({ resume, byKey }) => {
      const score = byKey.get(listingKey(listing));
      if (!score) return [];
      return [{ resume, score, summary: {
        resumeId: resume.id, resumeLabel: resume.label, resumeCategory: resume.category, isDefault: resume.isDefault,
        fitScore: score.fitScore, originalFitScore: score.originalFitScore,
        eligibilityPenalty: score.eligibilityPenalty, eligibilityPenalties: score.eligibilityPenalties,
        recommendation: score.recommendation, eligibilityAssessment: score.eligibilityAssessment,
        reasons: score.reasons.slice(0, 20), gaps: score.gaps.slice(0, 20), uncertainties: score.uncertainties.slice(0, 20),
      } satisfies ResumeScoreSummary }];
    });
    if (!rows.length) continue;
    // A confirmed mandatory conflict on one version cannot be escaped by changing versions.
    const conflict = rows.find((row) => row.score.eligibilityAssessment.status === "incompatible");
    const ordered = [...rows].sort((a, b) => compare(a.summary, b.summary));
    const selected = conflict ?? ordered[0];
    const resumeScores = rows.map((row) => conflict
      ? { ...row.summary, recommendation: "skip" as const, eligibilityAssessment: conflict.score.eligibilityAssessment }
      : row.summary);
    const selectedScore = conflict ? { ...conflict.score, recommendation: "skip" as const } : selected.score;
    selectedByKey.set(listingKey(listing), {
      ...selectedScore,
      resumeId: selected.resume.id,
      recommendedResumeId: selected.resume.id,
      resumeSelectionMode: "automatic",
      resumeScores,
      resumeSelectionReason: selected.resume.isDefault && ordered[0].resume.id === selected.resume.id
        ? "Selected using the same eligibility-adjusted policy; the default résumé resolved a tie."
        : "Selected using the strongest eligibility-adjusted fit among your active résumés.",
    });
  }
  const ranked = fairWithinScoreBands([...selectedByKey.values()]);
  const primary = ranked.filter((item) => item.recommendation !== "skip").slice(0, 20);
  const notRecommended = ranked.filter((item) => item.recommendation === "skip").slice(0, 20);
  const firstPolicy = comparisons[0]?.result;
  return {
    primary,
    recommended: primary.filter((item) => item.recommendation === "apply"),
    reviewRequired: primary.filter((item) => item.recommendation === "maybe"),
    notRecommended,
    excludedSeniority: firstPolicy?.excludedSeniority ?? [],
    notRecommendedCount: notRecommended.length,
    excludedSeniorityCount: firstPolicy?.excludedSeniorityCount ?? 0,
  };
}

function listingKey(listing: SearchPolicyListing & { source?: string }): string {
  return `${listing.source ?? ""}:${listing.externalId}`;
}
