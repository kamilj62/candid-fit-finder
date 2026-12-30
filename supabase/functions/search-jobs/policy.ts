import {
  extractExperienceRequirements,
  extractEngineeringCapabilities,
  extractExplicitExperienceYears,
  extractExplicitProfessionalYears,
  hasUnmappedEmployerLevel,
  isSeniorityIncompatible,
  scoreFit,
  analyzeWorkplace,
  extractQualifications,
  type Recommendation,
  type QualificationEvidenceAssessment,
  type ScoreBreakdown,
  type Seniority,
  type Workplace,
} from "./fit.ts";
import { assessMandatoryEligibility } from "./eligibility.ts";
import { emptyCandidateProfile, extractProfileEvidence, type CandidateProfileSnapshot, type ProfileEvidence } from "./profile-evidence.ts";

const recommendationOrder: Record<Recommendation, number> = { apply: 0, maybe: 1, skip: 2 };

function isIllustrativeStatement(text: string): boolean {
  return /\b(?:such as|for example|for instance|e\.g\.?|including examples like|examples? (?:include|are|such as)|are (?:only )?examples?|illustrative examples?)\b/i.test(text);
}

export interface SearchPolicyListing {
  externalId: string;
  title: string;
  description: string;
  descriptionIncomplete: boolean;
  workplace: Workplace;
  locationDistanceStatus?: "verified" | "unknown";
  nearestDutyStationMiles?: number;
  queryTitle?: string;
  providerMetadata?: Record<string, unknown>;
}

export interface SearchPolicyInput {
  resume: string;
  /** Stable candidate-level source used for mandatory eligibility during per-résumé comparisons. */
  eligibilityResume?: string;
  resumeSkills: string[];
  profile?: CandidateProfileSnapshot;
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
  /** Targeted offline evaluation only; production uses the default 25-point first-unknown penalty. */
  initialUnknownEligibilityPenalty?: number;
  /** Reproduces the pre-eligibility-adjustment baseline for offline comparison only. */
  disableEligibilityPenalty?: boolean;
  /** Primary and separate not-recommended results each have this cap. */
  limit?: number;
}

