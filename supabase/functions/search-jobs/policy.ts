import {
  extractExperienceRequirements,
  extractExplicitExperienceYears,
  extractExplicitProfessionalYears,
  hasUnmappedEmployerLevel,
  isSeniorityIncompatible,
  scoreFit,
  analyzeWorkplace,
  extractQualifications,
  type Recommendation,
  type Seniority,
  type Workplace,
} from "./fit.ts";

const recommendationOrder: Record<Recommendation, number> = { apply: 0, maybe: 1, skip: 2 };

export interface SearchPolicyListing {
  externalId: string;
  title: string;
  description: string;
  descriptionIncomplete: boolean;
  workplace: Workplace;
  locationDistanceStatus?: "verified" | "unknown";
  queryTitle?: string;
}

export interface SearchPolicyInput {
  resume: string;
  resumeSkills: string[];
  targets: string[];
  seniority: Seniority | null;
  nearby: boolean;
  searchMode?: "remote" | "nearby" | "both";
}

export interface SearchPolicyOptions {
  /** Compatibility switch used only by the benchmark's labeled pre-change snapshot. */
  parseMinimumExperience?: boolean;
  /** Compatibility switch used only by the benchmark's labeled pre-change snapshot. */
  separateNotRecommended?: boolean;
  /** Move only similarly scored, same-recommendation jobs to give selected titles representation. */
  titleFairness?: boolean;
  excludeExplicitSeniority?: boolean;
  /** Primary and separate not-recommended results each have this cap. */
  limit?: number;
}

export type RankedSearchListing<T extends SearchPolicyListing = SearchPolicyListing> = T & {
  fitScore: number;
  recommendation: Recommendation;
  reasons: string[];
  gaps: string[];
  uncertainties: string[];
  requiredSkills: string[];
  preferredSkills: string[];
  bonusSkills: string[];
  technologyContext: string[];
  capabilityMatches: string[];
  capabilityEvidenceMissing: string[];
  workplaceAssessment: ReturnType<typeof analyzeWorkplace>;
  evidenceCompleteness: {
    status: "complete" | "partial" | "limited";
    mandatorySignals: number;
    unresolvedSignals: number;
    descriptionComplete: boolean;
  };
  experienceAssessment: {
    requiredYears: number | null;
    preferredYears: number | null;
    bonusYears: number | null;
    ambiguousYears: number | null;
    candidateYears: number | null;
    candidateProductionYears: number | null;
    status: "compatible" | "insufficient" | "candidate_years_unknown" | "entry_preference_conflict" | "ambiguous" | "not_stated";
    requirements: Array<{ years: number; maximumYears: number | null; plus: boolean; section: "required" | "preferred" | "bonus" | "ambiguous"; scope: "professional" | "production" | "academic" | "independent_project" | "general"; evidence: string }>;
  };
};

export interface SearchPolicyResult<T extends SearchPolicyListing = SearchPolicyListing> {
  primary: RankedSearchListing<T>[];
  recommended: RankedSearchListing<T>[];
  reviewRequired: RankedSearchListing<T>[];
  notRecommended: RankedSearchListing<T>[];
  excludedSeniority: RankedSearchListing<T>[];
  notRecommendedCount: number;
  excludedSeniorityCount: number;
}

export function applySearchRankingPolicy<T extends SearchPolicyListing>(
  listings: T[],
  input: SearchPolicyInput,
  options: SearchPolicyOptions = {},
): SearchPolicyResult<T> {
  const limit = Math.max(1, Math.min(120, options.limit ?? 20));
  const candidateYears = options.parseMinimumExperience === false ? null : extractExplicitProfessionalYears(input.resume);
  const excludedSeniorityListings = options.excludeExplicitSeniority !== false && (input.seniority === "entry" || input.seniority === "mid")
    ? listings.filter((listing) => isSeniorityIncompatible(listing.title, input.seniority))
    : [];
  const excludedIds = new Set(excludedSeniorityListings.map((listing) => listing.externalId));
  const scorableListings = listings.filter((listing) => !excludedIds.has(listing.externalId));
  const scored = scorableListings.map((listing) => scoreListing(listing, input, candidateYears, options.parseMinimumExperience !== false));
  const ordered = options.titleFairness ? fairWithinScoreBands(scored) : sortByRecommendationAndScore(scored);
  const notRecommended = ordered.filter((item) => item.recommendation === "skip");
  const primary = options.separateNotRecommended === false
    ? ordered.slice(0, limit)
    : ordered.filter((item) => item.recommendation !== "skip").slice(0, limit);
  const excludedScored = excludedSeniorityListings.map((listing) => scoreListing(listing, input, candidateYears, options.parseMinimumExperience !== false));
  return {
    primary,
    recommended: primary.filter((item) => item.recommendation === "apply"),
    reviewRequired: primary.filter((item) => item.recommendation === "maybe"),
    notRecommended: notRecommended.slice(0, limit),
    excludedSeniority: sortByRecommendationAndScore(excludedScored).slice(0, limit),
    notRecommendedCount: notRecommended.length,
    excludedSeniorityCount: excludedSeniorityListings.length,
  };
}

