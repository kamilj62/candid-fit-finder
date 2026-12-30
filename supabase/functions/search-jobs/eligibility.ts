import { extractExplicitProfessionalYears, extractQualifications } from "./fit.ts";
import { assessExperienceEligibility, confirmedExperienceAlternative, confirmedProfessionalRecordYears, confirmedScopedProfessionalRecordYears } from "./experience-eligibility.ts";
import type { CandidateProfileSnapshot, DegreeLevel } from "./profile-evidence.ts";

export type EligibilityResult = "eligible" | "incompatible" | "unknown" | "not_required";
export type EligibilityReasonCode =
  | "confirmed_degree_match"
  | "confirmed_discipline_match"
  | "ambiguous_related_discipline"
  | "candidate_evidence_missing"
  | "degree_requirement_incomplete"
  | "alternative_path_unresolved"
  | "confirmed_incompatibility"
  | "equivalent_experience_match"
  | "confirmed_experience_match"
  | "experience_requirement_unresolved";
export type EligibilityCheck = {
  kind: "degree" | "field_of_study" | "current_enrollment" | "recent_graduate" | "professional_experience" | "equivalent_experience" | "citizenship" | "hiring_path" | "federal_employment" | "security_clearance";
  status: EligibilityResult;
  requirement: string;
  evidence: string[];
  alternatives?: string[];
  /** Optional for compatibility with assessments persisted before this field existed. */
  reasonCode?: EligibilityReasonCode;
  /** Short explanation without a copied résumé excerpt. */
  explanation?: string;
};
export type MandatoryEligibilityAssessment = {
  status: EligibilityResult;
  checks: EligibilityCheck[];
  conflicts: string[];
  unresolved: string[];
};