export type RankedSearchListing<T extends SearchPolicyListing = SearchPolicyListing> = T & {
  fitScore: number;
  /** Original overall matching score before mandatory eligibility adjustment. */
  originalFitScore: number;
  eligibilityPenalty: number;
  eligibilityPenalties: Array<{ requirement: string; points: number }>;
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
  bonusQualificationMatches: string[];
  bonusCapabilityMatches: string[];
  candidateSkillEvidence: Array<{ skill: string; evidence: string; status: "supported" | "explicitly_absent"; source: "resume" | "profile" }>;
  candidateCapabilityEvidence: Array<{ id: string; label: string; evidence: string; source: "resume" | "profile" }>;
  qualificationEvidenceAssessments: QualificationEvidenceAssessment[];
  candidateEvidenceCompleteness: { status: "assessed"; sourceCharacters: number; recognizedSkillCount: number; recognizedCapabilityCount: number; requiredWithoutEvidenceCount: number; confirmedSkillGapCount: number };
  requirementExtractionCompleteness: { status: "complete" | "partial" | "limited"; mandatorySignals: number; unresolvedSignals: number; descriptionComplete: boolean; unresolvedMandatoryStatements: number };
  workplaceAssessment: ReturnType<typeof analyzeWorkplace>;
  eligibilityAssessment: ReturnType<typeof assessMandatoryEligibility>;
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
  scoringBreakdown: ScoreBreakdown;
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
  const eligibilityResume = input.eligibilityResume ?? input.resume;
  const candidateYears = options.parseMinimumExperience === false ? null
    : input.profile?.professionalExperience.status === "confirmed" && input.profile.professionalExperience.years !== null
    ? input.profile.professionalExperience.years
    : extractExplicitProfessionalYears(eligibilityResume);
  const profileEvidence = input.profile ? extractProfileEvidence(input.profile) : { skills: [], capabilities: [] };
  const excludedSeniorityListings = options.excludeExplicitSeniority !== false && (input.seniority === "entry" || input.seniority === "mid")
    ? listings.filter((listing) => isSeniorityIncompatible(listing.title, input.seniority))
    : [];
  const excludedIds = new Set(excludedSeniorityListings.map((listing) => listing.externalId));
  const scorableListings = listings.filter((listing) => !excludedIds.has(listing.externalId));
  const firstUnknownPenalty = options.initialUnknownEligibilityPenalty ?? 25;
  const scored = scorableListings.map((listing) => scoreListing(listing, input, eligibilityResume, candidateYears, options.parseMinimumExperience !== false, profileEvidence, firstUnknownPenalty, options.disableEligibilityPenalty === true));
  const ordered = options.titleFairness ? fairWithinScoreBands(scored) : sortByRecommendationAndScore(scored);
  const notRecommended = ordered.filter((item) => item.recommendation === "skip");
  const primary = options.separateNotRecommended === false
    ? ordered.slice(0, limit)
    : ordered.filter((item) => item.recommendation !== "skip").slice(0, limit);
  const excludedScored = excludedSeniorityListings.map((listing) => scoreListing(listing, input, eligibilityResume, candidateYears, options.parseMinimumExperience !== false, profileEvidence, firstUnknownPenalty, options.disableEligibilityPenalty === true));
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
  eligibilityResume: string,
  candidateYears: number | null,
  parseMinimumExperience: boolean,
  profileEvidence: ProfileEvidence,
  firstUnknownPenalty: number,
  disableEligibilityPenalty: boolean,
): RankedSearchListing<T> {
  const experience = parseMinimumExperience ? extractExperienceRequirements(listing.description) : {
    requiredYears: null, preferredYears: null, bonusYears: null, ambiguousYears: null, records: [],
    requiredEvidence: [], preferredEvidence: [], bonusEvidence: [], ambiguousEvidence: [],
  };
  const qualifications = extractQualifications(listing.description);
  const workplaceAssessment = analyzeWorkplace(listing.description, listing.workplace);
  const descriptionWorkplaceCanBeNearby = workplaceAssessment.signals.includes("hybrid") || workplaceAssessment.signals.includes("onsite");
  const listingCanBeNearby = listing.workplace !== "remote" || workplaceAssessment.conflict && descriptionWorkplaceCanBeNearby;
  const verifiedNearby = input.nearby && listingCanBeNearby && listing.locationDistanceStatus === "verified";
  const workplaceWithEligibility = {
    ...workplaceAssessment,
    nearbyEligibility: !input.nearby ? "not_requested" as const : verifiedNearby ? "verified" as const : "unknown" as const,
  };
  // scoreFit is called with the resolved nearby fact after comparing provider
  // metadata with explicit description text. Remote conflicts never qualify
  // as remote; a conflicting hybrid/on-site listing may qualify only when its
  // nearby distance is independently verified.
  const scored = scoreFit({
    title: listing.title,
    description: listing.description,
    resume: input.resume,
    resumeSkills: input.resumeSkills,
    targets: input.targets,
    seniority: input.seniority,
    workplace: listing.workplace,
    nearby: verifiedNearby,
    descriptionIncomplete: listing.descriptionIncomplete,
    profileEvidence,
  });
  const professionalRecords = experience.records.filter((record) => record.section === "required" && record.scope === "professional");
  const generalRecords = experience.records.filter((record) => record.section === "required" && record.scope === "general");
  const productionRecords = experience.records.filter((record) => record.section === "required" && record.scope === "production");
  const professionalRequiredYears = professionalRecords.reduce<number | null>((maximum, record) => Math.max(maximum ?? 0, record.years), null);
  const productionRequiredYears = productionRecords.reduce<number | null>((maximum, record) => Math.max(maximum ?? 0, record.years), null);
  const generalRequiredYears = generalRecords.reduce<number | null>((maximum, record) => Math.max(maximum ?? 0, record.years), null);
  const requiredYears = [professionalRequiredYears, productionRequiredYears, generalRequiredYears].filter((value): value is number => value !== null).reduce<number | null>((maximum, value) => Math.max(maximum ?? 0, value), null);
  const candidateProductionYears = extractExplicitExperienceYears(eligibilityResume, "production");
  const hasRequired = professionalRequiredYears !== null || productionRequiredYears !== null || generalRequiredYears !== null;
  const hasAmbiguous = experience.ambiguousYears !== null;
  const descriptionSeniority = parseMinimumExperience ? explicitDescriptionSeniority(listing.description) : null;
  const hasUnmappedLevel = parseMinimumExperience && hasUnmappedEmployerLevel(listing.title) && descriptionSeniority === null;
  const explicitDescriptionMismatch = Boolean(descriptionSeniority && input.seniority && descriptionSeniority !== input.seniority &&
    input.seniority !== "senior" && descriptionSeniority === "senior");
  const insufficientProfessional = professionalRequiredYears !== null && candidateYears !== null && professionalRequiredYears > candidateYears;
  const insufficientProduction = productionRequiredYears !== null && candidateProductionYears !== null && productionRequiredYears > candidateProductionYears;
  const insufficient = insufficientProfessional || insufficientProduction;
  const unknownRequired = generalRequiredYears !== null ||
    (professionalRequiredYears !== null && candidateYears === null) ||
    (productionRequiredYears !== null && candidateProductionYears === null);
  const entryPreferenceConflict = Boolean(input.seniority === "entry" && requiredYears !== null && requiredYears >= 3);
  const remoteWorkplaceConflict = Boolean(input.searchMode === "remote" && workplaceAssessment.conflict);
  const eligibilityAssessment = assessMandatoryEligibility(
    listing.description, eligibilityResume, input.profile ?? emptyCandidateProfile(), new Date(), listing.providerMetadata,
  );
  const eligibilityScore = disableEligibilityPenalty
    ? { fitScore: scored.fitScore, originalFitScore: scored.fitScore, eligibilityPenalty: 0, eligibilityPenalties: [] }
    : applyEligibilityAdjustedScore(scored.fitScore, eligibilityAssessment, firstUnknownPenalty);
  const needsReview = unknownRequired || hasAmbiguous || hasUnmappedLevel || eligibilityAssessment.status === "unknown";
  const recommendation: Recommendation = eligibilityAssessment.status === "incompatible" || insufficient || explicitDescriptionMismatch || remoteWorkplaceConflict ? "skip"
    : eligibilityAssessment.status === "unknown" ? "maybe"
    : needsReview && scored.recommendation === "apply" ? "maybe"
    : scored.recommendation;
  const recommendationReasons: string[] = [];
  if (eligibilityAssessment.status === "incompatible") recommendationReasons.push(`Confirmed mandatory incompatibility: ${eligibilityAssessment.conflicts.join("; ")}`);
  if (eligibilityAssessment.status === "unknown") {
    recommendationReasons.push(`Mandatory eligibility is unresolved; the existing ${eligibilityScore.eligibilityPenalty}-point uncertainty penalty applies.`);
    recommendationReasons.push(...eligibilityAssessment.unresolved.slice(0, 3));
  }
  if (insufficient) recommendationReasons.push("Confirmed experience duration is below a mandatory numeric requirement.");
  if (explicitDescriptionMismatch) recommendationReasons.push("The listing explicitly describes a senior scope that conflicts with the selected experience preference.");
  if (remoteWorkplaceConflict) recommendationReasons.push("Explicit workplace language conflicts with the provider's remote metadata in a remote-only search.");
  if (unknownRequired) recommendationReasons.push("The résumé does not establish the duration of a mandatory professional or production experience requirement.");
  if (hasAmbiguous) recommendationReasons.push("The description does not establish whether its experience duration is mandatory.");
  if (hasUnmappedLevel) recommendationReasons.push("The employer-specific level has no reliable universal seniority mapping.");
  if (descriptionSeniority && !explicitDescriptionMismatch && hasUnmappedLevel) recommendationReasons.push("Description seniority was used as context, but the numeric title level was not mapped.");
  if (listing.descriptionIncomplete) recommendationReasons.push("The provider description is incomplete, so unshown requirements cannot be assumed satisfied.");
  if (scored.uncertainties.some((item) => item.includes("exceeds the bounded capability review limit"))) recommendationReasons.push("The bounded technical evidence scan did not inspect the complete résumé text.");
  if (scored.uncertainties.some((item) => item.includes("could not be classified reliably"))) recommendationReasons.push("Some mandatory technical capability language could not be classified reliably.");
  if (scored.gaps.length) recommendationReasons.push("A confirmed qualification or workplace conflict is listed in the detailed gaps.");
  if (recommendation === "apply") recommendationReasons.push("The eligibility-adjusted score meets the existing Apply threshold and no mandatory blocker was identified.");
  else if (recommendation === "skip" && !recommendationReasons.length) recommendationReasons.push("The adjusted score is below the existing minimum for primary recommendations.");
  else if (recommendation === "maybe" && eligibilityAssessment.status !== "unknown" && !recommendationReasons.length) {
    recommendationReasons.push(eligibilityScore.fitScore < 74
      ? `The eligibility-adjusted score (${eligibilityScore.fitScore}) is below the existing Apply threshold (74).`
      : "A qualification or evidence condition requires manual review.");
  }
  const scoringBreakdown = {
    ...scored.scoringBreakdown,
    eligibilityPenalty: eligibilityScore.eligibilityPenalty,
    eligibilityPenalties: eligibilityScore.eligibilityPenalties,
    finalAdjustedScore: eligibilityScore.fitScore,
    recommendation,
    recommendationReasons,
  };
  const gaps = [...scored.gaps];
  const uncertainties = [...scored.uncertainties];
  const reasons = [...scored.reasons];
  if (insufficientProfessional) gaps.push(`The listing requires at least ${professionalRequiredYears} years of professional experience; the résumé explicitly states ${candidateYears} years.`);
  if (insufficientProduction) gaps.push(`The listing requires at least ${productionRequiredYears} years of production experience; the résumé explicitly states ${candidateProductionYears} years.`);
  if (entryPreferenceConflict && !insufficient) uncertainties.push(`The ${requiredYears}-year requirement may not align with the entry-level preference; candidate professional duration is not confirmed.`);
  if (explicitDescriptionMismatch) gaps.push(`The description explicitly identifies ${descriptionSeniority}-level role scope, which conflicts with the selected ${input.seniority}-level preference.`);
  if (descriptionSeniority && !explicitDescriptionMismatch && hasUnmappedEmployerLevel(listing.title)) {
    reasons.push(`The description explicitly identifies ${descriptionSeniority}-level role scope; the employer's numeric level was not used as a seniority mapping.`);
    for (let index = uncertainties.length - 1; index >= 0; index -= 1) {
      if (uncertainties[index] === "Seniority fit could not be confirmed") uncertainties.splice(index, 1);
    }
  }
  if (unknownRequired) uncertainties.push("The listing includes a required professional or production experience duration, but the résumé does not explicitly establish a comparable duration in the same scope.");
  if (eligibilityAssessment.status === "incompatible") gaps.push(`Confirmed mandatory eligibility conflict: ${eligibilityAssessment.conflicts.join("; ")}`);
  else if (eligibilityAssessment.status === "unknown") uncertainties.push(`Mandatory eligibility needs review: ${eligibilityAssessment.unresolved.join("; ")}`);
  if (remoteWorkplaceConflict) uncertainties.push("Provider workplace metadata conflicts with explicit hybrid or on-site language; this listing is not treated as remote-eligible in a remote-only search.");
  else if (workplaceAssessment.conflict) uncertainties.push("Provider workplace metadata conflicts with explicit workplace language in the description; remote eligibility is unverified. Nearby eligibility is considered only when distance is independently verified.");
  if (experience.preferredYears !== null) {
    reasons.push(`The listing describes ${experience.preferredYears} years of experience as preferred, not mandatory.`);
  }
  if (hasAmbiguous) uncertainties.push("The listing mentions years of experience without making clear whether they are mandatory or preferred.");
  if (hasUnmappedLevel) uncertainties.push("This employer-specific numerical level has no universal seniority mapping; review the full description.");
  if (listing.locationDistanceStatus === "unknown") {
    uncertainties.push("Listing distance could not be independently verified; confirm the location before relying on the selected radius.");
  }
  const experienceStatus: RankedSearchListing["experienceAssessment"]["status"] = insufficient ? "insufficient"
    : unknownRequired ? "candidate_years_unknown"
    : entryPreferenceConflict ? "entry_preference_conflict"
    : hasAmbiguous ? "ambiguous"
    : hasRequired ? "compatible"
    : "not_stated";
  const unresolvedMandatoryStatements = qualifications.mandatoryStatements.filter((statement) => {
    if (isIllustrativeStatement(statement)) return false;
    const statementQualifications = extractQualifications(statement);
    const hasSkillGroups = statementQualifications.requiredGroups.length > 0 ||
      statementQualifications.ambiguousGroups.length > 0 || statementQualifications.generalGroups.length > 0;
    const hasCapability = extractEngineeringCapabilities("", statement).required.length > 0;
    const hasExperience = extractExperienceRequirements(`Minimum Requirements:\n${statement}`).records.some((record) => record.section === "required");
    return !hasSkillGroups && !hasCapability && !hasExperience;
  }).length;
  const mandatorySignals = qualifications.mandatoryStatements.length +
    experience.records.filter((record) => record.section === "required").length;
  const requirementSignals = qualifications.requiredGroups.length +
    scored.capabilityMatches.length + scored.capabilityEvidenceMissing.length +
    experience.records.filter((record) => record.section === "required").length;
  const requirementUnresolvedSignals = qualifications.ambiguousGroups.length + experience.ambiguousEvidence.length +
    unresolvedMandatoryStatements + Number(listing.descriptionIncomplete);
  const requirementStatus = requirementUnresolvedSignals ? "partial" as const : requirementSignals ? "complete" as const : "limited" as const;
  const legacyUnresolvedSignals = qualifications.ambiguousGroups.length + experience.ambiguousEvidence.length +
    Number(listing.descriptionIncomplete) + Number(workplaceAssessment.conflict);
  return {
    ...listing,
    ...scored,
    ...eligibilityScore,
    scoringBreakdown,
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
    workplaceAssessment: workplaceWithEligibility,
    eligibilityAssessment,
    requirementExtractionCompleteness: {
      status: requirementStatus,
      mandatorySignals,
      unresolvedSignals: requirementUnresolvedSignals,
      descriptionComplete: !listing.descriptionIncomplete,
      unresolvedMandatoryStatements,
    },
    evidenceCompleteness: {
      status: listing.descriptionIncomplete || legacyUnresolvedSignals ? "partial" : mandatorySignals ? "complete" : "limited",
      mandatorySignals,
      unresolvedSignals: legacyUnresolvedSignals,
      descriptionComplete: !listing.descriptionIncomplete,
    },
  };
}

