import { extractExperienceRequirements, extractExplicitExperienceYears, extractExplicitProfessionalYears, extractQualifications } from "./fit.ts";
import type { CandidateProfileSnapshot, DegreeLevel } from "./profile-evidence.ts";

export type EligibilityResult = "eligible" | "incompatible" | "unknown" | "not_required";
export type EligibilityCheck = {
  kind: "degree" | "field_of_study" | "current_enrollment" | "recent_graduate" | "professional_experience" | "equivalent_experience" | "citizenship" | "hiring_path" | "federal_employment" | "security_clearance";
  status: EligibilityResult;
  requirement: string;
  evidence: string[];
  alternatives?: string[];
};
export type MandatoryEligibilityAssessment = {
  status: EligibilityResult;
  checks: EligibilityCheck[];
  conflicts: string[];
  unresolved: string[];
};

const degreePatterns: Array<{ level: DegreeLevel; pattern: RegExp; label: string }> = [
  { level: "doctoral", pattern: /\b(?:ph\s*\.?\s*d\.?|doctorate|doctoral(?: degree| program| student| candidate)?)\b/i, label: "doctoral degree" },
  { level: "masters", pattern: /\b(?:master(?:'s)?|m\s*\.?\s*s\.?|m\s*\.?\s*a\.?)\b/i, label: "master's degree" },
  { level: "bachelors", pattern: /\b(?:bachelor(?:'s)?|b\s*\.?\s*s\.?|b\s*\.?\s*a\.?)\b/i, label: "bachelor's degree" },
  { level: "associate", pattern: /\b(?:associate(?:'s)? degree|a\s*\.?\s*a\.?)\b/i, label: "associate degree" },
];
const levelRank: Record<DegreeLevel, number> = { unknown: 0, other: 0, associate: 1, bachelors: 2, masters: 3, doctoral: 4 };
const isDegreeOrAbove = (candidate: DegreeLevel, required: DegreeLevel) => levelRank[candidate] >= levelRank[required] && levelRank[candidate] > 0;
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const includesField = (candidate: string, requirement: string) => {
  const left = normalize(candidate);
  const right = normalize(requirement);
  return Boolean(right && new RegExp(`(?:^| )${right.replace(/\s+/g, "\\s+")}(?: |$)`, "i").test(left));
};

function degreeRequirement(clause: string): { levels: DegreeLevel[]; fields: string[]; equivalent: boolean } | null {
  const hits = degreePatterns.filter((item) => item.pattern.test(clause));
  if (!hits.length) return null;
  const degreeStart = Math.min(...hits.map((item) => clause.search(item.pattern)).filter((index) => index >= 0));
  const tail = clause.slice(degreeStart);
  const fieldMatch = tail.match(/\b(?:degree|ph\s*\.?\s*d\.?|doctorate|doctoral|master(?:'s)?|bachelor(?:'s)?|associate(?:'s)?)\b[^.;\n]{0,24}?\b(?:in|of|majoring in)\s+([^.;\n]+)/i);
  const fields = fieldMatch ? fieldMatch[1]
    .replace(/\b(?:or|and)\s+(?:(?:equivalent|comparable|substitute|related|relevant|a)\s+){1,3}(?:(?:professional|relevant|industry|work|full.time)\s+){0,3}(?:experience|field)\b.*$/i, "")
    .split(/\s+or\s+|\s*\/\s*|,\s*/i).map((value) => value.replace(/\b(?:a|an|the|related|relevant|discipline|field|major|degree)\b/gi, " ").trim()).filter(Boolean) : [];
  return { levels: [...new Set(hits.map((item) => item.level))], fields, equivalent: /\b(?:or|and)\s+(?:equivalent|comparable|substitute)\s+(?:(?:professional|relevant|industry|work|full.time)\s+){0,3}experience\b/i.test(clause) };
}

/** Returns a duration only when the listing syntactically connects it to the equivalence clause. */
function explicitEquivalentExperienceYears(clause: string): number | null {
  const number = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?:\\s*\\(\\s*(\\d{1,2})\\s*\\))?";
  const duration = `${number}\\s*\\+?\\s+years?`;
  const segments = clause.split(/[.;\n]+/).map((item) => item.trim()).filter(Boolean);
  for (const segment of segments) {
    const directlyBound = new RegExp(`\\b(?:equivalent|comparable|substitute)\\b[^,]{0,80}?\\bexperience\\b\\s*(?:\\(\\s*)?(?:(?:of|requiring|defined as|equal to)\\s*)?${duration}`, "i");
    const equivalentToDuration = new RegExp(`\\b(?:equivalent|comparable)\\b[^,]{0,40}?\\b(?:of|to)\\s+${duration}\\s+(?:(?:professional|relevant|industry|work|full.time|software|engineering)\\s+){1,4}experience\\b`, "i");
    const match = segment.match(directlyBound) ?? segment.match(equivalentToDuration);
    if (!match) continue;
    const numericToken = match[2] && /^\d+$/.test(match[2]) ? match[2] : match[1].toLowerCase();
    const years = /^\d+$/.test(numericToken) ? Number(numericToken) : ({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 } as Record<string, number>)[numericToken];
    if (Number.isInteger(years) && years >= 0 && years <= 50) return years;
  }
  return null;
}

function resumeEducationFacts(resume: string): Array<{ level: DegreeLevel; field: string; evidence: string }> {
  const facts: Array<{ level: DegreeLevel; field: string; evidence: string }> = [];
  for (const line of resume.split(/[\r\n]+/).map((item) => item.trim()).filter(Boolean)) {
    // A PhD student/candidate is evidence of study, not an awarded doctorate.
    if (/\b(?:student|candidate|enrolled|pursuing|in progress|expected)\b/i.test(line)) continue;
    for (const degree of degreePatterns) {
      const match = degree.pattern.exec(line);
      if (!match) continue;
      const field = line.slice(match.index + match[0].length).match(/^\s*(?:in|of|majoring in)\s+([^,|;]+?)(?:\s*[,|;]|$)/i)?.[1]?.trim() ?? "";
      facts.push({ level: degree.level, field, evidence: line.slice(0, 240) });
      break;
    }
  }
  return facts;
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

function eligibilityCheck(kind: EligibilityCheck["kind"], status: EligibilityResult, requirement: string, evidence: string[], alternatives?: string[]): EligibilityCheck {
  return { kind, status, requirement, evidence: [...new Set(evidence.filter(Boolean))].slice(0, 6), ...(alternatives?.length ? { alternatives } : {}) };
}

function fieldSatisfies(field: string, program: string, requiredFields: string[]): boolean {
  return !requiredFields.length || requiredFields.some((item) => includesField(field, item) || includesField(program, item));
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
  const mandatory = qualifications.mandatoryStatements.filter((line) => !/\b(?:such as|for example|for instance|e\.g\.?|illustrative examples?)\b/i.test(line));
  const profileEducation = profile.education.filter((item) => item.confirmed);
  const completedEducation = profileEducation.filter((item) => /^(?:completed|complete|awarded)$/i.test(item.completionStatus));
  const resumeFacts = resumeEducationFacts(resume);
  const checks: EligibilityCheck[] = [];

  for (const statement of mandatory) {
    const req = degreeRequirement(statement);
    if (!req || currentEnrollmentRequirement(statement) || recentGraduateRequirement(statement)) continue;
    const degreeMatches = completedEducation.filter((item) => req.levels.some((level) => isDegreeOrAbove(item.degreeLevel, level)));
    const resumeMatches = resumeFacts.filter((item) => req.levels.some((level) => isDegreeOrAbove(item.level, level)));
    const matchingProfileField = degreeMatches.filter((item) => fieldSatisfies(item.fieldOfStudy, item.program, req.fields));
    const matchingResumeField = resumeMatches.filter((item) => fieldSatisfies(item.field, "", req.fields));
    const fieldMatches = [...matchingProfileField.map((item) => `Confirmed profile education: ${item.program || item.degreeLevel}; field ${item.fieldOfStudy || "not recorded"}`), ...matchingResumeField.map((item) => `Selected résumé: ${item.evidence}`)];
    const degreeMatchesAny = matchingProfileField.length > 0 || matchingResumeField.length > 0;
    const equivalentRequirement = req.equivalent;
    const alternativeExperience = equivalentRequirement ? explicitEquivalentExperienceYears(statement) : null;
    const professionalYears = profile.professionalExperience.status === "confirmed" ? profile.professionalExperience.years : extractExplicitProfessionalYears(resume);
    // A user-confirmed complete profile history is authoritative for eligibility;
    // a conflicting résumé text match cannot silently override that declaration.
    const completeHistoryConflict = profile.educationHistoryComplete && !matchingProfileField.length;
    const degreePath: EligibilityResult = completeHistoryConflict ? "incompatible" : degreeMatchesAny ? "eligible" : "unknown";
    const equivalencePath: EligibilityResult = !equivalentRequirement ? "not_required"
      : alternativeExperience === null || professionalYears === null || profile.professionalExperience.status === "contradicted" ? "unknown"
      : professionalYears >= alternativeExperience ? "eligible" : profile.educationHistoryComplete ? "incompatible" : "unknown";
    const status: EligibilityResult = degreePath === "eligible" || equivalencePath === "eligible" ? "eligible"
      : degreePath === "unknown" || equivalencePath === "unknown" ? "unknown" : "incompatible";
    const alternatives = equivalentRequirement ? ["required degree", alternativeExperience === null
      ? "equivalent professional experience (duration not explicitly connected)"
      : `equivalent professional experience (${alternativeExperience} years)`] : undefined;
    checks.push(eligibilityCheck("degree", status, statement, fieldMatches.length ? fieldMatches : completeHistoryConflict ? ["User confirmed completed education history and no matching degree is listed"] : [], alternatives));
  }

  const enrollmentStatements = mandatory.filter(currentEnrollmentRequirement);
  const recentStatements = mandatory.filter(recentGraduateRequirement);
  const combinedCurrentOrRecent = mandatory.some((line) => currentEnrollmentRequirement(line) && recentGraduateRequirement(line) && /\bor\b/i.test(line));
  if (combinedCurrentOrRecent) {
    const combinedStatement = mandatory.find((line) => currentEnrollmentRequirement(line) && recentGraduateRequirement(line)) ?? "";
    const combinedRequirement = degreeRequirement(combinedStatement);
    const current = profile.currentEnrollment;
    const currentRecord = profileEducation.find((item) => item.enrollmentStatus === "current" && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(item.degreeLevel, level))) && fieldSatisfies(item.fieldOfStudy, item.program, combinedRequirement?.fields ?? []));
    const currentLevel = current.degreeLevel !== "unknown" ? current.degreeLevel : currentRecord?.degreeLevel ?? "unknown";
    const currentField = current.fieldOfStudy || currentRecord?.fieldOfStudy || "";
    const currentRecordMatches = Boolean(currentRecord && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(currentRecord.degreeLevel, level))) && fieldSatisfies(currentRecord.fieldOfStudy, currentRecord.program, combinedRequirement?.fields ?? []));
    const currentRecordConflicts = current.status === "contradicted" && currentRecordMatches || current.status === "confirmed" && Boolean(profileEducation.some((item) => item.enrollmentStatus === "not_enrolled" && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(item.degreeLevel, level))) && fieldSatisfies(item.fieldOfStudy, item.program, combinedRequirement?.fields ?? [])));
    const currentConfirmed = current.status === "confirmed" || Boolean(currentRecord);
    const currentDegreeMatches = !currentRecordConflicts && currentConfirmed && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(currentLevel, level))) && fieldSatisfies(currentField, currentRecord?.program ?? "", combinedRequirement?.fields ?? []);
    const recent = profile.recentGraduate;
    const recentRecord = profileEducation.find((item) => item.graduationDate && item.completionStatus === "completed" && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(item.degreeLevel, level))) && fieldSatisfies(item.fieldOfStudy, item.program, combinedRequirement?.fields ?? []));
    const recentLevel = recent.degreeLevel !== "unknown" ? recent.degreeLevel : recentRecord?.degreeLevel ?? "unknown";
    const recentField = recent.fieldOfStudy || recentRecord?.fieldOfStudy || "";
    const recentDateText = recent.graduationDate || recentRecord?.graduationDate || "";
    const recentRecordMatches = Boolean(recentRecord && (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(recentRecord.degreeLevel, level))) && fieldSatisfies(recentRecord.fieldOfStudy, recentRecord.program, combinedRequirement?.fields ?? []));
    const window = recentWindow(combinedStatement);
    const gradDate = dateValue(recentDateText);
    const age = gradDate ? yearsSince(asOf, gradDate) : null;
    const recentRecordIsWithinWindow = recentRecordMatches && gradDate !== null && age !== null && age >= 0 && (window === null || age <= window);
    const recentRecordConflicts = recent.status === "contradicted" && recentRecordIsWithinWindow || recent.status === "confirmed" && recentRecordMatches && gradDate !== null && age !== null && age >= 0 && window !== null && age > window;
    const recentConfirmed = recent.status === "confirmed" || Boolean(recentRecord);
    const recentDateMatches = !recentRecordConflicts && recent.status !== "contradicted" && recentConfirmed && gradDate !== null && age !== null && age >= 0 &&
      (!combinedRequirement?.levels.length || combinedRequirement.levels.some((level) => isDegreeOrAbove(recentLevel, level))) &&
      fieldSatisfies(recentField, recentRecord?.program ?? "", combinedRequirement?.fields ?? []) &&
      (window === null || age <= window);
    const currentAlternative: EligibilityResult = currentRecordConflicts ? "unknown"
      : currentDegreeMatches ? "eligible"
      : current.status === "contradicted" ? "incompatible"
      : current.status === "confirmed" && currentLevel !== "unknown" && (!combinedRequirement?.levels.length || !combinedRequirement.levels.some((level) => isDegreeOrAbove(currentLevel, level)) || !fieldSatisfies(currentField, currentRecord?.program ?? "", combinedRequirement?.fields ?? [])) ? "incompatible"
      : "unknown";
    const recentAlternative: EligibilityResult = recentRecordConflicts ? "unknown"
      : recentDateMatches ? "eligible"
      : recent.status === "contradicted" ? "incompatible"
      : recent.status === "confirmed" && gradDate !== null && age !== null && age >= 0 && window !== null && age > window ? "incompatible"
      : recent.status === "confirmed" && recentLevel !== "unknown" && (!combinedRequirement?.levels.length || !combinedRequirement.levels.some((level) => isDegreeOrAbove(recentLevel, level)) || !fieldSatisfies(recentField, recentRecord?.program ?? "", combinedRequirement?.fields ?? [])) ? "incompatible"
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
      const fieldMatches = fieldSatisfies(field, currentRecord?.program ?? "", req?.fields ?? []);
      const explicitNotEnrolled = claim.status === "contradicted";
      const contradictoryRecords = profileEducation.some((item) => item.enrollmentStatus === "not_enrolled" &&
        (!req?.levels.length || req.levels.some((needed) => isDegreeOrAbove(item.degreeLevel, needed))) &&
        fieldSatisfies(item.fieldOfStudy, item.program, req?.fields ?? []));
      const recordConflicts = (explicitNotEnrolled && Boolean(currentRecord) && levelMatches && fieldMatches) ||
        (claim.status === "confirmed" && contradictoryRecords);
      const status: EligibilityResult = recordConflicts ? "unknown"
        : explicitNotEnrolled ? "incompatible"
        : confirmed && levelMatches && fieldMatches ? "eligible"
        : confirmed && level !== "unknown" && (!levelMatches || !fieldMatches) ? "incompatible" : "unknown";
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
      const degreeMatches = (!req?.levels.length || req.levels.some((required) => isDegreeOrAbove(level, required))) && fieldSatisfies(field, recentRecord?.program ?? "", req?.fields ?? []);
      const date = dateValue(graduationDate);
      const window = recentWindow(statement);
      const age = date ? yearsSince(asOf, date) : null;
      const dateMatches = date !== null && age !== null && age >= 0 && (window === null || age <= window);
      const status: EligibilityResult = claim.status === "contradicted" ? "incompatible"
        : confirmed && degreeMatches && dateMatches ? "eligible"
        : confirmed && (level !== "unknown" && !degreeMatches || date !== null && !dateMatches) ? "incompatible" : "unknown";
      checks.push(eligibilityCheck("recent_graduate", status, statement, confirmed ? [`Confirmed graduation date ${graduationDate}`] : claim.status === "contradicted" ? ["User explicitly confirmed not a recent graduate"] : []));
    }
  }

  const experience = extractExperienceRequirements(description);
  const requiredYears = experience.records.filter((item) => item.section === "required" &&
    (item.scope === "professional" || item.scope === "general" || item.scope === "production") &&
    !mandatory.some((statement) => /\b(?:equivalent|comparable|substitute)\b[^.;\n]{0,100}\bexperience\b/i.test(statement) &&
      explicitEquivalentExperienceYears(statement) !== null && statement.includes(item.evidence)));
  const declaredYears = profile.professionalExperience.status === "confirmed" ? profile.professionalExperience.years : extractExplicitProfessionalYears(resume);
  for (const requirement of requiredYears) {
    const evidenceYears = requirement.scope === "production" ? extractExplicitExperienceYears(resume, "production")
      : requirement.scope === "professional" ? declaredYears : null;
    const status: EligibilityResult = requirement.scope === "professional" && profile.professionalExperience.status === "contradicted" ? "incompatible"
      : evidenceYears === null ? "unknown" : evidenceYears >= requirement.years ? "eligible" : "incompatible";
    checks.push(eligibilityCheck("professional_experience", status,
      `${requirement.years}${requirement.maximumYears === null ? "" : `–${requirement.maximumYears}`}${requirement.plus ? "+" : ""} years ${requirement.scope} experience`,
      evidenceYears === null ? [] : [`${requirement.scope === "production" ? "Selected résumé" : profile.professionalExperience.status === "confirmed" ? "Confirmed profile" : "Selected résumé"}: ${evidenceYears} years`]));
  }

  checks.push(...assessFederalEligibility(description, providerMetadata, profile));

  const conflicts = checks.filter((item) => item.status === "incompatible").map((item) => item.requirement);
  const unresolved = checks.filter((item) => item.status === "unknown").map((item) => item.requirement);
  const status: EligibilityResult = conflicts.length ? "incompatible" : unresolved.length ? "unknown" : checks.length ? "eligible" : "not_required";
  return { status, checks, conflicts, unresolved };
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
