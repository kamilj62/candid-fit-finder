import { extractExperienceRequirements, extractExplicitExperienceYears, extractExplicitProfessionalYears, extractQualifications } from "./fit.ts";
import type { CandidateProfileSnapshot } from "./profile-evidence.ts";

export type ExperienceEligibilityStatus = "eligible" | "incompatible" | "unknown";
export type ExperienceEligibilityOutcome = {
  status: ExperienceEligibilityStatus;
  requirement: string;
  evidence: string[];
  explanation: string;
};
type ExperienceKind = "professional" | "practical" | "research" | "production" | "commercial" | "domain" | "independent_project" | "general";
type RecordEvidence = { text: string; title: string; type: string; start: string; end: string; source: "profile" | "resume" };
const experienceWords = /\b(?:experience|experienced|hands[ -]?on|practical|research|production systems?|commercial|industry background|demonstrated|professional (?:software )?(?:engineering|development)|record of (?:professional )?(?:software )?(?:engineering|development))\b/i;
const noRequirement = /\b(?:no\s+(?:prior\s+)?(?:professional\s+|work\s+|relevant\s+)?experience\s+(?:is\s+)?(?:required|necessary)|(?:professional\s+|work\s+|relevant\s+)?experience\s+(?:is\s+)?not\s+required|not\s+required\s+to\s+have\s+(?:prior\s+)?experience|(?:preferred|desired|optional|bonus|nice to have|a plus)\b[^.;\n]{0,70}\bnot required)\b/i;
const ambiguousNegation = /\b(?:not necessarily|required only if|may not be required|not clear whether|required in some cases)\b/i;
const MAX_EXPERIENCE_STATEMENTS = 50;

/**
 * Interprets only mandatory experience statements. Positive evidence is drawn
 * from confirmed, categorized profile records (and explicitly labeled résumé
 * sections); absence is Unknown because the profile has no global work-history
 * completeness declaration. Coursework and certificates are never work history.
 */