const degreePatterns: Array<{ level: DegreeLevel; pattern: RegExp; label: string }> = [
  { level: "doctoral", pattern: /\b(?:ph\s*\.?\s*d\.?|d\s*\.?\s*phil\.?|doctorate|doctoral(?: degree| program| student| candidate)?)\b/i, label: "doctoral degree" },
  { level: "masters", pattern: /\b(?:master(?:'s)?|m\s*\.?\s*(?:s|a|sc|eng|tech|com|ed|ph|pa|phil)\.?|mba|ll\s*\.\s*m\.?|master of (?:business|engineering|technology|commerce|science|arts|education|public health|public administration|laws?)\b)\b/i, label: "master's degree" },
  { level: "bachelors", pattern: /\b(?:bachelor(?:'s)?|b\s*\.?\s*(?:s|a|sc|eng|tech|com|ba)\.?|bba|bachelor of (?:science|arts|engineering|technology|business administration|commerce)\b)\b/i, label: "bachelor's degree" },
  { level: "associate", pattern: /\b(?:associate(?:'s)?(?: degree)?|a\s*\.?\s*(?:a|s|as|aas)\.?)\b/i, label: "associate degree" },
  // JD and LLB are recognized as professional law credentials, but represented
  // as `other`: this parser does not assert a universal academic-level mapping.
  { level: "other", pattern: /\b(?:j\s*\.?\s*d\.?|juris doctor(?:ate)?|ll\s*\.?\s*b\.?|bachelor of laws?|m\s*\.?\s*d\.?|doctor of medicine|m\s*\.?\s*b\s*\.?\s*b\s*\.?\s*s\.?)\b/i, label: "professional degree" },
];
const levelRank: Record<DegreeLevel, number> = { unknown: 0, other: 0, associate: 1, bachelors: 2, masters: 3, doctoral: 4 };
const isDegreeOrAbove = (candidate: DegreeLevel, required: DegreeLevel) => levelRank[candidate] >= levelRank[required] && levelRank[candidate] > 0;
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export type DegreeDisciplineMode = "unrestricted" | "explicit" | "related_open" | "unresolved";
export type DegreeRequirementPath = {
  kind: "degree" | "equivalent_experience" | "equivalent_training";
  /** Values in this path are alternatives (OR); surrounding groups are AND. */
  levels: DegreeLevel[];
  /** Every group is required; entries within a group are alternatives. */
  disciplineGroups: string[][];
  disciplineMode: DegreeDisciplineMode;
  experienceYears: number | null;
  /** Used only for professional credentials whose cross-country level is not assumed. */
  credentialTerms?: string[];
  /** Present only when an employer explicitly accepts a nondegree alternative. */
  acceptedTrainingType?: "certificate" | "professional_training" | "bootcamp" | "course" | "education";
  minimumDurationMonths?: number | null;
  /** A specialty explicitly attached to an equivalent-experience pathway. */
  experienceSubject?: string;
  /** Category explicitly named by a nonnumeric equivalent-experience pathway. */
  experienceKind?: "professional" | "practical" | "research" | "production" | "commercial" | "independent_project";
};
export type ParsedDegreeRequirement = {
  status: "complete" | "incomplete" | "not_required";
  /** Every group is required (AND); each group's paths are alternatives (OR). */
  groups: DegreeRequirementPath[][];
  /** Flattened compatibility fields used by enrollment/recent-graduate checks. */
  levels: DegreeLevel[];
  fields: string[];
  equivalent: boolean;
  allowRelatedDiscipline: boolean;
  disciplineMode: DegreeDisciplineMode;
  issues: string[];
  /** An experience alternative that explicitly replaces every AND-connected degree group. */
  wholeRequirementAlternatives?: DegreeRequirementPath[];
};

const MAX_DEGREE_MARKERS = 12;
const MAX_DEGREE_PATHS = 16;
const MAX_DISCIPLINE_TERMS = 16;
const MAX_DISCIPLINE_GROUPS = 8;
const MAX_DEGREE_CLAUSE_CHARS = 4_000;
const DEGREE_LANGUAGE = String.raw`(?:degree|bachelor(?:'s)?|master(?:'s)?|associate(?:'s)?|doctorate|doctoral|ph\s*\.?\s*d\.?|d\s*\.?\s*phil\.?|b\s*\.?\s*(?:sc|eng|tech|com|s|a)\.?|m\s*\.?\s*(?:sc|eng|tech|com|ed|ph|pa|phil|s|a)\.?|mba|bba|ll\s*\.\s*m\.?|master of laws?|j\s*\.?\s*d\.?|juris doctor(?:ate)?|ll\s*\.?\s*b\.?|m\s*\.?\s*d\.?|mbbs)`;
const ambiguousAcademicAbbreviations = new Set(["ba", "bs", "ms", "ma", "aa", "as", "aas", "md"]);
type DegreeMention = { start: number; end: number; text: string; academic: boolean; ambiguous: boolean; level: DegreeLevel };
function isReferencedCredential(text: string, start: number): boolean {
  return /\b(?:in lieu of|instead of|rather than)\s+(?:(?:the|a|an)\s+)?(?:required\s+)?$/i.test(text.slice(Math.max(0, start - 56), start));
}
function degreeMentions(text: string): DegreeMention[] {
  const mentions: DegreeMention[] = [];
  for (const item of degreePatterns) {
    const global = new RegExp(item.pattern.source, `${item.pattern.flags.replace("g", "")}g`);
    for (const match of text.matchAll(global)) {
      const start = match.index ?? 0;
      if (isReferencedCredential(text, start)) continue;
      const raw = match[0];
      const normalized = raw.toLowerCase().replace(/[^a-z]/g, "");
      const end = start + raw.length;
      if (mentions.some((mention) => start < mention.end && end > mention.start)) continue;
      const ambiguous = ambiguousAcademicAbbreviations.has(normalized);
      if (!ambiguous) { mentions.push({ start, end, text: raw, academic: true, ambiguous: false, level: item.level }); continue; }
      const before = text.slice(Math.max(0, start - 72), start);
      const after = text.slice(end, Math.min(text.length, end + 84));
      const normalizedAfter = after.replace(/^\s*[.·:,-]+/, " ");
      const credentialContext = /\b(?:bachelor(?:'s)?|master(?:'s)?|associate(?:'s)?|degree|academic credential|qualification|earned|received|graduated with|holds?|possesses?|completed)\b[^.;\n]{0,55}$/i.test(before) ||
        /^\s*(?:degree\b|in\s+[a-z][\w&/ -]{1,60}(?:\b(?:required|mandatory|preferred|accepted)\b)?|of\s+[a-z][\w&/ -]{1,60})/i.test(normalizedAfter);
      const bareRequirement = /^\s*(?:(?:is|are|was|were)\s+)?(?:required|mandatory|necessary)\b/i.test(normalizedAfter);
      const contextualMedicalCredential = normalized === "md" && /\b(?:mbbs|medical|physician|licensure|doctor of medicine)\b/i.test(`${before} ${after}`);
      const academic = credentialContext || contextualMedicalCredential;
      mentions.push({ start, end, text: raw, academic, ambiguous: !academic && bareRequirement, level: item.level });
    }
  }
  return mentions.sort((left, right) => left.start - right.start);
}
const hasDegreeLanguage = (text: string) => degreeMentions(text).some((mention) => mention.academic || mention.ambiguous) ||
  /\b(?:academic qualification|(?:academic\s+)?degree)\b/i.test(text) &&
  !/\bdegree\s+(?:status|program status|history status)\b/i.test(text);
const fieldAliases: Array<[RegExp, string]> = [
  [/\b(?:cs|computing|computer science)\b/g, "computer science"],
  [/\b(?:ml|machine learning)\b/g, "machine learning"],
  [/\b(?:ai|artificial intelligence)\b/g, "artificial intelligence"],
  [/\b(?:math|maths|mathematics)\b/g, "mathematics"],
  [/\b(?:stats|statistics)\b/g, "statistics"],
];
function canonicalField(value: string): string {
  let result = ` ${normalize(value)} `;
  for (const [pattern, canonical] of fieldAliases) result = result.replace(pattern, canonical);
  return normalize(result);
}
function canonicalCredential(value: string): string {
  const normalized = normalize(value);
  const compact = normalized.replace(/\s+/g, "");
  if (/\bjd\b|\bj\s+d\b|\bjuris doctor(?:ate)?\b/.test(normalized) || compact === "jd") return "juris doctor";
  if (/\bllb\b|\bll\s+b\b|\bbachelor of laws?\b/.test(normalized) || compact === "llb") return "bachelor of laws";
  if (/\bmd\b|\bm\s+d\b|\bmbbs\b|\bdoctor of medicine\b/.test(normalized) || compact === "md" || compact === "mbbs") return "medicine degree";
  return normalized;
}
function includesField(candidate: string, requirement: string): boolean {
  const left = ` ${canonicalField(candidate)} `;
  const right = canonicalField(requirement);
  return Boolean(right && left.includes(` ${right} `));
}

type DegreeMarker = { level: DegreeLevel; start: number; end: number; credentialTerms?: string[] };
type ParsedDiscipline = { mode: DegreeDisciplineMode; groups: string[][]; related: boolean };

/** Parses academic pathways without treating an extraction miss as an unrestricted degree. */
export function parseDegreeRequirement(clause: string): ParsedDegreeRequirement | null {
  if (clause.length > MAX_DEGREE_CLAUSE_CHARS) return incompleteDegreeRequirement("The education requirement exceeded the supported parsing length.");
  clause = stripSeparatelyPreferredAlternatives(clause);
  const negation = normalizeNegatedDegreeClauses(clause);
  if (negation.ambiguous) return incompleteDegreeRequirement("The degree requirement contains ambiguous negation.");
  if (!negation.clauses.length) {
    if (!hasDegreeLanguage(clause)) return null;
    return { status: "not_required", groups: [], levels: [], fields: [], equivalent: false, allowRelatedDiscipline: false, disciplineMode: "unrestricted", issues: [] };
  }
  if (negation.clauses.length !== 1 || negation.clauses[0] !== clause.trim()) {
    clause = negation.clauses.join(" and ");
  }
  const mentions = degreeMentions(clause);
  if (mentions.some((mention) => mention.ambiguous)) {
    return incompleteDegreeRequirement("An abbreviated credential appears in a mandatory-looking context without enough academic wording to identify it safely.");
  }
  const trainingAlternative = parseExplicitTrainingAlternative(clause);
  if (!trainingAlternative && unassessedMandatoryCredentialMentions(clause).length) {
    return incompleteDegreeRequirement("A mandatory nondegree credential appears alongside the degree requirement, but its qualification conditions cannot be assessed safely.");
  }
  const markers: DegreeMarker[] = [];
  for (const item of degreePatterns) {
    const global = new RegExp(item.pattern.source, `${item.pattern.flags.replace("g", "")}g`);
    for (const match of clause.matchAll(global)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (isReferencedCredential(clause, start)) continue;
      const mention = mentions.find((candidate) => candidate.start === start && candidate.end === end);
      if (mention && !mention.academic) continue;
      if (!markers.some((marker) => marker.start === start || start < marker.end && end > marker.start)) {
        const matched = match[0].toLowerCase().replace(/[^a-z]/g, "");
        const credentialTerms = /^(?:jd|jurisdoctor|jurisdoctorate)$/.test(matched) ? ["jd", "juris doctor", "juris doctorate"]
          : /^(?:llb|bacheloroflaw|bacheloroflaws)$/.test(matched) ? ["llb", "bachelor of laws", "bachelor of law"]
          : /^(?:md|doctorofmedicine|mbbs)$/.test(matched) ? ["md", "doctor of medicine", "mbbs"] : undefined;
        markers.push({ level: item.level, start, end, ...(credentialTerms ? { credentialTerms } : {}) });
        if (markers.length > MAX_DEGREE_MARKERS) return incompleteDegreeRequirement("The degree requirement exceeded the supported number of credential alternatives.");
      }
    }
  }
  markers.sort((left, right) => left.start - right.start);
  const hasDegreeWords = hasDegreeLanguage(clause);
  if (!markers.length && !hasDegreeWords && !trainingAlternative) return null;
  const genericDegreeAlternative = !markers.length && /\b(?:a|an|the)?\s*degree\b[^.;\n]{0,100}\bor\b[^.;\n]{0,100}\b(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\b[^.;\n]{0,80}\bexperience\b|\b(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\b[^.;\n]{0,80}\bexperience\b[^.;\n]{0,100}\bor\b[^.;\n]{0,100}\bdegree\b/i.test(clause) ||
    !markers.length && /\b(?:a|an|the)?\s*degree\s+or\s+(?:(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\s+of\s+)?(?:equivalent|comparable|substitute)\s+(?:(?:practical|professional|research|production|commercial|independent project|independent software project)\s+)?experience\b/i.test(clause);
  if (genericDegreeAlternative) {
    const experienceKind = /\bpractical experience\b/i.test(clause) ? "practical"
      : /\bresearch experience\b/i.test(clause) ? "research"
      : /\bproduction experience\b/i.test(clause) ? "production"
      : /\bcommercial experience\b/i.test(clause) ? "commercial"
      : /\bindependent (?:software )?project experience\b/i.test(clause) ? "independent_project"
      : /\bprofessional experience\b/i.test(clause) ? "professional" : undefined;
    const genericDegree: DegreeRequirementPath = { kind: "degree", levels: [], disciplineGroups: [], disciplineMode: "unrestricted", experienceYears: null };
    const numericAlternative = parseQuantifiedExperienceMentions(clause)[0]?.path;
    const equivalent: DegreeRequirementPath = numericAlternative ?? { kind: "equivalent_experience", levels: [], disciplineGroups: [], disciplineMode: "unrestricted", experienceYears: explicitEquivalentExperienceYears(clause), ...(experienceKind ? { experienceKind } : {}), ...(equivalentExperienceSubject(clause) ? { experienceSubject: equivalentExperienceSubject(clause) } : {}) };
    return { status: "complete", groups: [[genericDegree, equivalent]], levels: [], fields: [], equivalent: true, allowRelatedDiscipline: false, disciplineMode: "unrestricted", issues: [] };
  }
  if (!markers.length && /\b(?:equivalent|comparable|substitute)\b[^.;\n]{0,100}\bexperience\b[^.;\n]{0,100}\bin\s+(?:place|lieu)\s+of\s+(?:a|an|the)\s+degree\b/i.test(clause)) {
    const experienceKind = /\bpractical experience\b/i.test(clause) ? "practical"
      : /\bresearch experience\b/i.test(clause) ? "research"
      : /\bprofessional experience\b/i.test(clause) ? "professional" : undefined;
    const genericDegree: DegreeRequirementPath = { kind: "degree", levels: [], disciplineGroups: [], disciplineMode: "unrestricted", experienceYears: null };
    const equivalent: DegreeRequirementPath = { kind: "equivalent_experience", levels: [], disciplineGroups: [], disciplineMode: "unrestricted", experienceYears: explicitEquivalentExperienceYears(clause), ...(experienceKind ? { experienceKind } : {}) };
    return { status: "complete", groups: [[genericDegree, equivalent]], levels: [], fields: [], equivalent: true, allowRelatedDiscipline: false, disciplineMode: "unrestricted", issues: [] };
  }
  if (!markers.length && trainingAlternative) {
    const path = trainingAlternative.path;
    const fields = path.disciplineGroups.flat();
    return {
      status: path.disciplineMode === "unresolved" ? "incomplete" : "complete",
      groups: [[path]], levels: [], fields, equivalent: true, allowRelatedDiscipline: path.disciplineMode === "related_open",
      disciplineMode: path.disciplineMode, issues: path.disciplineMode === "unresolved" ? ["The accepted training alternative does not specify a confidently comparable subject."] : [],
    };
  }
  if (!markers.length) return incompleteDegreeRequirement("The required degree level could not be parsed.");

  const disciplineByMarker = markers.map((marker, index) => {
    const end = markers[index + 1]?.start ?? clause.length;
    return parseDiscipline(stripQuantifiedExperienceAlternative(clause.slice(marker.end, end)));
  });
  const issues: string[] = [];
  if (disciplineByMarker.some((item) => item.mode === "unresolved")) issues.push("A discipline restriction was present but could not be parsed safely.");
  const groups: DegreeRequirementPath[][] = [];
  const markerGroupIndices: number[] = [];
  let currentGroup: DegreeRequirementPath[] = [];
  const first: DegreeRequirementPath = { kind: "degree", levels: [markers[0]!.level], disciplineGroups: disciplineByMarker[0]!.groups, disciplineMode: disciplineByMarker[0]!.mode, experienceYears: null, ...(markers[0]!.credentialTerms ? { credentialTerms: markers[0]!.credentialTerms } : {}) };
  currentGroup.push(first);
  groups.push(currentGroup);
  markerGroupIndices.push(0);

  for (let index = 1; index < markers.length; index += 1) {
    const previous = markers[index - 1]!;
    const marker = markers[index]!;
    const connector = clause.slice(previous.end, marker.start);
    const hasAnd = /\band\b/i.test(connector);
    let hasOr = /\bor\b/i.test(connector);
    // “A and either B or C” is an AND group followed by an OR group. The
    // `either` marker makes the scope unambiguous without splitting field lists.
    if (hasAnd && hasOr && /\bor\b[\s\S]*\)\s*and\b/i.test(connector)) hasOr = false;
    else if (hasAnd && hasOr && /\band\s+either\b/i.test(connector)) hasOr = false;
    else if (hasAnd && hasOr) {
      issues.push("A degree conjunction and alternative were interleaved without clear grouping.");
      continue;
    }
    if (hasAnd === hasOr) {
      issues.push("Multiple degree levels had an ambiguous relationship.");
      markerGroupIndices.push(groups.length - 1);
      continue;
    }
    const discipline = disciplineByMarker[index]!;
    let path: DegreeRequirementPath = { kind: "degree", levels: [marker.level], disciplineGroups: discipline.groups, disciplineMode: discipline.mode, experienceYears: null, ...(marker.credentialTerms ? { credentialTerms: marker.credentialTerms } : {}) };
    if (path.disciplineMode !== "unrestricted") {
      // A trailing shared field can follow multiple level markers joined by
      // either OR (alternative levels) or AND (conjoined degrees). Copy it
      // only to earlier paths whose intervening text had no field restriction.
      for (let priorIndex = 0; priorIndex < index; priorIndex += 1) {
        if (disciplineByMarker[priorIndex]?.mode !== "unrestricted") continue;
        const priorLevel = markers[priorIndex]!.level;
        for (const group of groups) for (const priorPath of group) {
          if (priorPath.kind === "degree" && priorPath.levels.length === 1 && priorPath.levels[0] === priorLevel && priorPath.disciplineMode === "unrestricted") {
            priorPath.disciplineGroups = discipline.groups;
            priorPath.disciplineMode = discipline.mode;
          }
        }
      }
    }
    if (hasAnd) {
      currentGroup = [path];
      groups.push(currentGroup);
      markerGroupIndices.push(groups.length - 1);
    } else {
      // Common wording such as “bachelor's or master's degree in Finance” puts
      // the shared field after the last degree marker. Apply it to both paths.
      if (path.disciplineMode === "unrestricted" && currentGroup.every((item) => item.disciplineMode === "unrestricted")) {
        const priorDiscipline = disciplineByMarker.slice(0, index).reverse().find((item) => item.mode !== "unrestricted");
        if (priorDiscipline) path = { ...path, disciplineGroups: priorDiscipline.groups, disciplineMode: priorDiscipline.mode };
      } else if (path.disciplineMode !== "unrestricted" && currentGroup.some((item) => item.disciplineMode === "unrestricted")) {
        currentGroup = currentGroup.map((item) => item.disciplineMode === "unrestricted"
          ? { ...item, disciplineGroups: path.disciplineGroups, disciplineMode: path.disciplineMode }
          : item);
        groups[groups.length - 1] = currentGroup;
      }
      currentGroup.push(path);
      markerGroupIndices.push(groups.length - 1);
    }
  }

  let wholeRequirementAlternatives: DegreeRequirementPath[] = [];
  if (trainingAlternative) {
    if (!trainingAlternative.path.disciplineGroups.length && /\b(?:equivalent|comparable|substitute)\b/i.test(clause)) {
      const degreeSubject = [...disciplineByMarker].reverse().find((item) => item.mode !== "unrestricted");
      if (degreeSubject) {
        trainingAlternative.path.disciplineGroups = degreeSubject.groups;
        trainingAlternative.path.disciplineMode = degreeSubject.mode;
      }
    }
    const targetGroup = trainingAlternative.groupIndex;
    if (trainingAlternative.scope === "whole") {
      wholeRequirementAlternatives = [trainingAlternative.path];
    } else if (groups.length === 1 || targetGroup !== null) {
      groups[targetGroup ?? groups.length - 1]?.push(trainingAlternative.path);
    } else {
      issues.push("The accepted training alternative has ambiguous scope across multiple AND-connected degree requirements.");
    }
  }
  const quantifiedAlternatives = parseQuantifiedDegreeExperienceAlternatives(clause, markers, markerGroupIndices, groups.length);
  const equivalentYears = explicitEquivalentExperienceYears(clause);
  const equivalent = /\bor\s+(?:(?:equivalent|comparable|substitute)\s+(?:[a-z][a-z-]*\s+){0,4}experience|(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\s+(?:of\s+)?(?:equivalent|comparable|substitute)\s+(?:[a-z][a-z-]*\s+){0,4}experience)\b/i.test(clause);
  if (equivalent) {
    const experienceKind = /\bpractical experience\b/i.test(clause) ? "practical"
      : /\bresearch experience\b/i.test(clause) ? "research"
      : /\bproduction experience\b/i.test(clause) ? "production"
      : /\bcommercial experience\b/i.test(clause) ? "commercial"
      : /\bindependent (?:project|software project) experience\b/i.test(clause) ? "independent_project"
      : /\bprofessional experience\b/i.test(clause) ? "professional" : undefined;
    const alternative: DegreeRequirementPath = { kind: "equivalent_experience", levels: [], disciplineGroups: [], disciplineMode: "unrestricted", experienceYears: equivalentYears, ...(experienceKind ? { experienceKind } : {}), ...(equivalentExperienceSubject(clause) ? { experienceSubject: equivalentExperienceSubject(clause) } : {}) };
    const explicitlyWholeAlternative = /\(\s*[^)]{1,1000}\)\s+or\s+(?:(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\s+of\s+)?(?:equivalent|comparable|substitute)\s+(?:[a-z][a-z-]*\s+){0,4}experience\b/i.test(clause) ||
      /\(\s*[^)]{1,1000}\)\s+or\s+\d{1,2}\s+years?\s+of\s+(?:equivalent|comparable|substitute)\s+(?:[a-z][a-z-]*\s+){0,4}experience\b/i.test(clause) ||
      /\bor\s+(?:equivalent|comparable|substitute)\s+(?:(?:professional|relevant|industry|work|full.time)\s+){0,3}experience\b[^.;\n]{0,100}\b(?:in lieu of|instead of|as an alternative to)\s+(?:all|both)\b/i.test(clause);
    if (groups.length > 1 && explicitlyWholeAlternative) wholeRequirementAlternatives = [alternative];
    else if (groups.length > 1 && !/\band\s+either\b[^.;\n]{0,250}\bor\s+(?:equivalent|comparable|substitute)\b/i.test(clause) && !/\([^)]*\bor\s+(?:equivalent|comparable|substitute)\s+[^)]*\)/i.test(clause)) {
      issues.push("The equivalent-experience alternative has ambiguous scope across multiple required degrees.");
    } else {
      groups[groups.length - 1]?.push(alternative);
    }
  }
  for (const item of quantifiedAlternatives) {
    if (item.wholeRequirement) {
      wholeRequirementAlternatives.push(item.path);
      continue;
    }
    if (item.groupIndex === null) {
      issues.push("A numeric experience alternative was detected, but its relationship to the degree requirement is ambiguous.");
      continue;
    }
    groups[item.groupIndex]?.push(item.path);
  }
  if (groups.reduce((count, group) => count + group.length, 0) + wholeRequirementAlternatives.length > MAX_DEGREE_PATHS) {
    return incompleteDegreeRequirement("The degree requirement exceeded the supported number of logical pathways.");
  }
  const allowRelatedDiscipline = disciplineByMarker.some((item) => item.related);
  const disciplineMode: DegreeDisciplineMode = issues.length ? "unresolved"
    : allowRelatedDiscipline ? "related_open"
    : disciplineByMarker.some((item) => item.mode === "explicit") ? "explicit" : "unrestricted";
  if (!issues.length && groups.some((group) => group.some((path) => path.disciplineMode === "unresolved"))) {
    issues.push("A discipline restriction was present but could not be parsed safely.");
  }
  return {
    status: issues.length ? "incomplete" : "complete", groups,
    levels: [...new Set(markers.map((marker) => marker.level))],
    fields: [...new Set(disciplineByMarker.flatMap((item) => item.groups.flat()))],
    equivalent: equivalent || quantifiedAlternatives.length > 0 || Boolean(trainingAlternative), allowRelatedDiscipline, disciplineMode, issues,
    ...(wholeRequirementAlternatives.length ? { wholeRequirementAlternatives } : {}),
  };
}

type TrainingAlternative = { path: DegreeRequirementPath; scope: "local" | "whole"; groupIndex: number | null };
function durationMonths(text: string): number | null {
  const numberWords: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };
  const compoundMonth = text.match(/\b(\d{1,2})\s*[- ]month(?:s)?\b/i);
  if (compoundMonth) return Number(compoundMonth[1]);
  const match = text.match(/\b(?:at least|minimum of|minimum|over|lasting|for)?\s*(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s*(months?|years?)\b/i);
  if (!match) return null;
  const amount = /^\d+$/.test(match[1]!) ? Number(match[1]) : numberWords[match[1]!.toLowerCase()];
  return amount === undefined ? null : amount * (/year/i.test(match[2]!) ? 12 : 1);
}

function isPreferredCredentialMention(text: string, end: number): boolean {
  const after = text.slice(end, Math.min(text.length, end + 100)).split(/[.;\n]/, 1)[0] ?? "";
  return /^\s*(?:(?:is|are|was|were)\s+)?(?:(?:strongly|highly|especially)\s+)?(?:preferred|desired|optional|a\s+plus|nice\s+to\s+have)\b/i.test(after) ||
    /^\s*(?:(?:is|are|was|were)\s+)?not\s+(?:required|mandatory|necessary)\b/i.test(after);
}

function hasExplicitCredentialAlternative(clause: string, start: number, end: number): boolean {
  const before = clause.slice(0, start);
  const after = clause.slice(end, Math.min(clause.length, end + 180));
  if (isPreferredCredentialMention(clause, end)) return false;

  // An OR is relevant only when it directly introduces the nondegree path.
  // A prior OR between disciplines cannot leak across intervening text.
  const immediateAlternative = /\b(?:or|unless)\s*(?:\(\s*)?(?:(?:a|an|the)\s+)?(?:(?:completed|accredited)\s+){0,2}(?:(?:\d{1,2}[- ](?:month|year)(?:s)?|one|two|three|four|five|six|seven|eight|nine|ten|twelve)[- ]+)?(?:(?:equivalent|comparable|relevant)\s+)?$/i.test(before);
  const eitherAlternative = /\band\s+either\b[^.;\n]{0,100}$/i.test(before) &&
    /^\s+or\s+(?:(?:a|an|the)\s+)?(?:bachelor|master|associate|doctoral|doctorate|ph\s*\.?d\.?|degree)\b/i.test(after);
  const explicitSubstitution = /\b(?:accepted|considered|treated)\s+(?:as\s+)?(?:an?\s+)?(?:equivalent|substitute)\s+(?:for|to)\s+(?:(?:the|a|an)\s+)?(?:degree|bachelor(?:'s)?|master(?:'s)?)\b|\bin\s+lieu\s+of\s+(?:(?:the|a|an)\s+)?(?:degree|bachelor(?:'s)?|master(?:'s)?)\b|\b(?:equivalent|substitute)\s+(?:for|to)\s+(?:(?:the|a|an)\s+)?(?:degree|bachelor(?:'s)?|master(?:'s)?)\b/i.test(after);
  const degreeBeforeAlternative = hasDegreeLanguage(before);
  const degreeOnEitherSideOfExplicitSubstitution = hasDegreeLanguage(before) || hasDegreeLanguage(after);
  return (degreeBeforeAlternative && (immediateAlternative || eitherAlternative)) || (degreeOnEitherSideOfExplicitSubstitution && explicitSubstitution);
}

function stripSeparatelyPreferredAlternatives(clause: string): string {
  return clause.replace(
    /(?:,\s*(?:and\s+)?|\b(?:and|or)\s+)(?:(?:a|an|the)\s+)?(?:(?:completed|accredited)\s+)?(?:professional\s+training|training\s+program|academic\s+certificate|certificate|certification|bootcamp|course|equivalent\s+(?:(?:professional|relevant|industry|work)\s+)?experience)\b[^.;\n]{0,100}?\b(?:(?:is|are|was|were)\s+)?(?:strongly\s+|highly\s+)?(?:preferred|desired|optional|nice\s+to\s+have)\b[^.;\n]*/ig,
    "",
  ).trim();
}

function unassessedMandatoryCredentialMentions(statement: string): string[] {
  const credentialPattern = /\b(?:professional\s+training|training\s+program|academic\s+certificate|certificate|certification|bootcamp|course)\b/ig;
  const mentions: string[] = [];
  for (const match of statement.matchAll(credentialPattern)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (isPreferredCredentialMention(statement, end) || hasExplicitCredentialAlternative(statement, start, end)) continue;
    mentions.push(match[0]);
  }
  return [...new Set(mentions)];
}

function parseExplicitTrainingAlternative(clause: string): TrainingAlternative | null {
  if (!/\b(?:degree|bachelor(?:'s)?|master(?:'s)?)\b/i.test(clause)) return null;
  const typePattern = /\b(?:professional\s+training|training\s+program|academic\s+certificate|certificate|certification|bootcamp|course|(?:equivalent|comparable|relevant)\s+education)\b/ig;
  for (const match of clause.matchAll(typePattern)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const before = clause.slice(0, start);
    const after = clause.slice(end, Math.min(clause.length, end + 180));
    if (!hasExplicitCredentialAlternative(clause, start, end)) continue;
    const rawType = match[0].toLowerCase();
    const acceptedTrainingType: NonNullable<DegreeRequirementPath["acceptedTrainingType"]> = /certificate|certification/.test(rawType)
      ? "certificate" : /bootcamp/.test(rawType) ? "bootcamp" : /course/.test(rawType) ? "course"
      : /education/.test(rawType) ? "education" : "professional_training";
    let subjectText = "";
    const subjectRemainder = after.replace(/\bin\s+lieu\s+of\b[\s\S]*$/i, "");
    const subjectMatch = subjectRemainder.match(/\b(?:in|of)\s+(?!lieu\b)(.+?)(?=\s+\b(?:accepted|equivalent|in lieu|instead|lasting|for at least|minimum|at least|completed|or|unless|when|if|degree)\b|[;.)]|$)/i);
    if (subjectMatch) subjectText = subjectMatch[1]!.trim();
    if (!subjectText) {
      const credentialSubject = before.match(/\b(?:academic\s+certificate|certificate|certification|professional\s+training|training\s+program|bootcamp|course)\s+(?:in|of)\s+([^.;\n]+?)\s*$/i);
      if (credentialSubject) subjectText = credentialSubject[1]!.trim();
    }
    if (!subjectText) {
      const beforeSubject = before.match(/\b(?:or|unless)\s+(?:(?:a|an)\s+)?(?:(?:completed|accredited)\s+)?(?:equivalent\s+)?([a-z][a-z0-9&/ -]{1,60}?)\s*$/i)?.[1]?.trim();
      if (beforeSubject && !/^(?:a|an|completed|accredited|equivalent)$/i.test(beforeSubject)) subjectText = beforeSubject;
    }
    const related = /\b(?:closely\s+|directly\s+|reasonably\s+)?related\s+(?:field|discipline|area|education)\b/i.test(after);
    const disciplineGroups = subjectText ? parseDiscipline(`in ${subjectText}`).groups : [];
    const disciplineMode: DegreeDisciplineMode = related ? "related_open" : /(?:equivalent|comparable|relevant)\s+education/i.test(rawType) && !subjectText ? "unresolved" : subjectText
      ? (disciplineGroups.length ? "explicit" : "unresolved") : "unrestricted";
    const duration = durationMonths(after);
    const scope: TrainingAlternative["scope"] = /\bin\s+lieu\s+of\s+(?:both|all)\b/i.test(after) ||
      /\([^)]{1,1000}\)\s+or\s+(?:a\s+)?(?:completed\s+)?(?:professional\s+training|training\s+program|certificate|certification|bootcamp|course)\b/i.test(clause)
      ? "whole" : "local";
    const markerPositions = [...clause.matchAll(new RegExp(DEGREE_LANGUAGE, "ig"))].map((item) => item.index ?? 0).filter((position) => !isReferencedCredential(clause, position));
    let groupIndex: number | null = null;
    if (markerPositions.length > 1 && scope === "local") {
      const trainingPosition = start;
      const depthAt = (position: number) => {
        let depth = 0;
        for (const char of clause.slice(0, position)) depth += char === "(" ? 1 : char === ")" ? -1 : 0;
        return depth;
      };
      const trainingDepth = depthAt(trainingPosition);
      const priorMarkerIndex = markerPositions.reduce((prior, position, index) => position < trainingPosition ? index : prior, -1);
      if (priorMarkerIndex >= 0 && trainingDepth > 0 && depthAt(markerPositions[priorMarkerIndex]!) === trainingDepth) {
        // The training is nested with the preceding degree path, e.g.
        // “A and (B or accepted training)”. Keep that OR local to B.
        let group = 0;
        for (let index = 1; index <= priorMarkerIndex; index += 1) {
          const between = clause.slice(markerPositions[index - 1]!, markerPositions[index]!);
          if (/\band\b/i.test(between) && !/\bor\b/i.test(between)) group += 1;
        }
        groupIndex = group;
      } else if (priorMarkerIndex >= 0 && /\band\s+either\b/i.test(clause.slice(markerPositions[0]!, trainingPosition)) && markerPositions.some((position) => position > trainingPosition)) {
        // “A and either training B or degree C”: retain the training path in
        // the alternative group introduced by `and either`.
        const group = [...clause.slice(0, trainingPosition).matchAll(/\band\b/gi)].length;
        groupIndex = Math.max(1, group);
      } else if (trainingDepth === 0 && /\)\s+or\b/i.test(clause.slice(0, trainingPosition))) {
        // A path after a closed parenthesized conjunction is a whole-requirement alternative.
        return { path: { kind: "equivalent_training", levels: [], disciplineGroups, disciplineMode, experienceYears: null, acceptedTrainingType, minimumDurationMonths: duration }, scope: "whole", groupIndex: null };
      }
    }
    return {
      path: { kind: "equivalent_training", levels: [], disciplineGroups, disciplineMode, experienceYears: null, acceptedTrainingType, minimumDurationMonths: duration },
      scope,
      groupIndex,
    };
  }
  return null;
}

/** Remove only unambiguous negative/preferred clauses; uncertain negation stays incomplete. */
function normalizeNegatedDegreeClauses(input: string): { clauses: string[]; ambiguous: boolean } {
  const parts = input.split(/\s*(?:;|\bbut\b|\bhowever\b)\s*/i)
    .flatMap(splitLocallyScopedDegreeConjunctions).map((part) => part.trim()).filter(Boolean);
  const clauses: string[] = [];
  let preferredQualificationSeen = false;
  for (const part of parts) {
    if (/\bnot\s+only\b/i.test(part)) { clauses.push(part); continue; }
    if (hasConditionalTrainingWaiver(part)) {
      clauses.push(rewriteConditionalTrainingWaiver(part));
      continue;
    }
    const degreeLike = hasDegreeLanguage(part);
    if (!degreeLike) {
      if (preferredQualificationSeen && /\bnot\s+(?:required|mandatory|necessary)\b/i.test(part)) continue;
      if (/\bnot\s+(?:necessarily\s+)?(?:required|mandatory|necessary)\b/i.test(part) && hasDegreeLanguage(input)) return { clauses: [], ambiguous: true };
      continue;
    }
    if (/\b(?:preferred|desired|optional)\b/i.test(part) && !/\b(?:required|mandatory|must have|minimum)\b/i.test(part)) {
      preferredQualificationSeen = true;
      continue;
    }
    const degreeTerm = new RegExp(`\\b${DEGREE_LANGUAGE}\\b`);
    if (hasDegreeLanguage(part) && (/^\s*(?:there\s+is\s+)?(?:no|zero)\b[^.;]{0,100}\b(?:required|mandatory|necessary|needed|requirement)\b/i.test(part) ||
      /^\s*neither\b[^.;]{0,160}\b(?:degree|bachelor|master|associate|doctorate|doctoral|ph\s*\.?d\.?|mba|bba|jd|llb|mbbs|md)\b[^.;]{0,50}\b(?:is|are)?\s*(?:required|mandatory|necessary)\b/i.test(part) ||
      /\bno\s+need\s+to\s+(?:hold|possess|have|obtain)\s+(?:an?\s+)?(?:academic\s+)?degree\b/i.test(part)) ||
      new RegExp(`${degreeTerm.source}[^.;]{0,100}\\b(?:(?:is|was)\\s+)?(?:not\\s+(?:required|mandatory|necessary)|isn't\\s+(?:required|mandatory|necessary)|wasn't\\s+(?:required|mandatory|necessary))\\b`, "i").test(part) ||
      /\bnot\s+(?:required|necessary)\s+to\s+(?:hold|possess|have|obtain)\s+(?:an?\s+)?(?:academic\s+)?degree\b/i.test(part)) continue;
    if (/\b(?:not|never|no longer)\b[^.;]{0,90}\b(?:degree|bachelor|master|associate|doctorate|doctoral|mba|bba|jd|llb|mbbs|md)\b/i.test(part) ||
      new RegExp(`${degreeTerm.source}[^.;]{0,90}\\b(?:may|might|could)\\s+not\\s+(?:be\\s+)?(?:required|mandatory|necessary)\\b`, "i").test(part) ||
      new RegExp(`${degreeTerm.source}[^.;]{0,90}\\bnot\\s+(?:necessarily|clearly|always|a\\s+requirement)\\b`, "i").test(part)) return { clauses: [], ambiguous: true };
    clauses.push(part);
  }
  return { clauses, ambiguous: false };
}

/** Split only when each side has its own credential and its own local polarity. */
function splitLocallyScopedDegreeConjunctions(input: string): string[] {
  const joins = [...input.matchAll(/\b(?:and|or)\b|,/gi)];
  if (!joins.length) return [input];
  const result: string[] = [];
  let cursor = 0;
  for (let index = 0; index < joins.length; index += 1) {
    const join = joins[index]!;
    const start = join.index ?? 0;
    const left = input.slice(cursor, start);
    const rightEnd = joins[index + 1]?.index ?? input.length;
    const right = input.slice(start + join[0].length, rightEnd);
    const bothAreIndependentClauses = hasDegreeLanguage(left) && hasDegreeLanguage(right) && hasLocalDegreePolarity(left) && hasLocalDegreePolarity(right);
    const oneSideIsExplicitlyNegated = /\b(?:not\s+(?:required|mandatory|necessary)|isn't\s+(?:required|mandatory|necessary)|no\s+(?:bachelor|master|associate|doctoral|ph\s*\.?d))\b/i.test(left) ||
      /\b(?:not\s+(?:required|mandatory|necessary)|isn't\s+(?:required|mandatory|necessary)|no\s+(?:bachelor|master|associate|doctoral|ph\s*\.?d))\b/i.test(right);
    const word = join[0].toLowerCase();
    if (bothAreIndependentClauses && (word === "and" || word === "," || oneSideIsExplicitlyNegated)) {
      result.push(left.trim());
      cursor = start + join[0].length;
    }
  }
  result.push(input.slice(cursor).trim());
  return result;
}

function hasLocalDegreePolarity(text: string): boolean {
  return /\b(?:required|mandatory|necessary|preferred|desired|optional|not\s+(?:required|mandatory|necessary)|isn't\s+(?:required|mandatory|necessary)|wasn't\s+(?:required|mandatory|necessary))\b/i.test(text);
}

function hasConditionalTrainingWaiver(text: string): boolean {
  return hasDegreeLanguage(text) && /\b(?:certificate|certification|professional\s+training|training\s+program|bootcamp|course)\b/i.test(text) &&
    /\b(?:degree|bachelor(?:'s)?|master(?:'s)?)\b[^.;\n]{0,120}\bnot\s+(?:required|mandatory|necessary)\b[^.;\n]{0,80}\b(?:if|when|unless)\b/i.test(text);
}

function rewriteConditionalTrainingWaiver(text: string): string {
  return text.replace(/\s+(?:(?:is|are|was|were)\s+)?not\s+(?:required|mandatory|necessary)\s+(?:if|when|unless)\b/i, " or ");
}

function incompleteDegreeRequirement(issue: string): ParsedDegreeRequirement {
  return { status: "incomplete", groups: [[{ kind: "degree", levels: [], disciplineGroups: [], disciplineMode: "unresolved", experienceYears: null }]], levels: [], fields: [], equivalent: false, allowRelatedDiscipline: false, disciplineMode: "unresolved", issues: [issue] };
}

function parseDiscipline(segment: string): ParsedDiscipline {
  let value = segment.trim();
  value = value.replace(/\s+and\s+either\b[\s\S]*$/i, "");
  value = value.replace(/\s+(?:or|and)\s+(?:comparable|equivalent|relevant)\s+education\b[\s\S]*$/i, "");
  // Clause scope ends at an explicitly conditional substitute; retaining this
  // suffix as part of the degree's field can manufacture a mismatching field.
  value = value.replace(/\s+(?:is\s+|are\s+)?(?:required|mandatory|necessary)\s+unless\b[\s\S]*$/i, "");
  value = value.replace(/\s+unless\s+(?:(?:a|an)\s+)?(?:(?:completed|accredited)\s+)?(?:equivalent\s+)?(?:[a-z][a-z/-]*\s+){0,4}(?:academic\s+certificate|certificate|certification|professional\s+training|training\s+program|bootcamp|course)\b[\s\S]*$/i, "");
  if (!value) return { mode: "unrestricted", groups: [], related: false };
  value = value.replace(/\bor\s+(?:equivalent|comparable|substitute)\s+(?:(?:professional|relevant|industry|work|full.time)\s+){0,3}experience\b[\s\S]*$/i, "");
  value = value.replace(/\s+(?:or|unless)\s+(?:(?:a|an)\s+)?(?:(?:completed|accredited)\s+)?(?:equivalent\s+)?(?:[a-z][a-z/-]*\s+){0,4}(?:academic\s+certificate|certificate|certification|professional\s+training|training\s+program|bootcamp|course)\b[\s\S]*$/i, "");
  value = value.replace(/\s+or\s+\d{1,2}\s+(?:years?)\s+(?:of\s+)?(?:equivalent|comparable|substitute)\b[\s\S]*$/i, "");
  value = value.replace(/\s*\)\s+or\s+(?:(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\s+of\s+)?(?:equivalent|comparable|substitute)\s+(?:(?:professional|relevant|industry|work|full.time|research|engineering|software|machine learning)\s+){0,3}experience\b[\s\S]*$/i, "");
  value = value.replace(/\s+(?:and|plus)\s+(?:(?:at least|minimum of|minimum)\s+)?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:\+\s*)?years?\s+(?:of\s+)?(?:professional|industry|research|production|relevant|work|engineering|software|machine learning)\s+experience\b[\s\S]*$/i, "");
  value = value.replace(/\s+(?:and|plus)\s+(?:(?:professional|industry|research|production|relevant|work|engineering|software|machine learning)\s+)?experience\s+(?:is\s+)?(?:required|mandatory)\b[\s\S]*$/i, "");
  value = value.replace(/[.;]+\s*$/, "").replace(/\s+(?:is|are)?\s*(?:required|mandatory|preferred|desired)\s*$/i, "").trim();
  value = value.replace(/^degree\b\s*/i, "").trim();
  if (/\b(?:in|of|majoring in)$/i.test(value)) return { mode: "unresolved", groups: [], related: false };
  if (!value) return { mode: "unrestricted", groups: [], related: false };
  if (/\b(?:any|all)\s+(?:academic\s+)?(?:field|discipline|major)\b/i.test(value)) return { mode: "unrestricted", groups: [], related: false };
  const relatedMatch = value.match(/(?:,|\bor\b|\band\b)?\s+(?:a|an)?\s*(?:closely\s+|directly\s+|reasonably\s+)?(?:related|relevant|similar|comparable)\s+(?:(?:quantitative|technical|analytical|scientific|engineering)\s+)?(?:field|discipline|area|major)\b[\s\S]*$/i);
  const related = Boolean(relatedMatch);
  if (relatedMatch?.index !== undefined) value = value.slice(0, relatedMatch.index).replace(/(?:,|\bor\b|\band\b)\s*$/i, "").trim();
  const clue = /\b(?:field|discipline|major|concentration|speciali[sz](?:ation|ing)|focus(?:ed)?|study)\b/i.test(segment);
  // Concentration/specialization wording is not equivalent to a primary field
  // in the current profile schema. Keep it unresolved until it can be compared
  // without collapsing a sub-field requirement into a broad major.
  if (/\b(?:concentration|speciali[sz](?:ation|ing)|focus(?:ed)?)\b/i.test(value)) {
    return { mode: "unresolved", groups: [], related: false };
  }
  const connector = /\b(?:major(?:ing)?\s+in|concentrat(?:ion|ed)\s+in|speciali[sz](?:ation|ing)\s+in|focus(?:ed)?\s+(?:in|on)|in)\s+/i.exec(value);
  if (!connector) {
    if (related) return { mode: "related_open", groups: [], related: true };
    return clue ? { mode: "unresolved", groups: [], related: false } : { mode: "unrestricted", groups: [], related: false };
  }
  const start = connector.index + connector[0].length;
  let fields = value.slice(start).trim();
  // Ignore trailing scaffolding between adjacent conjoined degree clauses.
  fields = fields.replace(/\s+and\s+\(?\s*(?:a|an)\s*$/i, "");
  fields = fields.replace(/\s+\b(?:and|or)\b\s*$/i, "").replace(/\s+(?:are|is)\s*$/i, "").replace(/^(?:are|is)\s+/i, "").replace(/[()\s]+$/g, "").trim();
  fields = fields.replace(/^(?:a|an|the)\s+/i, "").replace(/\b(?:field|discipline|area|major)\s*$/i, "").trim();
  if (!fields) return { mode: related ? "related_open" : "unresolved", groups: [], related };
  const alternatives = fields.split(/\s*,\s*|\s+or\s+|\s*\/\s*/i).map(cleanField).filter(Boolean);
  if (!alternatives.length || alternatives.length > MAX_DISCIPLINE_TERMS || alternatives.some((field) => /^(?:is|are|required|mandatory|preferred|desired|degree)$/i.test(field))) return { mode: "unresolved", groups: [], related };
  const hasListCommas = fields.includes(",") || /\bor\b/i.test(fields) || /\//.test(fields);
  const groups = hasListCommas ? [alternatives] : fields.split(/\s+and\s+/i).map(cleanField).filter(Boolean).map((item) => [item]);
  if (groups.length > MAX_DISCIPLINE_GROUPS) return { mode: "unresolved", groups: [], related: false };
  return { mode: related ? "related_open" : "explicit", groups, related };
}

function cleanField(value: string): string {
  return value.trim().replace(/^(?:(?:a|an|the|or|and)\s+)+/i, "").replace(/\b(?:field|discipline|area|major|degree)\b/gi, " ").replace(/\s+/g, " ").trim();
}

const degreeRequirement = parseDegreeRequirement;

function requirementFieldMode(requirement: ParsedDegreeRequirement | null | undefined): DegreeDisciplineMode {
  return requirement?.disciplineMode ?? "unrestricted";
}

function fieldSatisfies(field: string, program: string, requiredFields: string[], mode: DegreeDisciplineMode = requiredFields.length ? "explicit" : "unresolved"): boolean {
  if (mode === "unrestricted") return true;
  if (mode === "unresolved" || !requiredFields.length) return false;
  return requiredFields.some((item) => includesField(field, item) || includesField(program, item));
}

function fieldDefinitelyConflicts(field: string, program: string, requiredFields: string[], mode: DegreeDisciplineMode): boolean {
  return mode === "explicit" && Boolean(field.trim() || program.trim()) && requiredFields.length > 0 &&
    !requiredFields.some((item) => includesField(field, item) || includesField(program, item));
}

type CandidateTrainingFact = {
  kind: NonNullable<DegreeRequirementPath["acceptedTrainingType"]>;
  subject: string;
  durationMonths: number | null;
  completed: boolean;
  confirmed: boolean;
  evidence: string;
};
function trainingSubject(text: string): string {
  const match = text.match(/\b(?:certificate|certification|training|bootcamp|course|program)\b[^.;\n]{0,90}?\b(?:in|of)\s+([^.;,]+?)(?=\s+\b(?:accepted|equivalent|lasting|for at least|minimum|at least|completed|issued|awarded)\b|[;.]|$)/i);
  return match?.[1]?.trim() ?? "";
}
function candidateTrainingFacts(profile: CandidateProfileSnapshot): CandidateTrainingFact[] {
  const facts: CandidateTrainingFact[] = [];
  for (const item of profile.certifications) {
    const rawType = `${item.credentialType ?? ""} ${item.name}`.toLowerCase().replace(/[_-]+/g, " ");
    const kind: CandidateTrainingFact["kind"] | null = /certificate|certification/.test(rawType) ? "certificate"
      : /professional\s+training|training\s+program|training/.test(rawType) ? "professional_training"
      : /bootcamp/.test(rawType) ? "bootcamp" : /course/.test(rawType) ? "course" : null;
    if (!kind) continue;
    const explicitCompletion = /^(?:complete|completed|awarded|earned)$/i.test(item.completionStatus ?? "") || /\b(?:completed|awarded|earned)\b/i.test(item.name);
    // Confirmed awarded certifications are completed credentials; training is not
    // assumed complete unless the saved record or its confirmed name says so.
    const completed = explicitCompletion || kind === "certificate" && item.confirmed;
    facts.push({
      kind, subject: item.fieldOfStudy || trainingSubject(item.name),
      durationMonths: item.durationMonths ?? durationMonths(item.name), completed, confirmed: item.confirmed,
      evidence: `Confirmed profile credential: ${item.name}`,
    });
  }
  for (const item of profile.education) {
    const rawType = `${item.credentialType ?? ""} ${item.program}`.toLowerCase().replace(/[_-]+/g, " ");
    const kind: CandidateTrainingFact["kind"] | null = /certificate|certification/.test(rawType) ? "certificate"
      : /professional\s+training|training\s+program|training/.test(rawType) ? "professional_training"
      : /bootcamp/.test(rawType) ? "bootcamp" : /course/.test(rawType) ? "course" : null;
    if (!kind) continue;
    facts.push({
      kind, subject: item.fieldOfStudy || trainingSubject(item.program),
      durationMonths: item.durationMonths ?? durationMonths(item.program),
      completed: /^(?:completed|complete|awarded)$/i.test(item.completionStatus), confirmed: item.confirmed,
      evidence: `Confirmed completed profile education: ${item.program}`,
    });
  }
  return facts;
}

function isNondegreeEducation(item: CandidateProfileSnapshot["education"][number]): boolean {
  return /certificate|certification|bootcamp|coursework|professional training|training program|nondegree/i.test(`${item.credentialType ?? ""} ${item.program} ${item.institution}`);
}

function trainingPathStatus(path: DegreeRequirementPath, profile: CandidateProfileSnapshot): DegreePathOutcome {
  const facts = candidateTrainingFacts(profile).filter((fact) => fact.kind === path.acceptedTrainingType);
  for (const fact of facts) {
    if (!fact.confirmed || !fact.completed) continue;
    if (path.disciplineMode === "unresolved") continue;
    if (path.disciplineMode === "related_open") continue;
    if (path.disciplineGroups.length && (!fact.subject || !path.disciplineGroups.every((group) => group.some((item) => includesField(fact.subject, item))))) continue;
    if (path.minimumDurationMonths !== null && path.minimumDurationMonths !== undefined && (fact.durationMonths === null || fact.durationMonths < path.minimumDurationMonths)) continue;
    return {
      status: "eligible", reasonCode: "confirmed_degree_match", evidence: [fact.evidence],
      explanation: "A confirmed completed nondegree credential matches the employer's explicitly accepted alternative pathway.",
    };
  }
  return {
    status: "unknown", reasonCode: "alternative_path_unresolved", evidence: [],
    explanation: `The employer explicitly accepts a ${path.acceptedTrainingType?.replaceAll("_", " ") ?? "nondegree training"} alternative, but the available candidate record does not establish a confirmed completed match for its subject${path.minimumDurationMonths !== null && path.minimumDurationMonths !== undefined ? " and required duration" : ""}. The candidate has not confirmed a complete training history.`,
  };
}

function unresolvedAlternativeExplanation(paths: DegreeRequirementPath[]): string {
  const trainingTypes = [...new Set(paths.filter((path) => path.kind === "equivalent_training").map((path) => path.acceptedTrainingType?.replaceAll("_", " ") ?? "nondegree training"))];
  const experienceTypes = [...new Set(paths.filter((path) => path.kind === "equivalent_experience").map((path) => `${path.experienceKind?.replaceAll("_", " ") ?? "professional"} experience`))];
  if (trainingTypes.length && experienceTypes.length) return `The explicitly accepted ${trainingTypes.join(" or ")} and equivalent ${experienceTypes.join(" or ")} alternatives are not established by confirmed candidate evidence.`;
  if (trainingTypes.length) return `The explicitly accepted ${trainingTypes.join(" or ")} alternative is not established by confirmed candidate evidence.`;
  if (experienceTypes.length) return `The explicit equivalent ${experienceTypes.join(" or ")} alternative was not confirmed, and the degree pathway remains unresolved.`;
  return "The explicit equivalent-qualification alternative was not confirmed, and the degree pathway remains unresolved.";
}

type CandidateDegreeFact = { level: DegreeLevel; field: string; program: string; credentialText?: string; evidence: string; source: "profile" | "resume" };
type DegreePathOutcome = { status: EligibilityResult; reasonCode: EligibilityReasonCode; evidence: string[]; explanation: string };

function degreePathStatus(
  path: DegreeRequirementPath,
  profileFacts: CandidateDegreeFact[],
  resumeFacts: CandidateDegreeFact[],
  profileComplete: boolean,
  profileHasIncompleteDegree: boolean,
  profile: CandidateProfileSnapshot,
  resume: string,
  asOf: Date,
): DegreePathOutcome {
  if (path.kind === "equivalent_training") return trainingPathStatus(path, profile);
  if (path.kind === "equivalent_experience") {
    const years = path.experienceYears;
    // A bare “equivalent professional experience” alternative has no stated
    // threshold or subject, so generic tenure cannot prove equivalence. Keep
    // that pathway unresolved. Category-based practical/research/project paths
    // still require matching confirmed activity evidence.
    if ((years === null || years === 0) && path.experienceKind && path.experienceKind !== "professional") {
      const evidence = confirmedExperienceAlternative(profile, resume, path.experienceKind, path.experienceSubject ?? "");
      return evidence.length ? {
        status: "eligible", reasonCode: "equivalent_experience_match", evidence,
        explanation: `Confirmed ${path.experienceKind.replaceAll("_", " ")} activities satisfy the explicitly accepted alternative pathway.`,
      } : {
        status: "unknown", reasonCode: "alternative_path_unresolved", evidence: [],
        explanation: `The employer explicitly accepts equivalent ${path.experienceKind.replaceAll("_", " ")}, but confirmed candidate evidence does not establish that pathway.`,
      };
    }
    const subjectYears = path.experienceSubject ? confirmedScopedProfessionalRecordYears(profile, path.experienceSubject, asOf) : null;
    const datedProfessionalYears = !path.experienceSubject ? confirmedProfessionalRecordYears(profile, asOf) : null;
    const candidateYears = profile.professionalExperience.status === "confirmed" && profile.professionalExperience.years !== null
      ? profile.professionalExperience.years : datedProfessionalYears ?? extractExplicitProfessionalYears(resume);
    const countedYears = path.experienceSubject ? subjectYears : candidateYears;
    const status: EligibilityResult = years === null || countedYears === null || profile.professionalExperience.status === "contradicted"
      ? "unknown"
      // Calendar-year spans can be a fraction of a day below the average-year
      // conversion across leap-year boundaries; allow that representation error.
      : countedYears >= years || path.experienceSubject && countedYears + 0.01 >= years ? "eligible"
      : path.experienceSubject ? "unknown"
      : profile.professionalExperience.status === "confirmed" && profile.professionalExperience.years !== null ? "incompatible" : "unknown";
    return {
      status,
      reasonCode: status === "eligible" ? "equivalent_experience_match" : status === "incompatible" ? "confirmed_incompatibility" : "alternative_path_unresolved",
      evidence: status === "eligible" ? [`Confirmed${path.experienceSubject ? ` ${path.experienceSubject}` : ""} professional experience: ${countedYears} years`] : [],
      explanation: status === "eligible" ? "Confirmed professional experience satisfies the explicitly stated alternative pathway." : path.experienceSubject ? "The profile does not contain enough dated, confirmed employment evidence for the specialty named in this equivalent-experience pathway." : "The listing or candidate evidence does not establish this alternative pathway.",
    };
  }
  if (path.disciplineMode === "unresolved") return {
    status: "unknown", reasonCode: "degree_requirement_incomplete", evidence: [],
    explanation: "The listing contains a degree-field restriction that could not be parsed completely.",
  };
  const facts = profileComplete ? profileFacts : [...profileFacts, ...resumeFacts];
  if (!facts.length) {
    const status = profileComplete && !profileHasIncompleteDegree ? "incompatible" : "unknown";
    return {
      status, reasonCode: status === "incompatible" ? "confirmed_incompatibility" : "candidate_evidence_missing", evidence: [],
      explanation: status === "incompatible" ? "The candidate confirmed their completed degree history and no qualifying academic degree is recorded." : "There is not enough confirmed academic degree evidence to assess this requirement.",
    };
  }
  const outcomes = facts.map((fact): DegreePathOutcome => {
    if (path.credentialTerms?.length) {
      const program = canonicalCredential(`${fact.program} ${fact.field} ${fact.credentialText ?? ""}`);
      const exactCredential = path.credentialTerms.some((term) => program.includes(canonicalCredential(term)));
      return exactCredential ? {
        status: "eligible", reasonCode: "confirmed_degree_match", evidence: [fact.evidence],
        explanation: "The confirmed profile names the required professional degree credential; no cross-country level equivalence was assumed.",
      } : {
        status: profileComplete ? "incompatible" : "unknown",
        reasonCode: profileComplete ? "confirmed_incompatibility" : "candidate_evidence_missing", evidence: profileComplete ? [fact.evidence] : [],
        explanation: profileComplete ? "The confirmed education history does not contain the specifically required professional degree credential." : "The profile does not yet establish whether the specifically required professional degree credential is held.",
      };
    }
    if (fact.level === "unknown" || fact.level === "other") return {
      status: "unknown", reasonCode: "candidate_evidence_missing", evidence: [],
      explanation: "The candidate's confirmed education record does not establish an academic degree level for this requirement.",
    };
    if (path.levels.length && !path.levels.some((required) => isDegreeOrAbove(fact.level, required))) return {
      status: "incompatible", reasonCode: "confirmed_incompatibility", evidence: [],
      explanation: "The confirmed academic degree level is below every explicitly accepted degree level.",
    };
    if (path.disciplineMode === "unrestricted") return {
      status: "eligible", reasonCode: "confirmed_degree_match", evidence: [fact.evidence],
      explanation: "Confirmed completed academic degree evidence meets the stated level; no discipline restriction was specified.",
    };
    const fieldText = `${fact.field} ${fact.program}`.trim();
    if (!fieldText) return {
      status: "unknown", reasonCode: "candidate_evidence_missing", evidence: [],
      explanation: "The candidate's academic degree level is known, but the field of study is not recorded.",
    };
    const exact = path.disciplineGroups.length > 0 && path.disciplineGroups.every((group) => group.some((item) => includesField(fieldText, item)));
    if (exact) return {
      status: "eligible", reasonCode: "confirmed_discipline_match", evidence: [fact.evidence],
      explanation: "Confirmed degree level and field of study match an explicitly accepted discipline.",
    };
    const partiallyDocumentedConjunction = path.disciplineGroups.length > 1 &&
      path.disciplineGroups.some((group) => group.some((item) => includesField(fieldText, item)));
    if (partiallyDocumentedConjunction) return {
      status: "unknown", reasonCode: "candidate_evidence_missing", evidence: [fact.evidence],
      explanation: "The listing requires multiple disciplines, while the confirmed record names only part of the combination; the profile does not establish whether other majors or fields are absent.",
    };
    if (path.disciplineMode === "related_open") return {
      status: "unknown", reasonCode: "ambiguous_related_discipline", evidence: [fact.evidence],
      explanation: "The degree is not an exact named discipline; the employer's related-discipline language requires review.",
    };
    if (!profileComplete) return {
      status: "unknown", reasonCode: "candidate_evidence_missing", evidence: [fact.evidence],
      explanation: "This recorded degree does not match the named disciplines, but the candidate has not confirmed that their education history is complete.",
    };
    return {
      status: "incompatible", reasonCode: "confirmed_incompatibility", evidence: [fact.evidence],
      explanation: "The confirmed complete education history does not match any explicitly accepted discipline or alternative pathway.",
    };
  });
  const eligible = outcomes.find((item) => item.status === "eligible");
  if (eligible) return eligible;
  const unknown = outcomes.find((item) => item.status === "unknown");
  if (unknown) return unknown;
  if (path.disciplineMode === "related_open") return {
    status: "unknown", reasonCode: "ambiguous_related_discipline", evidence: [],
    explanation: "The employer accepts closely related disciplines, and relatedness cannot be established from an exact field match alone.",
  };
  if (profileHasIncompleteDegree) return {
    status: "unknown", reasonCode: "candidate_evidence_missing", evidence: outcomes.flatMap((item) => item.evidence),
    explanation: "An unconfirmed or incomplete candidate education record could affect this requirement and needs user review.",
  };
  return {
    status: "incompatible", reasonCode: "confirmed_incompatibility", evidence: outcomes.flatMap((item) => item.evidence),
    explanation: "Confirmed complete education evidence does not satisfy the explicitly named degree pathway.",
  };
}

function evaluateDegreeRequirement(
  requirement: ParsedDegreeRequirement,
  profileFacts: CandidateDegreeFact[],
  resumeFacts: CandidateDegreeFact[],
  profile: CandidateProfileSnapshot,
  profileHasIncompleteDegree: boolean,
  resume: string,
  asOf: Date,
): DegreePathOutcome {
  if (!requirement.groups.length || requirement.status === "incomplete") {
    return {
      status: "unknown", reasonCode: "degree_requirement_incomplete", evidence: [],
      explanation: "The mandatory degree requirement contains wording that could not be parsed completely.",
    };
  }
  const usedDegreeEvidence = new Set<string>();
  const groupResults = requirement.groups.map((group) => {
    const outcomes = group.map((path) => ({ path, result: degreePathStatus(path, profileFacts, resumeFacts, profile.educationHistoryComplete, profileHasIncompleteDegree, profile, resume, asOf) }));
    const eligible = outcomes.find(({ path, result }) => result.status === "eligible" &&
      (path.kind !== "degree" || !result.evidence.some((item) => usedDegreeEvidence.has(item))));
    if (eligible) {
      if (eligible.path.kind === "degree") for (const item of eligible.result.evidence) usedDegreeEvidence.add(item);
      return eligible.result;
    }
    const onlyReusedDegreeEvidence = outcomes.some(({ path, result }) => path.kind === "degree" && result.status === "eligible");
    if (onlyReusedDegreeEvidence) return {
      status: profile.educationHistoryComplete && !profileHasIncompleteDegree ? "incompatible" as const : "unknown" as const,
      reasonCode: profile.educationHistoryComplete && !profileHasIncompleteDegree ? "confirmed_incompatibility" as const : "candidate_evidence_missing" as const,
      evidence: [], explanation: "A single confirmed degree record cannot establish two separate AND-connected degree credentials.",
    };
    return outcomes.find(({ result }) => result.status === "unknown")?.result ?? outcomes[0]!.result;
  });
  if (requirement.wholeRequirementAlternatives?.length) {
    const degreePathSatisfied = groupResults.every((item) => item.status === "eligible");
    if (degreePathSatisfied) return groupResults[0]!;
    const alternatives = requirement.wholeRequirementAlternatives.map((path) => degreePathStatus(path, profileFacts, resumeFacts, profile.educationHistoryComplete, profileHasIncompleteDegree, profile, resume, asOf));
    const alternativeEligible = alternatives.find((item) => item.status === "eligible");
    if (alternativeEligible) return alternativeEligible;
    if (alternatives.some((item) => item.status === "unknown") || groupResults.some((item) => item.status === "unknown")) {
      return { ...(alternatives.find((item) => item.status === "unknown") ?? groupResults.find((item) => item.status === "unknown")!), reasonCode: "alternative_path_unresolved", explanation: unresolvedAlternativeExplanation(requirement.wholeRequirementAlternatives) };
    }
    return groupResults.find((item) => item.status === "incompatible") ?? alternatives[0]!;
  }
  if (groupResults.some((item) => item.status === "incompatible")) return groupResults.find((item) => item.status === "incompatible")!;
  if (groupResults.some((item) => item.status === "unknown")) {
    const unknown = groupResults.find((item) => item.status === "unknown")!;
    if (requirement.equivalent && unknown.reasonCode !== "degree_requirement_incomplete") {
      return { ...unknown, reasonCode: "alternative_path_unresolved", explanation: unresolvedAlternativeExplanation(requirement.groups.flat()) };
    }
    return unknown;
  }
  return groupResults[0] ?? {
    status: "unknown", reasonCode: "degree_requirement_incomplete", evidence: [],
    explanation: "The mandatory degree requirement contains wording that could not be parsed completely.",
  };
}

/** Returns a duration only when the listing syntactically connects it to the equivalence clause. */
function explicitEquivalentExperienceYears(clause: string): number | null {
  const number = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?:\\s*\\(\\s*(\\d{1,2})\\s*\\))?";
  const duration = `${number}\\s*\\+?\\s+years?`;
  const segments = clause.split(/[.;\n]+/).map((item) => item.trim()).filter(Boolean);
  for (const segment of segments) {
    const directlyBound = new RegExp(`\\b(?:equivalent|comparable|substitute)\\b[^,]{0,80}?\\bexperience\\b\\s*(?:\\(\\s*)?(?:(?:of|requiring|defined as|equal to)\\s*)?${duration}`, "i");
    const equivalentToDuration = new RegExp(`\\b(?:equivalent|comparable)\\b[^,]{0,40}?\\b(?:of|to)\\s+${duration}\\s+(?:(?:professional|relevant|industry|work|full.time|software|engineering)\\s+){1,4}experience\\b`, "i");
    const durationBeforeEquivalent = new RegExp(`\\b${duration}\\s+(?:of\\s+)?(?:equivalent|comparable|substitute)\\s+(?:[a-z][a-z-]*\\s+){0,4}experience\\b`, "i");
    const match = segment.match(directlyBound) ?? segment.match(equivalentToDuration) ?? segment.match(durationBeforeEquivalent);
    if (!match) continue;
    const numericToken = match[2] && /^\d+$/.test(match[2]) ? match[2] : match[1].toLowerCase();
    const years = /^\d+$/.test(numericToken) ? Number(numericToken) : ({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 } as Record<string, number>)[numericToken];
    if (Number.isInteger(years) && years >= 0 && years <= 50) return years;
  }
  return null;
}

function equivalentExperienceSubject(clause: string): string {
  const match = clause.match(/\b(?:equivalent|comparable|substitute)\s+((?:[a-z][a-z-]*\s+){1,4})experience\b/i);
  if (!match) return "";
  const generic = new Set(["professional", "relevant", "industry", "work", "full-time", "fulltime", "engineering", "software", "research"]);
  const terms = normalize(match[1]!).split(" ").filter((item) => item && !generic.has(item));
  return terms.length ? terms.join(" ") : "";
}

type QuantifiedExperienceMention = { start: number; end: number; path: DegreeRequirementPath };
function stripQuantifiedExperienceAlternative(text: string): string {
  return text.replace(/\bor\s+(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\s+(?:of\s+)?(?:[a-z][a-z-]*\s+){0,5}experience(?:\s+(?:in|with)\s+[^.;,()]+)?/ig, "");
}

function parseQuantifiedExperienceMentions(clause: string): QuantifiedExperienceMention[] {
  const mentions: QuantifiedExperienceMention[] = [];
  const numberWords: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const pattern = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\s+(?:of\s+)?((?:[a-z][a-z-]*\s+){0,5})experience(?:\s+(?:in|with)\s+([^.;,()]{1,80}))?/ig;
  for (const match of clause.matchAll(pattern)) {
    const token = match[1]!.toLowerCase();
    const years = /^\d+$/.test(token) ? Number(token) : numberWords[token];
    if (!Number.isInteger(years) || years < 1 || years > 50) continue;
    const qualifiers = `${match[2] ?? ""} ${match[3] ?? ""}`.toLowerCase().replace(/\b(?:of|the|a|an|relevant|equivalent|comparable|substitute|professional|research|practical|production|commercial|industry|work|full[ -]?time|software|engineering|experience)\b/g, " ").replace(/[^a-z0-9+#-]+/g, " ").trim();
    const phrase = match[0].toLowerCase();
    const kind: NonNullable<DegreeRequirementPath["experienceKind"]> = /\bresearch\b/.test(phrase) ? "research"
      : /\bpractical\b|hands[ -]?on/.test(phrase) ? "practical"
      : /\bproduction\b/.test(phrase) ? "production"
      : /\bcommercial\b/.test(phrase) ? "commercial"
      : /\bindependent\b/.test(phrase) ? "independent_project" : "professional";
    mentions.push({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length, path: {
      kind: "equivalent_experience", levels: [], disciplineGroups: [], disciplineMode: "unrestricted", experienceYears: years,
      experienceKind: kind, ...(qualifiers ? { experienceSubject: qualifiers } : {}),
    } });
  }
  return mentions;
}

function parseQuantifiedDegreeExperienceAlternatives(
  clause: string,
  markers: DegreeMarker[],
  markerGroupIndices: number[],
  groupCount: number,
): Array<{ path: DegreeRequirementPath; groupIndex: number | null; wholeRequirement: boolean }> {
  const output: Array<{ path: DegreeRequirementPath; groupIndex: number | null; wholeRequirement: boolean }> = [];
  const mentions = parseQuantifiedExperienceMentions(clause);
  for (const mention of mentions) {
    // Existing equivalent/comparable alternatives already have their own parser.
    if (/\b(?:equivalent|comparable|substitute)\b/.test(clause.slice(Math.max(0, mention.start - 90), mention.end + 10))) continue;
    const before = clause.slice(0, mention.start);
    const after = clause.slice(mention.end);
    const closingWhole = before.match(/\)\s*or\s*$/i);
    const openingWhole = after.match(/^\s*or\s*\(/i);
    if (groupCount > 1 && (closingWhole || openingWhole)) {
      const openIndex = closingWhole ? before.lastIndexOf("(") : mention.end + (openingWhole?.[0].toLowerCase().indexOf("(") ?? 0);
      const closeIndex = closingWhole ? mention.start - 1 : clause.indexOf(")", openIndex);
      const inside = openIndex >= 0 && closeIndex > openIndex ? clause.slice(openIndex, closeIndex + 1) : "";
      const degreeMarkersInside = markers.filter((marker) => marker.start > openIndex && marker.end < closeIndex).length;
      if (degreeMarkersInside > 1 && /\band\b/i.test(inside)) {
        output.push({ path: mention.path, groupIndex: null, wholeRequirement: true });
        continue;
      }
    }
    const priorIndex = markers.map((marker, index) => ({ marker, index })).filter(({ marker }) => marker.end <= mention.start).at(-1);
    const nextIndex = markers.map((marker, index) => ({ marker, index })).find(({ marker }) => marker.start >= mention.end);
    let selected: { marker: DegreeMarker; index: number; connector: string } | undefined;
    if (priorIndex) {
      const connector = clause.slice(priorIndex.marker.end, mention.start);
      if (/\bor\b/i.test(connector)) selected = { ...priorIndex, connector };
    }
    if (!selected && nextIndex) {
      const connector = clause.slice(mention.end, nextIndex.marker.start);
      if (/\bor\b/i.test(connector)) selected = { ...nextIndex, connector };
    }
    // Numeric experience in an AND-connected condition remains owned by the
    // experience evaluator; it is not an alternative merely because a degree
    // appears elsewhere in the same sentence.
    if (!selected) continue;
    const sharedOpen = selected ? clause.lastIndexOf("(", Math.max(selected.marker.start, mention.start)) : -1;
    const sharedClose = sharedOpen >= 0 ? clause.indexOf(")", sharedOpen) : -1;
    const sameExplicitGroup = selected !== undefined && sharedClose > sharedOpen && selected.marker.start > sharedOpen && mention.start > sharedOpen && mention.end <= sharedClose;
    if (selected && (!/\band\b/i.test(selected.connector) || sameExplicitGroup) && (groupCount === 1 || sameExplicitGroup)) {
      output.push({ path: mention.path, groupIndex: markerGroupIndices[selected.index] ?? null, wholeRequirement: false });
    } else {
      output.push({ path: mention.path, groupIndex: null, wholeRequirement: false });
    }
  }
  return output;
}

function resumeEducationFacts(resume: string): Array<{ level: DegreeLevel; field: string; program: string; evidence: string }> {
  const facts: Array<{ level: DegreeLevel; field: string; program: string; evidence: string }> = [];
  for (const line of resume.split(/[\r\n]+/).map((item) => item.trim()).filter(Boolean)) {
    // A PhD student/candidate is evidence of study, not an awarded doctorate.
    if (/\b(?:student|candidate|enrolled|pursuing|in progress|expected)\b/i.test(line)) continue;
    // Courses, certificates and bootcamps are not academic degree evidence.
    if (/\b(?:certificate|certification|bootcamp|coursework|professional training|training program)\b/i.test(line)) continue;
    for (const degree of degreePatterns) {
      const match = degree.pattern.exec(line);
      if (!match) continue;
      const afterMarker = line.slice(match.index + match[0].length).replace(/^\s*[.·-]\s*/, "");
      const namedField = afterMarker.match(/^\s*(?:in|of|majoring in)\s+([^,|;]+?)(?:\s*[,|;]|$)/i)?.[1]?.trim();
      const abbreviatedDegree = /^(?:b|m|a)\s*\.?\s*(?:s|a|sc|eng|tech|com|as|aas|ed|ph|pa|phil)\s*\.?$/i.test(match[0]) || /^mba$/i.test(match[0]);
      const field = namedField ?? (abbreviatedDegree ? afterMarker.replace(/\s+(?:degree|graduated|completed)\b.*$/i, "").trim() : "");
      facts.push({ level: degree.level, field, program: line, evidence: line.slice(0, 240) });
      break;
    }
  }
  return facts;
}

function profileEducationFacts(records: CandidateProfileSnapshot["education"]): CandidateDegreeFact[] {
  const facts: CandidateDegreeFact[] = [];
  for (const item of records) {
    const evidence = `Confirmed profile education: ${item.program || item.degreeLevel}; field ${item.fieldOfStudy || "not recorded"}`;
    const markers: Array<{ level: DegreeLevel; start: number; end: number }> = [];
    for (const degree of degreePatterns) {
      const pattern = new RegExp(degree.pattern.source, `${degree.pattern.flags.replace("g", "")}g`);
      for (const match of item.program.matchAll(pattern)) {
        const start = match.index ?? 0;
        const end = start + match[0].length;
        if (!markers.some((marker) => start < marker.end && end > marker.start)) markers.push({ level: degree.level, start, end });
      }
    }
    markers.sort((a, b) => a.start - b.start);
    if (markers.length > 1) {
      const segments = markers.map((marker, index) => item.program.slice(marker.start, markers[index + 1]?.start ?? item.program.length));
      // “Bachelor of Arts” and “Master of Science” name credential types,
      // not majors. Only explicit study/major wording establishes a field.
      const parsedFields = segments.map((segment) => segment.match(/\b(?:in|majoring in)\s+(.+?)\s*$/i)?.[1]?.replace(/\s+and\s*$/i, "").trim() ?? "");
      const sharedField = /\bboth\b/i.test(item.program) && parsedFields.filter(Boolean).length === 1 ? parsedFields.find(Boolean) ?? "" : "";
      for (let index = 0; index < markers.length; index += 1) {
        const marker = markers[index]!;
        const segment = segments[index]!;
        const field = parsedFields[index] || sharedField;
        facts.push({ level: marker.level, field, program: field, credentialText: segment.trim(), evidence: `Confirmed profile education: ${segment.trim()}; field ${field || "not recorded for this credential"}`, source: "profile" });
      }
    } else {
      facts.push({ level: item.degreeLevel, field: item.fieldOfStudy, program: item.program, evidence, source: "profile" });
    }
  }
  return facts;
}

function mandatoryDegreeStatements(description: string, extracted: string[]): string[] {
  const statements = [...extracted];
  const lines = description.split(/\r?\n/);
  const heading = /^\s*(?:(?:required|minimum|mandatory)\s+(?:education|degree)(?:\s+requirements?)?|education(?:\s+requirements?)?\s+(?:required|mandatory|minimum))\s*:\s*(.*)$/i;
  const nextHeading = /^\s*(?:preferred|desired|optional|required|minimum|mandatory|qualifications?|requirements?)\b[^\n:]*:/i;
  for (let index = 0; index < lines.length; index += 1) {
    // The generic qualification splitter treats periods in B.A./M.S. as
    // sentence boundaries. Reassemble only a whole line with both a credential
    // mention and explicit requirement language, then leave parsing to the
    // same bounded degree parser.
    const wholeLine = lines[index]!.replace(/^\s*[-*•]\s*/, "").trim();
    const splitByAbbreviationPunctuation = /\b(?:B|M|A)\s*\.\s*(?:A|S|Sc|Eng|Tech|Com)\.?\b|\bLL\s*\.\s*M\.?\b/i.test(wholeLine);
    if (splitByAbbreviationPunctuation && hasDegreeLanguage(wholeLine) && /\b(?:required|mandatory|minimum|must have|not required|not mandatory)\b/i.test(wholeLine) &&
      parseDegreeRequirement(wholeLine) && !statements.includes(wholeLine)) statements.push(wholeLine);
    const match = lines[index]!.match(heading);
    if (!match) continue;
    const parts = [match[1]?.trim() ?? ""];
    for (let offset = 1; offset <= 4 && index + offset < lines.length; offset += 1) {
      const line = lines[index + offset]!.trim();
      if (!line || nextHeading.test(line)) break;
      parts.push(line.replace(/^[-*•]\s*/, ""));
    }
    const statement = parts.filter(Boolean).join(" ").trim();
    if (statement && parseDegreeRequirement(statement) && !statements.includes(statement)) statements.push(statement);
  }
  return statements;
}

function dateValue(value: string): Date | null {
  if (/^\d{4}$/.test(value)) return new Date(`${value}-07-01T00:00:00.000Z`);
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date;
}

function recentWindow(clause: string): number | null {
  const numeric = clause.match(/\b(?:within|in)\s+(?:the\s+)?(?:past|last|previous)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\b/i) ??
    clause.match(/\b(?:graduated|degree)\s+(?:within|in)\s+(?:the\s+)?(?:past|last|previous)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\b/i);
  const wordYears: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  if (numeric) return /^\d+$/.test(numeric[1]) ? Number(numeric[1]) : wordYears[numeric[1].toLowerCase()];
  const months = clause.match(/\b(?:within|no more than|not more than)\s+(\d{1,3})\s+months?\s+(?:ago|before)\b/i) ??
    clause.match(/\b(?:earned|received|completed|graduated)\b[^.;\n]{0,80}\b(?:within|no more than|not more than)\s+(\d{1,3})\s+months?\b/i);
  return months ? Number(months[1]) / 12 : null;
}

const yearsSince = (asOf: Date, date: Date) => (asOf.valueOf() - date.valueOf()) / 31_557_600_000;

function currentEnrollmentRequirement(text: string): boolean {
  return /\b(?:currently enrolled|currently pursuing|current(?:ly)?\s+(?:enrolled|pursuing|student)|must (?:currently\s+)?(?:be\s+)?enrolled|(?:required|need(?:s)?|expected) to be enrolled|actively pursuing|students? currently pursuing)\b/i.test(text);
}

function recentGraduateRequirement(text: string): boolean {
  return /\b(?:recent(?:ly)? graduated|recent graduates?|graduated within|graduated in the last|degree (?:was|has been) awarded within|(?:earned|received|completed) (?:(?:the|that) )?(?:required )?degree (?:no more than|within))\b/i.test(text);
}

function eligibilityCheck(kind: EligibilityCheck["kind"], status: EligibilityResult, requirement: string, evidence: string[], alternatives?: string[], reasonCode?: EligibilityReasonCode, explanation?: string): EligibilityCheck {
  return {
    kind, status, requirement, evidence: [...new Set(evidence.filter(Boolean))].slice(0, 6),
    ...(alternatives?.length ? { alternatives } : {}),
    ...(reasonCode ? { reasonCode } : {}), ...(explanation ? { explanation } : {}),
  };
}

/** Deterministic, evidence-backed mandatory eligibility assessment. Preferred statements are never used here. */
export function assessMandatoryEligibility(
  description: string,
  resume: string,
  profile: CandidateProfileSnapshot,
  asOf = new Date(),
  providerMetadata?: Record<string, unknown>,
): MandatoryEligibilityAssessment {
  const qualifications = extractQualifications(description);
  const mandatory = mandatoryDegreeStatements(description, qualifications.mandatoryStatements)
    .filter((line) => hasDegreeLanguage(line) && !/\b(?:such as|for example|for instance|e\.g\.?|illustrative examples?)\b/i.test(line));
  const profileEducation = profile.education.filter((item) => item.confirmed);
  const completedEducation = profileEducation.filter((item) => /^(?:completed|complete|awarded)$/i.test(item.completionStatus));
  const profileFacts: CandidateDegreeFact[] = profileEducationFacts(completedEducation.filter((item) => !isNondegreeEducation(item)));
  const resumeFacts: CandidateDegreeFact[] = resumeEducationFacts(resume).map((item) => ({ ...item, source: "resume" }));
  const profileHasIncompleteDegree = profile.education.some((item) => {
    if (isNondegreeEducation(item)) return false;
    const completed = /^(?:completed|complete|awarded)$/i.test(item.completionStatus);
    const degreeLike = item.degreeLevel !== "unknown" || /\b(?:degree|bachelor|master|associate|doctorate|doctoral|ph\s*\.?\s*d\.?)\b/i.test(item.program);
    return degreeLike && (!item.confirmed || !completed);
  });
  const checks: EligibilityCheck[] = [];

  for (const statement of mandatory) {
    const req = degreeRequirement(statement);
    if (!req || req.status === "not_required" || currentEnrollmentRequirement(statement) || recentGraduateRequirement(statement)) continue;
    const outcome = evaluateDegreeRequirement(req, profileFacts, resumeFacts, profile, profileHasIncompleteDegree, resume, asOf);
    const paths = [...req.groups.flat(), ...(req.wholeRequirementAlternatives ?? [])];
    const alternatives = req.equivalent ? [
      ...(paths.some((path) => path.kind === "degree") ? ["required degree pathway"] : []),
      ...paths.filter((path) => path.kind === "equivalent_experience").map((path) => path.experienceYears !== null
        ? `equivalent ${path.experienceKind?.replaceAll("_", " ") ?? "professional"} experience (${path.experienceYears} years)` : `equivalent ${path.experienceKind?.replaceAll("_", " ") ?? "professional"} experience (duration not explicitly connected)`),
      ...paths.filter((path) => path.kind === "equivalent_training").map((path) => `employer-accepted ${path.acceptedTrainingType?.replaceAll("_", " ") ?? "nondegree education"} alternative`),
    ] : undefined;
    checks.push(eligibilityCheck("degree", outcome.status, statement, outcome.evidence, alternatives, outcome.reasonCode, outcome.explanation));
  }

  // This evaluator can validate nondegree credentials only when they are
  // explicitly scoped as alternatives to a parsed degree requirement. A
  // separately mandatory certificate/training credential is retained as
  // unresolved instead of being silently omitted from eligibility.
  for (const statement of qualifications.mandatoryStatements) {
    if (hasDegreeLanguage(statement) || !unassessedMandatoryCredentialMentions(statement).length) continue;
    checks.push(eligibilityCheck(
      "degree", "unknown", statement, [], undefined, "alternative_path_unresolved",
      "The listing contains a mandatory nondegree credential, but this evaluator cannot verify its full requirements yet; user review is required.",
    ));
  }

  const enrollmentStatements = mandatory.filter(currentEnrollmentRequirement);
  const recentStatements = mandatory.filter(recentGraduateRequirement);
  const combinedCurrentOrRecent = mandatory.some((line) => currentEnrollmentRequirement(line) && recentGraduateRequirement(line) && /\bor\b/i.test(line));
  if (combinedCurrentOrRecent) {
    const combinedStatement = mandatory.find((line) => currentEnrollmentRequirement(line) && recentGraduateRequirement(line)) ?? "";
    const combinedRequirement = degreeRequirement(combinedStatement);
    const current = profile.currentEnrollment;
    const currentRecord = profileEducation.find((item) => item.enrollmentStatus === "current" && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(item.degreeLevel, level))) && fieldSatisfies(item.fieldOfStudy, item.program, combinedRequirement?.fields ?? [], requirementFieldMode(combinedRequirement)));
    const currentLevel = current.degreeLevel !== "unknown" ? current.degreeLevel : currentRecord?.degreeLevel ?? "unknown";
    const currentField = current.fieldOfStudy || currentRecord?.fieldOfStudy || "";
    const currentRecordMatches = Boolean(currentRecord && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(currentRecord.degreeLevel, level))) && fieldSatisfies(currentRecord.fieldOfStudy, currentRecord.program, combinedRequirement?.fields ?? [], requirementFieldMode(combinedRequirement)));
    const currentRecordConflicts = current.status === "contradicted" && currentRecordMatches || current.status === "confirmed" && Boolean(profileEducation.some((item) => item.enrollmentStatus === "not_enrolled" && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(item.degreeLevel, level))) && fieldSatisfies(item.fieldOfStudy, item.program, combinedRequirement?.fields ?? [], requirementFieldMode(combinedRequirement))));
    const currentConfirmed = current.status === "confirmed" || Boolean(currentRecord);
    const currentDegreeMatches = !currentRecordConflicts && currentConfirmed && combinedRequirement?.status !== "incomplete" && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(currentLevel, level))) && fieldSatisfies(currentField, currentRecord?.program ?? "", combinedRequirement?.fields ?? [], requirementFieldMode(combinedRequirement));
    const recent = profile.recentGraduate;
    const recentRecord = profileEducation.find((item) => item.graduationDate && item.completionStatus === "completed" && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(item.degreeLevel, level))) && fieldSatisfies(item.fieldOfStudy, item.program, combinedRequirement?.fields ?? [], requirementFieldMode(combinedRequirement)));
    const recentLevel = recent.degreeLevel !== "unknown" ? recent.degreeLevel : recentRecord?.degreeLevel ?? "unknown";
    const recentField = recent.fieldOfStudy || recentRecord?.fieldOfStudy || "";
    const recentDateText = recent.graduationDate || recentRecord?.graduationDate || "";
    const recentRecordMatches = Boolean(recentRecord && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(recentRecord.degreeLevel, level))) && fieldSatisfies(recentRecord.fieldOfStudy, recentRecord.program, combinedRequirement?.fields ?? [], requirementFieldMode(combinedRequirement)));
    const window = recentWindow(combinedStatement);
    const gradDate = dateValue(recentDateText);
    const age = gradDate ? yearsSince(asOf, gradDate) : null;
    const recentRecordIsWithinWindow = recentRecordMatches && gradDate !== null && age !== null && age >= 0 && (window === null || age <= window);
    const recentRecordConflicts = recent.status === "contradicted" && recentRecordIsWithinWindow || recent.status === "confirmed" && recentRecordMatches && gradDate !== null && age !== null && age >= 0 && window !== null && age > window;
    const recentConfirmed = recent.status === "confirmed" || Boolean(recentRecord);
    const recentDateMatches = !recentRecordConflicts && recent.status !== "contradicted" && recentConfirmed && gradDate !== null && age !== null && age >= 0 &&
      (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(recentLevel, level))) &&
      combinedRequirement?.status !== "incomplete" && fieldSatisfies(recentField, recentRecord?.program ?? "", combinedRequirement?.fields ?? [], requirementFieldMode(combinedRequirement)) &&
      (window === null || age <= window);
    const currentAlternative: EligibilityResult = currentRecordConflicts ? "unknown"
      : currentDegreeMatches ? "eligible"
      : current.status === "contradicted" ? "incompatible"
      : current.status === "confirmed" && combinedRequirement?.status !== "incomplete" && currentLevel !== "unknown" && (!combinedRequirement?.levels.length || !combinedRequirement.levels.some((level) => isDegreeOrAbove(currentLevel, level)) || fieldDefinitelyConflicts(currentField, currentRecord?.program ?? "", combinedRequirement?.fields ?? [], requirementFieldMode(combinedRequirement))) ? "incompatible"
      : "unknown";
    const recentAlternative: EligibilityResult = recentRecordConflicts ? "unknown"
      : recentDateMatches ? "eligible"
      : recent.status === "contradicted" ? "incompatible"
      : recent.status === "confirmed" && gradDate !== null && age !== null && age >= 0 && window !== null && age > window ? "incompatible"
      : recent.status === "confirmed" && combinedRequirement?.status !== "incomplete" && recentLevel !== "unknown" && (!combinedRequirement?.levels.length || !combinedRequirement.levels.some((level) => isDegreeOrAbove(recentLevel, level)) || fieldDefinitelyConflicts(recentField, recentRecord?.program ?? "", combinedRequirement?.fields ?? [], requirementFieldMode(combinedRequirement))) ? "incompatible"
      : "unknown";
    const status: EligibilityResult = currentAlternative === "eligible" || recentAlternative === "eligible" ? "eligible"
      : currentAlternative === "unknown" || recentAlternative === "unknown" ? "unknown" : "incompatible";
    checks.push(eligibilityCheck("current_enrollment", status, mandatory.find(currentEnrollmentRequirement) ?? "Current student or recent graduate", [
      ...(currentDegreeMatches ? ["Confirmed current enrollment"] : []), ...(recentDateMatches ? [`Confirmed graduation date ${recent.graduationDate}`] : []),
    ], ["currently enrolled", "recently graduated"]));
  } else {
    for (const statement of enrollmentStatements) {
      const claim = profile.currentEnrollment;
      const currentRecord = profileEducation.find((item) => item.enrollmentStatus === "current");
      const req = degreeRequirement(statement);
      const level = claim.degreeLevel !== "unknown" ? claim.degreeLevel : currentRecord?.degreeLevel ?? "unknown";
      const field = claim.fieldOfStudy || currentRecord?.fieldOfStudy || "";
      const confirmed = claim.status === "confirmed" || Boolean(currentRecord);
      const levelMatches = !req?.levels.length || req.levels.some((needed) => isDegreeOrAbove(level, needed));
      const fieldMatches = fieldSatisfies(field, currentRecord?.program ?? "", req?.fields ?? [], requirementFieldMode(req));
      const explicitNotEnrolled = claim.status === "contradicted";
      const contradictoryRecords = profileEducation.some((item) => item.enrollmentStatus === "not_enrolled" &&
        (!req?.levels.length || req.levels.some((needed) => isDegreeOrAbove(item.degreeLevel, needed))) &&
        fieldSatisfies(item.fieldOfStudy, item.program, req?.fields ?? [], requirementFieldMode(req)));
      const recordConflicts = (explicitNotEnrolled && Boolean(currentRecord) && levelMatches && fieldMatches) ||
        (claim.status === "confirmed" && contradictoryRecords);
      const knownFieldConflict = fieldDefinitelyConflicts(field, currentRecord?.program ?? "", req?.fields ?? [], requirementFieldMode(req));
      const status: EligibilityResult = recordConflicts ? "unknown"
        : explicitNotEnrolled ? "incompatible"
        : confirmed && req?.status !== "incomplete" && levelMatches && fieldMatches ? "eligible"
        : confirmed && req?.status !== "incomplete" && level !== "unknown" && (!levelMatches || knownFieldConflict) ? "incompatible" : "unknown";
      checks.push(eligibilityCheck("current_enrollment", status, statement, recordConflicts ? ["Conflicting confirmed enrollment declarations require review"] : confirmed ? [`Confirmed current enrollment at ${level} level${field ? ` in ${field}` : ""}`] : claim.status === "contradicted" ? ["User explicitly confirmed not currently enrolled"] : []));
    }
    for (const statement of recentStatements) {
      const claim = profile.recentGraduate;
      const recentRecord = completedEducation.find((item) => item.graduationDate);
      const req = degreeRequirement(statement);
      const level = claim.degreeLevel !== "unknown" ? claim.degreeLevel : recentRecord?.degreeLevel ?? "unknown";
      const field = claim.fieldOfStudy || recentRecord?.fieldOfStudy || "";
      const graduationDate = claim.graduationDate || recentRecord?.graduationDate || "";
      const confirmed = claim.status === "confirmed" || Boolean(recentRecord);
      const degreeMatches = req?.status !== "incomplete" && (!req?.levels.length || req.levels.some((required) => isDegreeOrAbove(level, required))) && fieldSatisfies(field, recentRecord?.program ?? "", req?.fields ?? [], requirementFieldMode(req));
      const date = dateValue(graduationDate);
      const window = recentWindow(statement);
      const age = date ? yearsSince(asOf, date) : null;
      const dateMatches = date !== null && age !== null && age >= 0 && (window === null || age <= window);
      const status: EligibilityResult = claim.status === "contradicted" ? "incompatible"
        : confirmed && degreeMatches && dateMatches ? "eligible"
        : confirmed && (req?.status !== "incomplete" && (level !== "unknown" && (req?.levels.length ? !req.levels.some((required) => isDegreeOrAbove(level, required)) : false) || fieldDefinitelyConflicts(field, recentRecord?.program ?? "", req?.fields ?? [], requirementFieldMode(req))) || date !== null && !dateMatches) ? "incompatible" : "unknown";
      checks.push(eligibilityCheck("recent_graduate", status, statement, confirmed ? [`Confirmed graduation date ${graduationDate}`] : claim.status === "contradicted" ? ["User explicitly confirmed not a recent graduate"] : []));
    }
  }

  const degreeSubstitutionStatements = mandatory.filter((statement) => degreeRequirement(statement)?.equivalent === true);
  for (const requirement of assessExperienceEligibility(description, resume, profile, asOf, degreeSubstitutionStatements)) {
    checks.push(eligibilityCheck(
      "professional_experience",
      requirement.status,
      requirement.requirement,
      requirement.evidence,
      undefined,
      requirement.status === "eligible" ? "confirmed_experience_match" : requirement.status === "incompatible" ? "confirmed_incompatibility" : "experience_requirement_unresolved",
      requirement.explanation,
    ));
  }

  checks.push(...assessFederalEligibility(description, providerMetadata, profile));

  const boundedChecks = checks.length > 30 ? [
    ...checks.slice(0, 29),
    eligibilityCheck(
      "professional_experience", "unknown", "Additional mandatory qualifications require review", [], undefined,
      "experience_requirement_unresolved",
      "The listing contains more qualification checks than can be represented safely; omitted requirements are not treated as satisfied.",
    ),
  ] : checks;
  const conflicts = boundedChecks.filter((item) => item.status === "incompatible").map((item) => item.requirement);
  const unresolved = boundedChecks.filter((item) => item.status === "unknown").map((item) => item.requirement);
  const status: EligibilityResult = conflicts.length ? "incompatible" : unresolved.length ? "unknown" : boundedChecks.length ? "eligible" : "not_required";
  return { status, checks: boundedChecks, conflicts, unresolved };
}

