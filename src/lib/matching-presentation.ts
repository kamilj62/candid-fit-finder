export type MatchRecommendation = "apply" | "maybe" | "skip";
export type MatchEligibilityStatus = "eligible" | "incompatible" | "unknown" | "not_required";
export type MatchEvidenceSource = "resume" | "profile";

export interface MatchingPresentationInput {
  recommendation: MatchRecommendation;
  fitScore?: number;
  eligibilityStatus?: MatchEligibilityStatus;
  conflicts?: string[];
  unresolved?: string[];
  uncertainties?: string[];
  gaps?: string[];
  strongestEvidence?: Array<{ qualification: string; evidence: string; source: MatchEvidenceSource }>;
  preferredQualifications?: string[];
  matchingReasons?: string[];
  recommendedResumeLabel?: string;
  selectedResumeLabel?: string;
  resumeReason?: string;
  compensationSummary?: string;
  evidenceUnavailable?: boolean;
}

export type MatchingPresentationSection = {
  key: "historical" | "recommendation" | "mandatory-blockers" | "unverified-mandatory" | "demonstrated-evidence" | "gaps" | "preferred" | "resume" | "compensation" | "supporting";
  title: string;
  items: string[];
};

export interface MatchingPresentation {
  recommendation: MatchRecommendation | null;
  decisionKind: "apply-available-evidence" | "review-unresolved" | "review-incomplete-evidence" | "skip-confirmed-conflict" | "skip-low-relevance" | "historical";
  explanation: string;
  fitScore?: number;
  sections: MatchingPresentationSection[];
}

const cleanList = (items: string[] | undefined, limit = 4): string[] =>
  Array.isArray(items) ? items.filter((item) => typeof item === "string" && item.trim().length > 0).slice(0, limit).map((item) => item.trim().slice(0, 800)) : [];

/** Builds a display-only summary from persisted matching evidence; it never assesses qualifications. */
export function buildMatchingPresentation(input: MatchingPresentationInput): MatchingPresentation {
  if (input.evidenceUnavailable) {
    return {
      recommendation: null,
      decisionKind: "historical",
      explanation: "The original listing evidence is no longer available. Historical application records remain separate.",
      sections: [{ key: "historical", title: "Historical record", items: ["Listing-based matching evidence is hidden because the listing expired, closed, or was redacted."] }],
    };
  }

  const conflicts = cleanList(input.conflicts);
  const unresolved = cleanList(input.unresolved);
  const uncertainties = cleanList(input.uncertainties, 3);
  const gaps = cleanList(input.gaps, 6);
  const strongest = Array.isArray(input.strongestEvidence)
    ? input.strongestEvidence.filter((item) => item && typeof item.qualification === "string" && typeof item.evidence === "string" && (item.source === "resume" || item.source === "profile")).slice(0, 4)
    : [];

  const isConflict = input.eligibilityStatus === "incompatible";
  const isUnresolved = input.eligibilityStatus === "unknown";
  const recommendation: MatchRecommendation = isConflict ? "skip" : isUnresolved && input.recommendation === "apply" ? "maybe" : input.recommendation;
  let decisionKind: MatchingPresentation["decisionKind"];
  let explanation: string;
  if (isConflict) {
    decisionKind = "skip-confirmed-conflict";
    explanation = conflicts.length
      ? `A confirmed mandatory incompatibility was recorded: ${conflicts.join("; ")}.`
      : "A confirmed mandatory incompatibility was recorded. Review the eligibility details below.";
  } else if (recommendation === "maybe" && isUnresolved) {
    decisionKind = "review-unresolved";
    const verify = unresolved.length ? unresolved : uncertainties;
    explanation = verify.length
      ? `Mandatory eligibility is unresolved. Verify: ${verify.join("; ")}.`
      : "Mandatory eligibility is unresolved. Review the available eligibility details before proceeding.";
  } else if (recommendation === "maybe") {
    decisionKind = "review-incomplete-evidence";
    explanation = uncertainties.length
      ? `Some listing or candidate evidence is incomplete. Verify: ${uncertainties.join("; ")}.`
      : "Some listing or candidate evidence is incomplete. Review the available details before deciding whether to proceed.";
  } else if (recommendation === "skip") {
    decisionKind = "skip-low-relevance";
    explanation = "The current matching policy found low overall relevance. This is not a confirmed eligibility conflict.";
  } else {
    decisionKind = "apply-available-evidence";
    explanation = "Current matching policy suggests proceeding based on available evidence. Confirm the employer’s requirements before applying; this is not a guarantee of eligibility or employment.";
  }

  const sections: MatchingPresentationSection[] = [{ key: "recommendation", title: "Recommendation", items: [explanation] }];
  if (isConflict && conflicts.length) sections.push({ key: "mandatory-blockers", title: "Confirmed mandatory incompatibility", items: conflicts });
  if (isUnresolved && unresolved.length) sections.push({ key: "unverified-mandatory", title: "Unverified mandatory qualifications", items: unresolved });
  if (strongest.length) sections.push({
    key: "demonstrated-evidence",
    title: "Strongest demonstrated qualifications",
    items: strongest.map((item) => `${item.qualification} · ${item.source === "profile" ? "confirmed candidate profile" : "selected résumé"} · “${item.evidence.slice(0, 900)}”`),
  });
  if (gaps.length) sections.push({ key: "gaps", title: "Important gaps or mismatches", items: gaps });
  const preferred = cleanList(input.preferredQualifications);
  if (preferred.length) sections.push({ key: "preferred", title: "Preferred qualifications from the listing", items: preferred });
  const resumeItems = [
    input.recommendedResumeLabel ? `Recommended résumé · ${input.recommendedResumeLabel}` : "",
    input.selectedResumeLabel ? `Selected for preparation · ${input.selectedResumeLabel}` : "",
    input.resumeReason?.trim() ? input.resumeReason.trim().slice(0, 800) : "",
  ].filter(Boolean);
  if (resumeItems.length) sections.push({ key: "resume", title: "Résumé selection", items: resumeItems });
  if (input.compensationSummary?.trim()) sections.push({ key: "compensation", title: "Compensation", items: [input.compensationSummary.trim().slice(0, 800)] });
  const supporting = cleanList(input.matchingReasons);
  if (supporting.length) sections.push({ key: "supporting", title: "Additional matching signals", items: supporting });

  return {
    recommendation,
    decisionKind,
    explanation,
    ...(typeof input.fitScore === "number" && Number.isFinite(input.fitScore) && input.fitScore >= 0 && input.fitScore <= 100 ? { fitScore: input.fitScore } : {}),
    sections,
  };
}