function scoreListing<T extends SearchPolicyListing>(
  listing: T,
  input: SearchPolicyInput,
  candidateYears: number | null,
  parseMinimumExperience: boolean,
): RankedSearchListing<T> {
  const scored = scoreFit({
    title: listing.title,
    description: listing.description,
    resume: input.resume,
    resumeSkills: input.resumeSkills,
    targets: input.targets,
    seniority: input.seniority,
    workplace: listing.workplace,
    nearby: input.nearby && listing.workplace !== "remote" && listing.locationDistanceStatus === "verified",
    descriptionIncomplete: listing.descriptionIncomplete,
  });
  const experience = parseMinimumExperience ? extractExperienceRequirements(listing.description) : {
    requiredYears: null, preferredYears: null, bonusYears: null, ambiguousYears: null, records: [],
    requiredEvidence: [], preferredEvidence: [], bonusEvidence: [], ambiguousEvidence: [],
  };
  const qualifications = extractQualifications(listing.description);
  const professionalRecords = experience.records.filter((record) => record.section === "required" && (record.scope === "professional" || record.scope === "general"));
  const productionRecords = experience.records.filter((record) => record.section === "required" && record.scope === "production");
  const professionalRequiredYears = professionalRecords.reduce<number | null>((maximum, record) => Math.max(maximum ?? 0, record.years), null);
  const productionRequiredYears = productionRecords.reduce<number | null>((maximum, record) => Math.max(maximum ?? 0, record.years), null);
  const requiredYears = [professionalRequiredYears, productionRequiredYears].filter((value): value is number => value !== null).reduce<number | null>((maximum, value) => Math.max(maximum ?? 0, value), null);
  const candidateProductionYears = extractExplicitExperienceYears(input.resume, "production");
  const hasRequired = professionalRequiredYears !== null || productionRequiredYears !== null;
  const hasAmbiguous = experience.ambiguousYears !== null;
  const descriptionSeniority = parseMinimumExperience ? explicitDescriptionSeniority(listing.description) : null;
  const hasUnmappedLevel = parseMinimumExperience && hasUnmappedEmployerLevel(listing.title) && descriptionSeniority === null;
  const explicitDescriptionMismatch = Boolean(descriptionSeniority && input.seniority && descriptionSeniority !== input.seniority &&
    input.seniority !== "senior" && descriptionSeniority === "senior");
  const insufficientProfessional = professionalRequiredYears !== null && candidateYears !== null && professionalRequiredYears > candidateYears;
  const insufficientProduction = productionRequiredYears !== null && candidateProductionYears !== null && productionRequiredYears > candidateProductionYears;
  const insufficient = insufficientProfessional || insufficientProduction;
  const unknownRequired = (professionalRequiredYears !== null && candidateYears === null) ||
    (productionRequiredYears !== null && candidateProductionYears === null);
  const entryPreferenceConflict = Boolean(input.seniority === "entry" && requiredYears !== null && requiredYears >= 3);
  const workplaceAssessment = analyzeWorkplace(listing.description, listing.workplace);
  const remoteWorkplaceConflict = Boolean(input.searchMode === "remote" && workplaceAssessment.conflict);
  const needsReview = unknownRequired || hasAmbiguous || hasUnmappedLevel;
  const recommendation: Recommendation = insufficient || explicitDescriptionMismatch || entryPreferenceConflict || remoteWorkplaceConflict ? "skip"
    : needsReview && scored.recommendation === "apply" ? "maybe"
    : scored.recommendation;
  const gaps = [...scored.gaps];
  const uncertainties = [...scored.uncertainties];
  const reasons = [...scored.reasons];
  if (insufficientProfessional) gaps.push(`The listing requires at least ${professionalRequiredYears} years of professional experience; the résumé explicitly states ${candidateYears} years.`);
  if (insufficientProduction) gaps.push(`The listing requires at least ${productionRequiredYears} years of production experience; the résumé explicitly states ${candidateProductionYears} years.`);
  if (entryPreferenceConflict && !insufficient) gaps.push(`The mandatory ${requiredYears}-year experience requirement conflicts with the selected entry-level search preference; the résumé does not establish the candidate's total professional experience.`);
  if (explicitDescriptionMismatch) gaps.push(`The description explicitly identifies ${descriptionSeniority}-level role scope, which conflicts with the selected ${input.seniority}-level preference.`);
  if (descriptionSeniority && !explicitDescriptionMismatch && hasUnmappedEmployerLevel(listing.title)) {
    reasons.push(`The description explicitly identifies ${descriptionSeniority}-level role scope; the employer's numeric level was not used as a seniority mapping.`);
    for (let index = uncertainties.length - 1; index >= 0; index -= 1) {
      if (uncertainties[index] === "Seniority fit could not be confirmed") uncertainties.splice(index, 1);
    }
  }
  if (unknownRequired) uncertainties.push("The listing includes a required professional or production experience duration, but the résumé does not explicitly establish a comparable duration in the same scope.");
  if (remoteWorkplaceConflict) uncertainties.push("Provider remote metadata conflicts with explicit hybrid or on-site language; remote eligibility is unverified.");
  else if (workplaceAssessment.conflict) uncertainties.push("Provider workplace metadata conflicts with explicit workplace language in the description; verify the arrangement.");
  if (experience.preferredYears !== null) {
    reasons.push(`The listing describes ${experience.preferredYears} years of experience as preferred, not mandatory.`);
  }
  if (hasAmbiguous) uncertainties.push("The listing mentions years of experience without making clear whether they are mandatory or preferred.");
  if (hasUnmappedLevel) uncertainties.push("This employer-specific numerical level has no universal seniority mapping; review the full description.");
  if (listing.locationDistanceStatus === "unknown") {
    uncertainties.push("Listing distance could not be independently verified; confirm the location before relying on the selected radius.");
  }
  const experienceStatus: RankedSearchListing["experienceAssessment"]["status"] = insufficient ? "insufficient"
    : entryPreferenceConflict ? "entry_preference_conflict"
    : unknownRequired ? "candidate_years_unknown"
    : hasAmbiguous ? "ambiguous"
    : hasRequired ? "compatible"
    : "not_stated";
  const mandatorySignals = qualifications.mandatoryStatements.length + experience.records.filter((record) => record.section === "required").length;
  const unresolvedSignals = qualifications.ambiguousGroups.length + experience.ambiguousEvidence.length + Number(listing.descriptionIncomplete) + Number(workplaceAssessment.conflict);
  return {
    ...listing,
    ...scored,
    recommendation,
    reasons,
    gaps,
    uncertainties,
    experienceAssessment: {
      requiredYears,
      preferredYears: experience.preferredYears,
      bonusYears: experience.bonusYears,
      ambiguousYears: experience.ambiguousYears,
      candidateYears,
      candidateProductionYears,
      status: experienceStatus,
      requirements: experience.records,
    },
    evidenceCompleteness: {
      status: listing.descriptionIncomplete || unresolvedSignals ? "partial" : mandatorySignals ? "complete" : "limited",
      mandatorySignals,
      unresolvedSignals,
      descriptionComplete: !listing.descriptionIncomplete,
    },
  };
}