/**
 * Federal declarations are read only from the authenticated, validated profile.
 * Résumé text is intentionally never inspected for citizenship, veteran status,
 * federal employment status, or clearance.
 */
function assessFederalEligibility(
  description: string,
  metadata: Record<string, unknown> | undefined,
  profile: CandidateProfileSnapshot,
): EligibilityCheck[] {
  if (!metadata || metadata.provider !== "usajobs") return [];
  const checks: EligibilityCheck[] = [];
  const federal = profile.federalEligibility;
  const who = typeof metadata.whoMayApply === "string" ? metadata.whoMayApply.trim() : "";
  const publicScope = /\bpublic\b|open to the public/i.test(who);
  const citizenshipScope = /\b(?:u\.?\s*s\.?|united states)\s+citizens?\b/i.test(who) ||
    /\b(?:must be|only|citizenship is)\b[^.\n]{0,80}\b(?:u\.?\s*s\.?|united states)\s+citi(?:zen|zens)\b/i.test(description) ||
    /\b(?:u\.?\s*s\.?|united states)\s+citi(?:zen|zens)\s+(?:or|and)\s+(?:non[ -]?citizens?|lawful permanent residents?|nationals?)\b/i.test(description);
  const scopeIncludesNationals = /\b(?:u\.?\s*s\.?|united states)\s+citi(?:zen|zens)\s+(?:and|or)\s+nationals?\b/i.test(`${who}\n${description}`);
  const explicitResidentException = /\b(?:lawful )?permanent residents?\b[^.\n]{0,120}\b(?:may apply|eligible|except|accepted|qualify)\b|\b(?:may apply|eligible|accepted|qualify)\b[^.\n]{0,120}\b(?:lawful )?permanent residents?\b|\bciti(?:zen|zens)\b[^.\n]{0,80}\b(?:or|except)\s+(?:lawful )?permanent residents?\b/i.test(description);
  const explicitAuthorizedException = /\bnon[ -]?citizens?\b[^.\n]{0,120}\b(?:may apply|eligible|except|accepted|qualify)\b|\b(?:may apply|eligible|accepted|qualify)\b[^.\n]{0,120}\bnon[ -]?citizens?\b/i.test(description);
  if (citizenshipScope) {
    const status: EligibilityResult = federal.citizenship === "us_citizen" ? "eligible"
      : federal.citizenship === "us_national" && scopeIncludesNationals ? "eligible"
      : federal.citizenship === "us_national" ? "unknown"
      : federal.citizenship === "permanent_resident" && explicitResidentException ? "eligible"
      : federal.citizenship === "other_authorized" && explicitAuthorizedException ? "eligible"
      : federal.citizenship === "permanent_resident" || federal.citizenship === "other_authorized" || federal.citizenship === "not_eligible" ? "incompatible"
      : "unknown";
    checks.push(eligibilityCheck("citizenship", status,
      `USAJOBS announcement lists applicant scope: ${who}`,
      status === "eligible" ? ["Candidate explicitly confirmed this profile declaration"]
        : status === "incompatible" ? ["Candidate explicitly declared a conflicting eligibility status"] : []));
  }

  const paths = Array.isArray(metadata.hiringPaths)
    ? metadata.hiringPaths.filter((value): value is string => typeof value === "string").map((value) => value.trim()).filter(Boolean)
    : [];
  const candidatePaths = paths.length ? paths : who && !publicScope && !citizenshipScope ? [who] : [];
  if (candidatePaths.length && !candidatePaths.some((path) => /\bpublic|open to the public\b/i.test(path))) {
    const alternatives = candidatePaths.map((path) => hiringPathStatus(path, profile) ??
      eligibilityCheck("hiring_path", "unknown", path, []));
    if (!alternatives.length) {
      checks.push(eligibilityCheck("hiring_path", "unknown", `USAJOBS hiring paths: ${paths.join("; ")}`, []));
    } else {
      const eligible = alternatives.filter((item) => item.status === "eligible");
      const unresolved = alternatives.filter((item) => item.status === "unknown");
      const status: EligibilityResult = eligible.length ? "eligible" : unresolved.length ? "unknown" : "incompatible";
      checks.push(eligibilityCheck("hiring_path", status, `At least one listed USAJOBS hiring path must apply: ${candidatePaths.join("; ")}`,
        eligible.length ? ["Candidate explicitly confirmed a compatible profile declaration"]
          : status === "incompatible" ? ["Candidate explicitly confirmed none of the recognized listed paths"] : []));
    }
  }

  const clearanceRequired = metadata.securityClearanceRequired === true ||
    (typeof metadata.securityClearance === "string" && !/^(?:not required|none|no clearance required)$/i.test(metadata.securityClearance.trim()));
  if (clearanceRequired) {
    const level = typeof metadata.securityClearance === "string" ? metadata.securityClearance : "";
    const activeRequired = metadata.securityClearanceRequired === true ||
      /\b(?:must|must already|currently|required to)\s+(?:hold|possess|have)\b[^.\n]{0,100}\bclearance\b|\bactive\s+(?:secret|top secret|ts\/sci|sci)?\s*clearance\s+(?:is )?required\b/i.test(description);
    const requiredLevel = clearanceLevel(level);
    const candidateLevel = clearanceLevel(federal.clearance);
    const status: EligibilityResult = !activeRequired ? "unknown"
      : federal.clearance === "unknown" || federal.clearance === "other" ? "unknown"
      : federal.clearance === "none" ? "incompatible"
      : requiredLevel === null ? "unknown"
      : candidateLevel === null ? "unknown"
      : candidateLevel >= requiredLevel ? "eligible" : "incompatible";
    checks.push(eligibilityCheck("security_clearance", status,
      `Announcement clearance requirement: ${level || "clearance required; level not stated"}`,
      status === "eligible" ? ["Candidate explicitly confirmed a clearance declaration"]
        : status === "incompatible" ? ["Candidate explicitly declared that the active required level is not held"] : []));
  }
  return checks;
}