export function assessExperienceEligibility(
  description: string,
  resume: string,
  profile: CandidateProfileSnapshot,
  asOf = new Date(),
  degreeSubstitutionStatements: string[] = [],
): ExperienceEligibilityOutcome[] {
  const qualification = extractQualifications(description);
  const allStatements = [...new Set(qualification.mandatoryStatements.map((value) => value.trim()).filter(Boolean))];
  const statementOverflow = allStatements.length > MAX_EXPERIENCE_STATEMENTS;
  const statements = statementOverflow ? allStatements.slice(0, MAX_EXPERIENCE_STATEMENTS - 1) : allStatements;
  const records = collectRecordEvidence(profile, resume);
  const outcomes: ExperienceEligibilityOutcome[] = [];

  for (const originalStatement of statements) for (const statement of splitExperienceClauses(originalStatement)) {
    if (/^(?:experience|experience requirements?|minimum experience|professional experience|work experience|research experience)$/i.test(statement.trim())) continue;
    const normalizedStatement = statement.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (degreeSubstitutionStatements.some((item) => item.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === normalizedStatement)) continue;
    if (!experienceWords.test(statement)) continue;
    // Office-suite/tool familiarity is a qualification, not a work-history
    // assertion. Degree substitution statements are handled by the degree
    // pathway evaluator so their OR relationship is assessed only once.
    if (/\b(?:ms|microsoft)\s+office(?:\s+365)?\s+experience\b/i.test(statement)) continue;
    if (/\b(?:degree|bachelor|master|doctorate|ph\s*\.?\s*d\.?)\b[^.;\n]{0,180}\b(?:or\s+equivalent|equivalent|comparable|substitute|accepted in lieu|in lieu of)\b[^.;\n]{0,160}\b(?:experience|training|certificate|certification|bootcamp|course)\b/i.test(statement) ||
      /\b(?:equivalent|comparable|substitute)\b[^.;\n]{0,160}\b(?:experience|training|certificate|certification|bootcamp|course)\b[^.;\n]{0,180}\b(?:degree|bachelor|master|doctorate|ph\s*\.?\s*d\.?)\b/i.test(statement)) continue;
    if (noRequirement.test(statement)) continue;
    if (ambiguousNegation.test(statement)) {
      outcomes.push({ status: "unknown", requirement: statement, evidence: [], explanation: "The listing's negation or scope is ambiguous; review the experience requirement." });
      continue;
    }
    const preferred = /\b(?:preferred|desired|nice to have|bonus|a plus|ideally)\b/i.test(statement);
    const mandatory = /\b(?:required|mandatory|must have|minimum|essential)\b/i.test(statement);
    if (preferred && !mandatory || qualification.illustrativeStatements.includes(statement)) continue;
    if (preferred && mandatory) {
      outcomes.push({ status: "unknown", requirement: statement, evidence: [], explanation: "The same experience clause contains conflicting preferred and mandatory wording; review is required." });
      continue;
    }

    const numeric = extractExperienceRequirements(`Minimum Requirements:\n${statement}`).records
      .filter((item) => item.section === "required");
    if (numeric.length) {
      if (/\band\b/i.test(statement) && /\bor\b/i.test(statement)) {
        outcomes.push({ status: "unknown", requirement: statement, evidence: [], explanation: "The numeric experience requirement combines AND and OR pathways without a reliably bounded scope; review is required." });
        continue;
      }
      const numericOutcomes: ExperienceEligibilityOutcome[] = [];
      const primaryScopeStatement = statement.split(/\bor\b/i)[0]?.trim() || statement;
      for (const requirement of numeric) {
        const kind = scopeKind(requirement.scope, primaryScopeStatement);
        const eligibleRecords = records.filter((item) => supportsKind(item, kind, primaryScopeStatement));
        const durationRecords = eligibleRecords.filter((item) => roleTitleSupportsDuration(item, kind, primaryScopeStatement));
        const recordYears = unionYears(durationRecords, asOf);
        const confirmedProfessionalYears = kind === "professional" && !hasSpecificTechnologySubject(primaryScopeStatement) ? confirmedYears(profile, resume) : null;
        const recordConflict = kind === "professional" && confirmedProfessionalYears !== null && recordYears !== null && recordYears > confirmedProfessionalYears;
        const declaredYears = kind === "professional" ? confirmedProfessionalYears ?? recordYears :
          kind === "production" ? maxNullable(extractExplicitExperienceYears(resume, "production"), recordYears) : recordYears;
        const enough = declaredYears !== null && declaredYears >= requirement.years;
        const authoritativeTotal = kind === "professional" && profile.professionalExperience.status === "confirmed" && profile.professionalExperience.years !== null;
        const explicitZero = kind === "professional" && authoritativeTotal && profile.professionalExperience.years === 0;
        const insufficientConfirmedTotal = kind === "professional" && authoritativeTotal && profile.professionalExperience.years! < requirement.years;
        const explicitContradiction = kind === "professional" && profile.professionalExperience.status === "contradicted";
        const declarationConflict = explicitContradiction && (eligibleRecords.length > 0 || extractExplicitProfessionalYears(resume) !== null);
        const explicitNoExperience = explicitContradiction && !declarationConflict;
        const status: ExperienceEligibilityStatus = recordConflict || declarationConflict ? "unknown" : explicitNoExperience ? "incompatible"
          : enough ? "eligible"
          : explicitZero || insufficientConfirmedTotal ? "incompatible" : "unknown";
        numericOutcomes.push({
          status,
          requirement: `${requirement.years}${requirement.maximumYears === null ? "" : `–${requirement.maximumYears}`}${requirement.plus ? "+" : ""} years ${kind} experience: ${statement}`,
          evidence: enough && !recordConflict ? evidenceFor(eligibleRecords, declaredYears) : [],
          explanation: recordConflict || declarationConflict ? "The candidate's declared experience status conflicts with confirmed dated or résumé evidence; review is required."
            : explicitNoExperience ? "The candidate explicitly confirmed they have no professional experience, conflicting with this mandatory requirement."
            : enough ? `Confirmed ${kind} experience meets the stated duration.`
            : status === "incompatible" ? `The candidate confirmed ${profile.professionalExperience.years} years of total professional experience, below the mandatory ${requirement.years}-year threshold.`
            : `Comparable ${kind} duration is not confirmed; missing dates or an incomplete history cannot be treated as zero.`,
        });
      }
      const alternativeKinds = explicitOrExperienceAlternatives(statement);
      const hasExperienceOr = /\bor\b/i.test(statement) && statement.split(/\bor\b/i).length >= 2 &&
        statement.split(/\bor\b/i).every((part) => experienceWords.test(part) || /\b\d{1,2}\s+years?\b/i.test(part));
      if (hasExperienceOr && numeric.length > 1) {
        outcomes.push({ status: "unknown", requirement: statement, evidence: [], explanation: "Multiple numeric experience alternatives use different scopes or thresholds that could not be paired reliably; review is required." });
      } else if (!hasExperienceOr) outcomes.push(...numericOutcomes);
      else {
        const alternativeEvidence = records.filter((item) => alternativeKinds.some((kind) => supportsKind(item, kind, statement)))
          .slice(0, 4).map(safeEvidence);
        const matchedNumeric = numericOutcomes.find((item) => item.status === "eligible");
        if (matchedNumeric || alternativeEvidence.length) outcomes.push({
          status: "eligible", requirement: statement,
          evidence: [...new Set([...(matchedNumeric?.evidence ?? []), ...alternativeEvidence])].slice(0, 6),
          explanation: matchedNumeric ? "A confirmed numeric experience pathway satisfies the explicit OR alternative." : "Confirmed categorized activities satisfy the explicit OR experience alternative.",
        });
        else outcomes.push({
          status: "unknown", requirement: statement, evidence: [],
          explanation: "No permitted numeric or equivalent experience pathway is confirmed; missing evidence cannot establish incompatibility.",
        });
      }
      continue;
    }

    const groups = experiencePathGroups(statement);
    if (!groups.length) {
      outcomes.push({ status: "unknown", requirement: statement, evidence: [], explanation: "The mandatory experience scope or its AND/OR relationship could not be parsed safely; review is required." });
      continue;
    }
    // Each group is AND; alternatives inside a group are OR.
    const groupResults = groups.map((alternatives) => {
      const matches = records.filter((item) => alternatives.some((kind) => supportsKind(item, kind, statement)));
      const supportedKinds = alternatives.filter((kind) => matches.some((item) => supportsKind(item, kind, statement)));
      const nonProfessionalSatisfied = supportedKinds.some((kind) => kind !== "professional");
      const contradictedProfessional = profile.professionalExperience.status === "contradicted" && supportedKinds.includes("professional") && !nonProfessionalSatisfied;
      const kindSatisfied = supportedKinds.length > 0 && !contradictedProfessional;
      const confirmedNoProfessional = profile.professionalExperience.status === "contradicted" && alternatives.length === 1 && alternatives[0] === "professional" && !kindSatisfied;
      return { satisfied: kindSatisfied && !contradictedProfessional, incompatible: confirmedNoProfessional, matches };
    });
    const satisfied = groupResults.every((group) => group.satisfied);
    const incompatible = groupResults.some((group) => group.incompatible);
    const evidence = satisfied ? [...new Set(groupResults.flatMap((group) => group.matches.map((item) => safeEvidence(item)).filter(Boolean)))].slice(0, 6) : [];
    outcomes.push({
      status: satisfied ? "eligible" : incompatible ? "incompatible" : "unknown",
      requirement: statement,
      evidence,
      explanation: satisfied ? "Confirmed categorized activities support the mandatory experience requirement."
        : incompatible ? "The candidate explicitly confirmed no professional experience for this mandatory requirement."
        : "The requirement is detected, but available confirmed records do not establish every required experience pathway; review is needed.",
    });
  }
  if (statementOverflow) outcomes.push({
    status: "unknown",
    requirement: "Additional mandatory experience statements exceed the supported review limit.",
    evidence: [],
    explanation: "The listing contains more distinct mandatory experience statements than can be assessed safely; review is required and no omitted statement is treated as satisfied.",
  });
  return deduplicateOutcomes(outcomes);
}