/**
 * Apply a bounded provisional penalty only to distinct, unresolved mandatory
 * eligibility checks. Confirmed conflicts are represented by Skip and are not
 * described as unknown penalties. Preferred qualifications never reach this
 * assessor. The requirement key deduplicates repeated/formatting variants.
 */
export function calculateEligibilityPenalty(
  assessment: ReturnType<typeof assessMandatoryEligibility>,
  firstUnknownPenalty = 25,
): Array<{ requirement: string; points: number }> {
  if (assessment.status !== "unknown") return [];
  const seen = new Set<string>();
  const unresolved = assessment.checks.filter((check) => check.status === "unknown").filter((check) => {
    const normalized = check.requirement.toLowerCase().replace(/[^a-z0-9+]+/g, " ").trim()
      .replace(/\bph\s*d\b|\bphd\b|\bdoctor of philosophy\b|\bdoctoral(?: degree| program| student| candidate)?\b/g, "doctorate")
      .replace(/\bb\s*s\b|\bb\s*a\b|\bbs\b|\bba\b|\bbachelor(?: s)?\b/g, "bachelor degree")
      .replace(/\bm\s*s\b|\bm\s*a\b|\bms\b|\bma\b|\bmaster(?: s)?\b/g, "master degree");
    const rawRequirement = check.requirement.toLowerCase();
    const experience = check.kind === "professional_experience"
      ? rawRequirement.match(/(\d{1,2})(?:\s*(?:-|–|to)\s*(\d{1,2}))?(\s*\+)?\s+years?\s+(production|professional|general)?/)
      : null;
    const equivalentRequirement = experience
      ? `${experience[1]}:${experience[4] ?? "general"}`
      : normalized;
    // Requirements with equivalent wording but the same eligibility category
    // represent one decision. This also collapses repeated exact statements.
    const key = `${check.kind}:${equivalentRequirement}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let remaining = 45;
  return unresolved.flatMap((check, index) => {
    const points = Math.min(index === 0 ? Math.max(0, Math.min(45, Math.round(firstUnknownPenalty))) : 10, remaining);
    remaining -= points;
    return points > 0 ? [{ requirement: check.requirement, points }] : [];
  });
}

export function applyEligibilityAdjustedScore(
  originalFitScore: number,
  assessment: ReturnType<typeof assessMandatoryEligibility>,
  firstUnknownPenalty = 25,
): { fitScore: number; originalFitScore: number; eligibilityPenalty: number; eligibilityPenalties: Array<{ requirement: string; points: number }> } {
  const safeOriginal = clampScore(originalFitScore);
  const eligibilityPenalties = calculateEligibilityPenalty(assessment, firstUnknownPenalty);
  const eligibilityPenalty = eligibilityPenalties.reduce((sum, item) => sum + item.points, 0);
  return { fitScore: clampScore(safeOriginal - eligibilityPenalty), originalFitScore: safeOriginal, eligibilityPenalty, eligibilityPenalties };
}

function clampScore(score: number): number {
  return Math.max(0, Math.min(100, Math.round(score)));
}

function explicitDescriptionSeniority(description: string): Seniority | null {
  if (/\bentry[ -]level\b/i.test(description) ||
    /\b(?:junior|associate|graduate|new grad|intern(?:ship)?)\s+(?:level|role|position|job|engineer|developer|scientist)\b/i.test(description)) return "entry";
  if (/\bmid[ -]level\b|\bintermediate\s+(?:level|role|position|job)\b/i.test(description)) return "mid";
  if (/\b(?:senior|sr\.?|staff|principal|lead)\s+(?:level|role|position|job|engineer|developer|scientist)\b/i.test(description) ||
    /\b(?:role|position|job)\s+(?:is|for)\s+(?:senior|staff|principal|lead)\b/i.test(description)) return "senior";
  return null;
}

function sortByRecommendationAndScore<T extends { recommendation: Recommendation; fitScore: number; locationDistanceStatus?: "verified" | "unknown"; nearestDutyStationMiles?: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => recommendationOrder[a.recommendation] - recommendationOrder[b.recommendation] || b.fitScore - a.fitScore || compareVerifiedDistance(a, b));
}

export function fairWithinScoreBands<T extends { recommendation: Recommendation; fitScore: number; queryTitle?: string; locationDistanceStatus?: "verified" | "unknown"; nearestDutyStationMiles?: number }>(items: T[]): T[] {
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
        // The initial sort applies verified distance only after an exact score
        // tie. Do not let distance reorder near-score candidates inside a
        // fairness band; those are not score ties and can change relevance.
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

function compareVerifiedDistance(
  a: { locationDistanceStatus?: "verified" | "unknown"; nearestDutyStationMiles?: number },
  b: { locationDistanceStatus?: "verified" | "unknown"; nearestDutyStationMiles?: number },
): number {
  const rank = (item: typeof a) => item.locationDistanceStatus === "verified" ? 2 : item.locationDistanceStatus === "unknown" ? 1 : 0;
  const difference = rank(b) - rank(a);
  if (difference) return difference;
  if (a.locationDistanceStatus === "verified" && b.locationDistanceStatus === "verified") {
    return (a.nearestDutyStationMiles ?? Number.POSITIVE_INFINITY) - (b.nearestDutyStationMiles ?? Number.POSITIVE_INFINITY);
  }
  return 0;
}

function titleCount<T extends { queryTitle?: string }>(counts: Map<string, number>, item: T): number {
  return item.queryTitle ? counts.get(item.queryTitle.toLowerCase()) ?? 0 : Number.MAX_SAFE_INTEGER;
}