function hiringPathStatus(path: string, profile: CandidateProfileSnapshot): EligibilityCheck | null {
  if (/\bveteran|veterans\b/i.test(path)) {
    return eligibilityCheck("hiring_path", profile.federalEligibility.veteran === "veteran" ? "eligible"
      : profile.federalEligibility.veteran === "not_veteran" ? "incompatible" : "unknown", path, []);
  }
  if (/\b(?:student|students|intern)\b/i.test(path)) {
    return eligibilityCheck("hiring_path", profile.currentEnrollment.status === "confirmed" ? "eligible"
      : profile.currentEnrollment.status === "contradicted" ? "incompatible" : "unknown", path, []);
  }
  if (/\b(?:recent graduate|graduates|graduate)\b/i.test(path)) {
    return eligibilityCheck("hiring_path", profile.recentGraduate.status === "confirmed" ? "eligible"
      : profile.recentGraduate.status === "contradicted" ? "incompatible" : "unknown", path, []);
  }
  if (/\b(?:federal employees?|federal employment|status candidates?|competitive service|excepted service|agency employees?)\b/i.test(path)) {
    return eligibilityCheck("federal_employment", profile.federalEligibility.federalEmployment === "current_or_former" ? "eligible"
      : profile.federalEligibility.federalEmployment === "none" ? "incompatible" : "unknown", path, []);
  }
  return null;
}

function clearanceLevel(value: string): number | null {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (/\b(?:sci|sensitive compartmented information)\b/.test(normalized)) return 4;
  if (/\b(?:top secret|ts)\b/.test(normalized)) return 3;
  if (/\bsecret\b/.test(normalized)) return 2;
  if (/\bconfidential\b/.test(normalized)) return 1;
  return null;
}