/** Positive-only support for an explicitly accepted, non-duration experience alternative. */
export function confirmedExperienceAlternative(
  profile: CandidateProfileSnapshot,
  resume: string,
  kind: "professional" | "practical" | "research" | "production" | "commercial" | "independent_project",
  statement: string,
): string[] {
  const evidence = collectRecordEvidence(profile, resume).filter((item) => supportsKind(item, kind, statement)).slice(0, 4).map(safeEvidence);
  if (kind === "professional" && profile.professionalExperience.status === "confirmed" && (profile.professionalExperience.years ?? 0) > 0 &&
    (!statement || subjectTerms(statement).length === 0)) {
    evidence.push(`Candidate-confirmed total professional experience: ${profile.professionalExperience.years} years.`);
  }
  return evidence;
}

/** Conservative duration from confirmed paid, self-employed, or contract work. */
export function confirmedProfessionalRecordYears(profile: CandidateProfileSnapshot, asOf = new Date()): number | null {
  const records = collectRecordEvidence(profile, "").filter((item) =>
    item.source === "profile" && ["employee", "self_employed", "contract"].includes(item.type.toLowerCase().replace(/[ -]+/g, "_"))
  );
  return unionYears(records, asOf);
}

/**
 * Counts a scoped subject only when the confirmed role title and its activity
 * summary both support that subject. A technology mention in a general skills
 * list or an unrelated job summary cannot lend the entire employment interval.
 * Uses the same conservative date bounds and interval union as generic tenure.
 */
