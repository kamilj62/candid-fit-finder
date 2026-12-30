import type { ScoreBreakdown } from "../../supabase/functions/search-jobs/fit.ts";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function number(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function strings(value: unknown, maximumItems: number, maximumLength: number): value is string[] {
  return Array.isArray(value) && value.length <= maximumItems && value.every((item) => typeof item === "string" && item.length <= maximumLength);
}

/** Validate bounded JSON from saved or remote records before rendering score details. */
export function isScoreBreakdown(value: unknown): value is ScoreBreakdown {
  if (!record(value)) return false;
  const components = value.components;
  const evidence = value.evidence;
  const cap = value.scoreCap;
  if (!record(components) || !record(evidence) || !record(cap)) return false;
  const componentSpecs = [
    [components.titleRelevance, 25], [components.skillEvidenceBreadth, 14],
    [components.bonusQualifications, 4], [components.seniorityAlignment, 9], [components.workplaceAlignment, 8], [components.preferredQualifications, 4],
  ] as const;
  if (!componentSpecs.every(([item, maximum]) => record(item) && number(item.points, 0, maximum) && item.maximum === maximum)) return false;
  const mandatory = components.mandatoryCoverage;
  const skillBreadth = components.skillEvidenceBreadth;
  const bonus = components.bonusQualifications;
  const seniority = components.seniorityAlignment;
  const workplace = components.workplaceAlignment;
  const preferred = components.preferredQualifications;
  if (!record(mandatory) || !record(mandatory.skillGroups) || !record(mandatory.capabilityGroups) ||
      !record(skillBreadth) || !record(bonus) || !record(seniority) || !record(workplace) || !record(preferred)) return false;
  const groupCounts = [mandatory.matchedGroups, mandatory.totalGroups, mandatory.skillGroups.matched, mandatory.skillGroups.total,
    mandatory.capabilityGroups.matched, mandatory.capabilityGroups.total, skillBreadth.matchedCount, bonus.matchedCount,
    preferred.matchedGroups, preferred.totalGroups];
  if (!groupCounts.every((count) => Number.isInteger(count) && number(count, 0, 200)) || typeof mandatory.fallbackApplied !== "boolean") return false;
  if ((mandatory.maximum !== 14 && mandatory.maximum !== 40) || !number(mandatory.points, 0, 40) || mandatory.maximum !== (mandatory.totalGroups === 0 ? 14 : 40)) return false;
  if (seniority.status !== "matched" && seniority.status !== "mismatch" && seniority.status !== "unknown") return false;
  if (workplace.status !== "matched" && workplace.status !== "conflict" && workplace.status !== "unknown") return false;
  if (workplace.basis !== "remote" && workplace.basis !== "nearby" && workplace.basis !== "none") return false;
  if (!strings(skillBreadth.matchedSkills, 100, 100) || !strings(bonus.matchedSkills, 100, 100) || !strings(bonus.matchedCapabilities, 100, 150)) return false;
  const evidenceCounts = [evidence.matchedRequiredSkills, evidence.totalRequiredSkills, evidence.matchedRequiredCapabilities,
    evidence.totalRequiredCapabilities, evidence.resumeSupportedRequiredSkills, evidence.resumeSupportedRequiredCapabilities,
    evidence.exactRequiredCapabilityEvidence];
  if (!evidenceCounts.every((count) => Number.isInteger(count) && number(count, 0, 200))) return false;
  if (!Array.isArray(evidence.strongest) || evidence.strongest.length > 8 || !evidence.strongest.every((item) => record(item) &&
      typeof item.qualification === "string" && item.qualification.length <= 200 && (item.source === "resume" || item.source === "profile") &&
      typeof item.evidence === "string" && item.evidence.length <= 1200 && (item.specificity === "exact" || item.specificity === "supported"))) return false;
  const pointComponents = [...componentSpecs.map(([item]) => record(item) ? item.points as number : 0), mandatory.points];
  if (!number(value.rawScore, 0, 104) || Math.abs(pointComponents.reduce((sum, points) => sum + points, 0) - value.rawScore) > 0.05) return false;
  if (!number(cap.value, 0, 100) || typeof cap.reason !== "string" || cap.reason.length > 500 || typeof cap.applied !== "boolean" ||
      !number(cap.pointsRemoved, 0, 104) || cap.applied !== (value.rawScore > cap.value) ||
      Math.abs(cap.pointsRemoved - Math.max(0, value.rawScore - cap.value)) > 0.05) return false;
  if (!number(value.cappedScore, 0, 100) || value.cappedScore !== Math.round(Math.min(value.rawScore, cap.value)) ||
      !number(value.eligibilityPenalty, 0, 45) || !Array.isArray(value.eligibilityPenalties) || value.eligibilityPenalties.length > 20 ||
      !value.eligibilityPenalties.every((item) => record(item) && typeof item.requirement === "string" && item.requirement.length <= 500 && number(item.points, 0, 45)) ||
      !number(value.finalAdjustedScore, 0, 100) || value.finalAdjustedScore !== Math.max(0, value.cappedScore - value.eligibilityPenalty)) return false;
  if (value.recommendation !== "apply" && value.recommendation !== "maybe" && value.recommendation !== "skip") return false;
  return strings(value.recommendationReasons, 40, 600);
}