function explicitDescriptionSeniority(description: string): Seniority | null {
  if (/\bentry[ -]level\b/i.test(description) ||
    /\b(?:junior|associate|graduate|new grad|intern(?:ship)?)\s+(?:level|role|position|job|engineer|developer|scientist)\b/i.test(description)) return "entry";
  if (/\bmid[ -]level\b|\bintermediate\s+(?:level|role|position|job)\b/i.test(description)) return "mid";
  if (/\b(?:senior|sr\.?|staff|principal|lead)\s+(?:level|role|position|job|engineer|developer|scientist)\b/i.test(description) ||
    /\b(?:role|position|job)\s+(?:is|for)\s+(?:senior|staff|principal|lead)\b/i.test(description)) return "senior";
  return null;
}

function sortByRecommendationAndScore<T extends { recommendation: Recommendation; fitScore: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => recommendationOrder[a.recommendation] - recommendationOrder[b.recommendation] || b.fitScore - a.fitScore);
}

function fairWithinScoreBands<T extends { recommendation: Recommendation; fitScore: number; queryTitle?: string }>(items: T[]): T[] {
  const sorted = sortByRecommendationAndScore(items);
  const result: T[] = [];
  const titleCounts = new Map<string, number>();
  for (let start = 0; start < sorted.length;) {
    const anchor = sorted[start];
    let end = start + 1;
    while (end < sorted.length && sorted[end].recommendation === anchor.recommendation && anchor.fitScore - sorted[end].fitScore <= 3) end += 1;
    const band = sorted.slice(start, end);
    while (band.length) {
      let selectedIndex = 0;
      let selectedCount = titleCount(titleCounts, band[0]);
      for (let index = 1; index < band.length; index += 1) {
        const count = titleCount(titleCounts, band[index]);
        if (count < selectedCount) {
          selectedIndex = index;
          selectedCount = count;
        }
      }
      const [selected] = band.splice(selectedIndex, 1);
      result.push(selected);
      const key = selected.queryTitle?.toLowerCase();
      if (key) titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
    }
    start = end;
  }
  return result;
}

function titleCount<T extends { queryTitle?: string }>(counts: Map<string, number>, item: T): number {
  return item.queryTitle ? counts.get(item.queryTitle.toLowerCase()) ?? 0 : Number.MAX_SAFE_INTEGER;
}