export function confirmedScopedProfessionalRecordYears(profile: CandidateProfileSnapshot, subject: string, asOf = new Date()): number | null {
  const records = collectRecordEvidence(profile, "").filter((item) =>
    item.source === "profile" && ["employee", "self_employed", "contract"].includes(item.type.toLowerCase().replace(/[ -]+/g, "_"))
  );
  const scoped = records.filter((item) => {
    const summary = item.text.slice(item.title.length).trim();
    return subjectAppears(subject, item.title) && subjectAppears(subject, summary) && hasActivityEvidence(summary);
  });
  return unionYears(scoped, asOf);
}

function subjectAppears(subject: string, text: string): boolean {
  const normalizedSubject = subject.toLowerCase().replace(/[^a-z0-9+#]+/g, " ").trim();
  const normalizedText = text.toLowerCase().replace(/[^a-z0-9+#]+/g, " ");
  return Boolean(normalizedSubject) && (termInText(normalizedSubject, normalizedText) || normalizedText.includes(normalizedSubject));
}

function experiencePathGroups(statement: string): ExperienceKind[][] {
  const text = statement.toLowerCase();
  // The parser deliberately does not guess precedence for an unparenthesized
  // mixture of AND and OR. Preserve it as unresolved instead of treating all
  // mentions as alternatives or silently dropping the requirement.
  if (/\band\b/i.test(statement) && /\bor\b/i.test(statement)) return [];
  const research = /\bresearch\b/.test(text);
  const professional = /\b(?:professional|employment|work experience|professional software (?:engineering|development))\b/.test(text);
  const practical = /\b(?:practical|hands[ -]?on|equivalent)\b/.test(text);
  const production = /\bproduction\b/.test(text);
  const commercial = /\bcommercial\b/.test(text);
  const independent = /\b(?:independent|personal|side)\b[^.;\n]{0,60}\bprojects?\b/.test(text);
  const domain = /\b(?:industry|domain|experience in|background in)\b/.test(text) || /\b(?:healthcare|health care|finance|financial|education|educational|aerospace|automotive|agriculture|energy|insurance|retail|legal|manufacturing|biotechnology|pharmaceutical|public sector|telecommunications)\b/i.test(statement);
  if (practical && /\b(?:equivalent|practical|hands[ -]?on)\b/i.test(statement) && !/\bprofessional\s+or\s+research\s+experience\b/i.test(statement)) return [["practical"]];
  if (professional && research && /\bprofessional\b[^.!?;]{0,80}\bor\b[^.!?;]{0,80}\bresearch\b|\bresearch\b[^.!?;]{0,80}\bor\b[^.!?;]{0,80}\bprofessional\b/i.test(statement)) return [["professional", "research"]];
  if (professional && research && /\band\b|\bnot only\b[\s\S]*\bbut also\b/i.test(statement)) return [["professional"], ["research"]];
  const kinds: ExperienceKind[] = [];
  if (production) kinds.push("production");
  if (commercial) kinds.push("commercial");
  if (independent) kinds.push("independent_project");
  if (domain) kinds.push("domain");
  if (research) kinds.push("research");
  if (professional) kinds.push("professional");
  if (practical) kinds.push("practical");
  if (!kinds.length && /\bexperience\b/i.test(statement)) kinds.push("general");
  // A clause with mixed scopes and unclear conjunctions must stay unresolved.
  if (kinds.length > 1 && /\band\b/i.test(statement) && /\bor\b/i.test(statement)) return [];
  if (kinds.length > 1 && !/\bor\b|\band\b|\bnot only\b/i.test(statement)) return [];
  if (kinds.length > 1 && /\bor\b/i.test(statement) && !/\band\b/i.test(statement)) return [kinds];
  if (kinds.length > 1 && /\band\b|\bnot only\b/i.test(statement)) return kinds.map((kind) => [kind]);
  return kinds.map((kind) => [kind]);
}

function splitExperienceClauses(statement: string): string[] {
  const simple = statement.split(/\s*;\s*|(?<=[.!?])\s+|,\s*(?=(?:prior|relevant|professional|research|hands[ -]?on|production|commercial|independent|practical|preferred|desired|bonus)\b)/i)
    .map((part) => part.trim()).filter(Boolean);
  const result: string[] = [];
  for (const part of simple) {
    // Split only contrastive clauses that carry their own explicit modality.
    // This keeps “professional and research experience” intact as an AND
    // pathway while separating “professional experience is preferred, but
    // research experience is required”.
    const contrast = /\s*(?:,\s*)?(?:but|however|whereas|while|and)\s+/gi;
    let last = 0;
    let split = false;
    for (const match of part.matchAll(contrast)) {
      const index = match.index ?? 0;
      const left = part.slice(last, index).trim();
      const right = part.slice(index + match[0].length).trim();
      const hasOwnModality = (value: string) => /\b(?:preferred|desired|bonus|nice to have|a plus|ideally|not required|mandatory|required|must have|essential)\b/i.test(value);
      if (left && right && experienceWords.test(left) && experienceWords.test(right) && hasOwnModality(left) && hasOwnModality(right)) {
        result.push(left);
        last = index + match[0].length;
        split = true;
      }
    }
    if (split) result.push(part.slice(last).trim());
    else result.push(part);
  }
  return result.filter(Boolean);
}

function scopeKind(scope: string, statement: string): ExperienceKind {
  if (scope === "production" || /\bproduction\b/i.test(statement)) return "production";
  if (scope === "independent_project" || /\b(?:independent|personal|side)\b[^.;\n]{0,60}\bprojects?\b/i.test(statement)) return "independent_project";
  if (/\bresearch\b/i.test(statement)) return "research";
  if (/\bcommercial\b/i.test(statement)) return "commercial";
  if (/\b(?:practical|hands[ -]?on)\b/i.test(statement)) return "practical";
  if (/\b(?:industry|domain|in the .{2,50} sector|in .{2,50} industry)\b/i.test(statement)) return "domain";
  return scope === "professional" ? "professional" : "general";
}

function explicitOrExperienceAlternatives(statement: string): ExperienceKind[] {
  const parts = statement.split(/\bor\b/i).slice(1);
  const kinds = new Set<ExperienceKind>();
  for (const part of parts) {
    if (/\b(?:preferred|desired|bonus|nice to have|a plus|not required)\b/i.test(part)) continue;
    // Numeric alternatives need their own scoped duration evaluation. Never
    // satisfy a “2 years research” branch from research activity alone.
    if (/\b(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:\(\s*\d{1,2}\s*\))?\s*(?:[-–—]|to)?\s*\d{0,2}\s*\+?\s+years?\b/i.test(part)) continue;
    if (/\b(?:independent|personal|side)\b[^.;\n]{0,60}\bprojects?\b/i.test(part)) kinds.add("independent_project");
    else if (/\bpractical|hands[ -]?on\b/i.test(part)) kinds.add("practical");
    else if (/\bresearch\b/i.test(part)) kinds.add("research");
    else if (/\bproduction\b/i.test(part)) kinds.add("production");
    else if (/\bcommercial\b/i.test(part)) kinds.add("commercial");
    else if (/\b(?:industry|domain|healthcare|finance|education|aerospace|manufacturing|cybersecurity)\b/i.test(part)) kinds.add("domain");
    else if (/\b(?:professional|employment|work)\b/i.test(part)) kinds.add("professional");
    else if (/\bexperience\b/i.test(part)) kinds.add("general");
  }
  return [...kinds];
}

function collectRecordEvidence(profile: CandidateProfileSnapshot, resume: string): RecordEvidence[] {
  const result: RecordEvidence[] = profile.employment.filter((item) => item.confirmed).map((item) => ({
    text: `${item.title} ${item.summary}`, title: item.title, type: item.experienceType || "unknown", start: item.start, end: item.end, source: "profile" as const,
  }));
  for (const item of profile.projects.filter((entry) => entry.confirmed)) result.push({
    text: `${item.name} ${item.description} ${item.capabilities.join(" ")}`, title: item.name,
    type: item.kind === "independent" ? "independent_project" : item.kind === "coursework" ? "coursework" : "project", start: "", end: "", source: "profile",
  });
  // Resume text contributes positive evidence only inside an explicitly labeled
  // work/research/project section. Other résumé content cannot imply employment.
  let section: "employment" | "research" | "project" | "other" = "other";
  for (const line of resume.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(?:professional experience|work experience|employment history|employment|career history)\b[: ]*$/i.test(trimmed)) { section = "employment"; continue; }
    if (/^(?:research experience|research|research history)\b[: ]*$/i.test(trimmed)) { section = "research"; continue; }
    if (/^(?:projects|selected projects|independent projects)\b[: ]*$/i.test(trimmed)) { section = "project"; continue; }
    if (/^(?:education|coursework|certifications?|skills|technical skills|training)\b[: ]*$/i.test(trimmed)) { section = "other"; continue; }
    if (section !== "other") result.push({ text: trimmed, title: trimmed, type: section === "employment" ? "employee" : section === "research" ? "unknown" : /\b(?:independent|personal|side project)\b/i.test(trimmed) ? "independent_project" : "project", start: "", end: "", source: "resume" });
  }
  return result;
}

function supportsKind(item: RecordEvidence, kind: ExperienceKind, statement: string): boolean {
  const text = item.text.toLowerCase();
  if (kind === "professional") {
    if (!["employee", "self_employed", "contract"].includes(item.type)) return false;
    if (/\bprofessional\s+or\s+research\s+experience\b/i.test(statement)) return true;
    const subjects = subjectTerms(statement);
    if (!subjects.every((term) => termInText(term, text))) return false;
    const toolSpecific = subjects.some((term) => !["machine learning", "software engineering", "api", "data"].includes(term));
    return !toolSpecific || hasActivityEvidence(text) || subjects.some((term) => termInText(term, item.title.toLowerCase()));
  }
  if (kind === "practical") {
    if (!["employee", "self_employed", "contract", "volunteer", "internship", "independent_project", "project", "unknown"].includes(item.type) || !hasActivityEvidence(text)) return false;
    const requiredSubjects = subjectTerms(statement);
    return requiredSubjects.every((term) => termInText(term, text));
  }
  if (kind === "general") return ["employee", "self_employed", "contract", "volunteer", "internship", "independent_project", "project", "unknown"].includes(item.type) &&
    hasActivityEvidence(text) && subjectTerms(statement).every((term) => termInText(term, text));
  if (kind === "research") {
    if (item.type === "coursework" || /\b(?:coursework|certificate|certification|bootcamp|training program)\b/i.test(text)) return false;
    const activity = /\b(?:conducted|performed|led|designed|investigated|studied|experiment(?:ed|s)?|published|analyzed|collected|measured|validated|reviewed|authored|presented)\b/i.test(text);
    return activity && subjectTerms(statement).every((term) => termInText(term, text));
  }
  if (kind === "production") return /\b(?:production|live system|production workload)\b/i.test(text) && /\b(?:built|developed|deployed|operated|maintained|scaled|shipped)\b/i.test(text) && subjectTerms(statement).every((term) => termInText(term, text));
  if (kind === "commercial") return ["employee", "self_employed", "contract"].includes(item.type) && /\b(?:commercial|paid|client|customer|sold|revenue|billable|contracted)\b/i.test(text) && subjectTerms(statement).every((term) => termInText(term, text));
  if (kind === "independent_project") return item.type === "independent_project" && hasActivityEvidence(text) && subjectTerms(statement).every((term) => termInText(term, text));
  if (kind === "domain") {
    if (!["employee", "self_employed", "contract"].includes(item.type)) return false;
    const terms = domainTerms(statement);
    return (terms.length ? terms.every((term) => domainTermInText(term, text)) : /\bindustry experience\b/i.test(statement)) && subjectTerms(statement).every((term) => termInText(term, text));
  }
  return false;
}

function hasActivityEvidence(text: string): boolean {
  if (/\b(?:coursework|certificate|certification|bootcamp|training program)\b/i.test(text)) return false;
  return /\b(?:built|building|developed|development|designed|design|implemented|implementation|created|tested|testing|deployed|deployment|operated|maintained|analyzed|analysis|conducted|led|delivered|shipped|supported|engineered|programmed|researched|investigated|performed|evaluation)\b/i.test(text);
}

function roleTitleSupportsDuration(item: RecordEvidence, kind: ExperienceKind, statement: string): boolean {
  if (kind === "independent_project" || kind === "practical") return item.type !== "project" && item.type !== "independent_project";
  if (kind === "general") {
    const subjects = subjectTerms(statement);
    return subjects.length > 0 && subjects.every((term) => termInText(term, item.title.toLowerCase()));
  }
  if (kind === "research") return /\b(?:research|scientist|investigator|analyst)\b/i.test(item.title);
  if (kind === "production") return /\b(?:production|site reliability|platform|operations|infrastructure)\b/i.test(item.title);
  if (kind === "domain") return domainTerms(statement).every((term) => domainTermInText(term, item.title.toLowerCase()));
  if (kind === "commercial") return ["self_employed", "contract"].includes(item.type) && /\b(?:commercial|client|sales|business|consultant|freelance)\b/i.test(item.title);
  const subjects = subjectTerms(statement);
  return subjects.every((term) => termInText(term, item.title.toLowerCase()));
}

function hasSpecificTechnologySubject(statement: string): boolean {
  return subjectTerms(statement).some((term) => !["machine learning", "software engineering", "api", "data"].includes(term));
}

function subjectTerms(statement: string): string[] {
  const text = statement.toLowerCase();
  const terms: string[] = [];
  if (/\bmachine learning|\bml\b/.test(text)) terms.push("machine learning");
  if (/\bsoftware engineering\b/.test(text)) terms.push("software engineering");
  if (/\bapi development\b/.test(text)) terms.push("api");
  if (/\bdata engineering\b/.test(text)) terms.push("data");
  const technologies: Array<[string, RegExp]> = [
    ["python", /\bpython\b/], ["java", /\bjava\b/], ["javascript", /\bjavascript\b/], ["typescript", /\btypescript\b/],
    ["c++", /\bc\+\+\b/], ["c#", /\bc#\b/], ["go", /\b(?:go|golang)\b/], ["rust", /\brust\b/],
    ["react", /\breact\b/], ["angular", /\bangular\b/], ["vue", /\bvue\b/], ["fastapi", /\bfastapi\b/],
    ["django", /\bdjango\b/], ["flask", /\bflask\b/], ["aws", /\baws\b|amazon web services/], ["azure", /\bazure\b/],
    ["gcp", /\bgcp\b|google cloud/], ["docker", /\bdocker\b/], ["kubernetes", /\bkubernetes\b|\bk8s\b/],
    ["postgresql", /\bpostgres(?:ql)?\b/], ["mysql", /\bmysql\b/], ["redis", /\bredis\b/], ["tensorflow", /\btensorflow\b/],
    ["pytorch", /\bpytorch\b/], ["xgboost", /\bxgboost\b/], ["llm", /\bllm(?:s)?\b/], ["rag", /\brag\b/],
  ];
  for (const [name, pattern] of technologies) if (pattern.test(text) && !terms.includes(name)) terms.push(name);
  return terms;
}
function termInText(term: string, text: string): boolean {
  if (term === "machine learning") return /\b(?:machine learning|ml|model training|model development)\b/i.test(text);
  if (term === "software engineering") return /\b(?:software (?:engineer|developer|application|service|product|development)|software engineering|engineering)\b/i.test(text);
  if (term === "go") return /\b(?:go|golang)\b/i.test(text);
  if (term === "kubernetes") return /\b(?:kubernetes|k8s)\b/i.test(text);
  if (term === "postgresql") return /\b(?:postgres|postgresql)\b/i.test(text);
  return text.includes(term);
}

function domainTerms(statement: string): string[] {
  const normalized = statement.toLowerCase();
  const found: string[] = normalized.match(/\b(?:healthcare|health care|finance|financial|education|educational|aerospace|automotive|agriculture|energy|insurance|retail|legal|manufacturing|biotechnology|pharmaceutical|public sector|telecommunications|machine learning|artificial intelligence|data science|software engineering|cybersecurity|information security|robotics|cloud computing|clinical|life sciences|government|construction|logistics|transportation|media|hospitality|real estate)\b/g) ?? [];
  const captured = normalized.match(/\b(?:experience|background)\s+(?:in|within|across|working in)\s+([a-z][a-z &/-]{1,64}?)(?=\s+(?:is|are|was|were|required|mandatory|preferred|and|or|with|for)\b|[.;,]|$)/i)?.[1]?.trim();
  if (captured && !found.some((term) => captured.includes(term))) found.push(captured);
  return [...new Set(found.map((item) => item.replace(/\s+/g, " ")))];
}
function domainTermInText(term: string, text: string): boolean {
  if (term === "finance" || term === "financial") return /\b(?:finance|financial|banking|fintech)\b/i.test(text);
  if (term === "healthcare" || term === "health care") return /\b(?:healthcare|health care|clinical|hospital|medical)\b/i.test(text);
  if (term === "education" || term === "educational") return /\b(?:education|educational|school|university|teaching)\b/i.test(text);
  if (term === "aerospace") return /\b(?:aerospace|aviation|space systems?)\b/i.test(text);
  if (term === "manufacturing") return /\b(?:manufacturing|factory|industrial production)\b/i.test(text);
  if (term === "machine learning") return /\b(?:machine learning|ml|model development|model training)\b/i.test(text);
  if (term === "artificial intelligence") return /\b(?:artificial intelligence|ai|machine learning)\b/i.test(text);
  if (term === "data science") return /\b(?:data science|data scientist|statistical modeling)\b/i.test(text);
  if (term === "software engineering") return /\b(?:software engineering|software engineer|software developer)\b/i.test(text);
  if (term === "cybersecurity" || term === "information security") return /\b(?:cybersecurity|information security|security engineering)\b/i.test(text);
  return text.includes(term);
}

function confirmedYears(profile: CandidateProfileSnapshot, resume: string): number | null {
  if (profile.professionalExperience.status === "confirmed" && profile.professionalExperience.years !== null) return profile.professionalExperience.years;
  return extractExplicitProfessionalYears(resume);
}

function unionYears(items: RecordEvidence[], asOf: Date): number | null {
  const intervals = items.flatMap((item) => {
    const start = dateLowerBound(item.start, true);
    const end = item.end.toLowerCase() === "present" || item.end.toLowerCase() === "current" ? asOf.getTime()
      : dateLowerBound(item.end, false);
    return start !== null && end !== null && end >= start ? [{ start, end }] : [];
  }).sort((a, b) => a.start - b.start || a.end - b.end);
  if (!intervals.length) return null;
  let total = 0; let start = intervals[0].start; let end = intervals[0].end;
  for (const interval of intervals.slice(1)) {
    if (interval.start <= end) end = Math.max(end, interval.end);
    else { total += end - start; start = interval.start; end = interval.end; }
  }
  total += end - start;
  return Math.floor(total / 86_400_000 / 365.2425);
}
function dateLowerBound(value: string, isStart: boolean): number | null {
  const exact = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (exact) {
    const timestamp = Date.UTC(Number(exact[1]), Number(exact[2]) - 1, Number(exact[3]));
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
      ? timestamp + (isStart ? 0 : 86_400_000) : null;
  }
  const match = value.match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  // For month-only dates use the latest plausible start and earliest plausible
  // end, so incomplete dates cannot round up into a required year.
  return isStart ? Date.UTC(Number(match[1]), month, 0) : Date.UTC(Number(match[1]), month - 1, 1);
}
function maxNullable(left: number | null, right: number | null): number | null { return left === null ? right : right === null ? left : Math.max(left, right); }
function safeEvidence(item: RecordEvidence): string { return `${item.source === "profile" ? "Confirmed profile" : "Selected résumé"}: ${item.text.slice(0, 240)}`; }
function evidenceFor(items: RecordEvidence[], years: number | null): string[] {
  const records = items.slice(0, 4).map(safeEvidence);
  if (years !== null && !records.length) records.push(`Confirmed candidate statement: ${years} years of professional experience.`);
  return records;
}
function deduplicateOutcomes(items: ExperienceEligibilityOutcome[]): ExperienceEligibilityOutcome[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = item.requirement.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}
