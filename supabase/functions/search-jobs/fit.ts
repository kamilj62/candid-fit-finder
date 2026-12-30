export type Seniority = "entry" | "mid" | "senior";
export type SearchMode = "remote" | "nearby" | "both";
export type Workplace = "remote" | "hybrid" | "onsite" | "unknown";
export type Recommendation = "apply" | "maybe" | "skip";
export type JobDescriptionSection = "mandatory" | "preferred" | "bonus" | "responsibilities" | "technology_context" | "general";
export type ExperienceScope = "professional" | "production" | "academic" | "independent_project" | "general";
export type { EngineeringCapability } from "./capability-ontology.ts";
import { capabilityDefinitions, capabilitySupports, type EngineeringCapability } from "./capability-ontology.ts";

export interface ExperienceRequirementRecord {
  years: number;
  maximumYears: number | null;
  plus: boolean;
  section: "required" | "preferred" | "bonus" | "ambiguous";
  scope: ExperienceScope;
  evidence: string;
}

export interface JobDescriptionAnalysis {
  mandatoryStatements: string[];
  preferredStatements: string[];
  bonusStatements: string[];
  responsibilityStatements: string[];
  technologyContextStatements: string[];
  generalStatements: string[];
  illustrativeStatements: string[];
}

export interface CandidateSkillEvidence {
  skill: string;
  evidence: string;
  status: "supported" | "explicitly_absent";
  source: "resume" | "profile";
}

export interface CandidateCapabilityEvidence {
  id: EngineeringCapability;
  label: string;
  evidence: string;
  source: "resume" | "profile";
}

export interface CapabilityRequirementGroup {
  alternatives: Array<{ id: EngineeringCapability; label: string }>;
  unresolved?: boolean;
}

const MAX_CAPABILITY_SCAN_CHARACTERS = 120_000;

export interface QualificationEvidenceAssessment {
  section: "required" | "preferred" | "ambiguous" | "bonus";
  qualification: string;
  status: "matched" | "missing_evidence" | "confirmed_gap" | "unresolved";
  candidateEvidence: Array<{ source: "resume" | "profile"; evidence: string }>;
}

export interface ScoreBreakdown {
  components: {
    titleRelevance: { points: number; maximum: number };
    mandatoryCoverage: {
      points: number;
      maximum: number;
      matchedGroups: number;
      totalGroups: number;
      skillGroups: { matched: number; total: number };
      capabilityGroups: { matched: number; total: number };
      fallbackApplied: boolean;
    };
    skillEvidenceBreadth: { points: number; maximum: number; matchedCount: number; matchedSkills: string[] };
    bonusQualifications: { points: number; maximum: number; matchedCount: number; matchedSkills: string[]; matchedCapabilities: string[] };
    seniorityAlignment: { points: number; maximum: number; status: "matched" | "mismatch" | "unknown" };
    workplaceAlignment: { points: number; maximum: number; status: "matched" | "conflict" | "unknown"; basis: "remote" | "nearby" | "none" };
    preferredQualifications: { points: number; maximum: number; matchedGroups: number; totalGroups: number };
  };
  evidence: {
    matchedRequiredSkills: number;
    totalRequiredSkills: number;
    matchedRequiredCapabilities: number;
    totalRequiredCapabilities: number;
    resumeSupportedRequiredSkills: number;
    resumeSupportedRequiredCapabilities: number;
    exactRequiredCapabilityEvidence: number;
    strongest: Array<{ qualification: string; source: "resume" | "profile"; evidence: string; specificity: "exact" | "supported" }>;
  };
  rawScore: number;
  scoreCap: { value: number; reason: string; applied: boolean; pointsRemoved: number };
  cappedScore: number;
  eligibilityPenalty: number;
  eligibilityPenalties: Array<{ requirement: string; points: number }>;
  finalAdjustedScore: number;
  recommendation: Recommendation;
  recommendationReasons: string[];
}

const knownSkills = [
  "python", "javascript", "typescript", "java", "c++", "c#", "go", "ruby", "php",
  "ci/cd",
  "react", "react native", "node", "node.js", "next.js", "vue", "angular",
  "html", "css", "tailwind", "sql", "postgres", "mysql", "mongodb", "firebase",
  "supabase", "aws", "gcp", "azure", "docker", "kubernetes", "terraform",
  "fastapi", "django", "flask", "express", "rest api", "graphql", "git", "linux",
  "machine learning", "deep learning", "llm", "openai", "anthropic", "gemini", "llama", "ollama", "rag",
  "langchain", "tensorflow", "pytorch", "scikit-learn", "pandas", "numpy",
  "xgboost", "opencv", "mediapipe", "vercel",
];

const aliases: Record<string, string> = {
  go: "go(?:lang)?",
  "ci/cd": "(?:ci\\s*[/&+]\\s*cd|cicd)",
  postgres: "postgres(?:ql)?",
  react: "react(?!\\s+native\\b)",
  llm: "(?:llm|large\\s+language\\s+models?)",
  gemini: "(?:google\\s+)?gemini",
  llama: "(?:meta\\s+)?llama",
  rag: "(?:rag|retrieval\\s+augmented\\s+generation)",
};

const skillPatterns = knownSkills.map((skill) => {
  const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const suffix = ["llm", "rest api"].includes(skill) ? "s?" : "";
  const expression = aliases[skill] ?? escaped;
  return [skill, new RegExp(`(^|[^\\p{L}\\p{N}_+#-])${expression}${suffix}(?=$|[^\\p{L}\\p{N}_+#-])`, "iu")] as const;
});

export function extractSkills(text: string): string[] {
  const skills = skillPatterns.filter(([, pattern]) => pattern.test(text)).map(([skill]) => skill);
  // A Node.js mention is a single skill, and plain C# or C++ must keep the punctuation.
  return skills.filter((skill) => skill !== "node" || !skills.includes("node.js"))
    .map((skill) => skill === "node" ? "node.js" : skill);
}

export function extractSkillEvidence(text: string, source: CandidateSkillEvidence["source"] = "resume"): CandidateSkillEvidence[] {
  const bySkill = new Map<string, CandidateSkillEvidence>();
  for (const mention of skillMentions(text)) {
    const sentenceStart = Math.max(text.lastIndexOf("\n", mention.start - 1), text.lastIndexOf(".", mention.start - 1), text.lastIndexOf(";", mention.start - 1)) + 1;
    const sentenceEndCandidates = [text.indexOf("\n", mention.end), text.indexOf(".", mention.end), text.indexOf(";", mention.end)].filter((index) => index >= 0);
    const sentenceEnd = sentenceEndCandidates.length ? Math.min(...sentenceEndCandidates) : text.length;
    const before = text.slice(sentenceStart, mention.start);
    const after = text.slice(mention.end, Math.min(sentenceEnd, mention.end + 80));
    const explicitlyAbsent = /\b(?:no|without|lack(?:s|ing)?|not)\s+(?:any\s+)?(?:(?:prior|direct|hands[ -]?on|professional)\s+)?(?:experience|knowledge|proficiency|familiarity|exposure)\s+(?:with|in|of)\s*$/i.test(before) ||
      /\b(?:not familiar with|unfamiliar with|not proficient in|do not know|don't know|have not used|has not used)\b/i.test(before) ||
      /^\s*(?:is\s+)?(?:not used|not familiar|not proficient|not known)\b/i.test(after);
    const status = explicitlyAbsent ? "explicitly_absent" : "supported";
    const previous = bySkill.get(mention.skill);
    if (!previous || previous.status === "explicitly_absent" && status === "supported") {
      bySkill.set(mention.skill, { skill: mention.skill, evidence: sourceExcerpt(text, sentenceStart, sentenceEnd, mention.start, mention.end), status, source });
    }
  }
  return [...bySkill.values()];
}

function sourceExcerpt(text: string, start: number, end: number, anchorStart = start, anchorEnd = end): string {
  const safeStart = Math.max(0, Math.min(start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(end, text.length));
  if (safeEnd - safeStart <= 180) return text.slice(safeStart, safeEnd).trim();
  const anchorCenter = (anchorStart + anchorEnd) / 2;
  const excerptStart = Math.max(safeStart, Math.min(safeEnd - 180, Math.floor(anchorCenter - 90)));
  return text.slice(excerptStart, excerptStart + 180).trim();
}

function skillMentions(text: string): Array<{ skill: string; start: number; end: number }> {
  const mentions = skillPatterns.flatMap(([skill, pattern]) => {
    const globalPattern = new RegExp(pattern.source, `${pattern.flags}g`);
    return [...text.matchAll(globalPattern)].flatMap((match) => {
      const prefix = match[1] ?? "";
      const start = (match.index ?? 0) + prefix.length;
      return [{ skill, start, end: start + match[0].length - prefix.length }];
    });
  }).sort((a, b) => a.start - b.start || b.end - a.end);

  return mentions.filter((item, index) => {
    if (item.skill === "node" && mentions.some((other) => other.skill === "node.js" && other.start === item.start)) return false;
    return !mentions.slice(0, index).some((prior) => prior.start === item.start && prior.end >= item.end);
  });
}

export function inferSeniority(resume: string): Seniority | null {
  if (/\b(career change|career transition|transitioning|new to (ai|ml|software|engineering))\b/i.test(resume)) return "entry";
  const years = resume.match(/\b(\d+)\+?\s+years?\s+(?:of experience|experience|in\b)/i);
  if (years) {
    const count = Number(years[1]);
    return count <= 2 ? "entry" : count >= 7 ? "senior" : "mid";
  }
  const heading = resume.split(/\r?\n/).filter((line) => line.trim()).slice(0, 3).join(" ").slice(0, 180);
  return titleSeniority(heading);
}

export function titleSeniority(title: string): Seniority | null {
  if (/\b(?:senior|sr)(?:\.|\b)|\b(?:staff|principal|architect|director|vp|head of)\b/i.test(title) || isLeadLevelTitle(title)) return "senior";
  if (/\b(intern|internship|junior|jr|entry.level|associate|new grad|graduate)\b/i.test(title)) return "entry";
  if (/\b(mid.level|intermediate)\b/i.test(title)) return "mid";
  return null;
}

function isLeadLevelTitle(title: string): boolean {
  if (!/\blead\b/i.test(title) || /\blead generation\b/i.test(title)) return false;
  return /\b(?:engineer|developer|programmer|scientist|architect|analyst|designer|technician|administrator|qa|sdet|team lead|engineering lead|software lead|technical lead|technology lead)\b/i.test(title);
}

export function senioritySearchKeywords(seniority: Seniority | null, title: string): string | undefined {
  const levelTerms = seniority === "entry" ? "junior associate graduate intern entry-level entry"
    : seniority === "mid" ? "mid-level intermediate"
    : seniority === "senior" ? "senior staff principal lead"
    : "";
  // what_or is documented as an any-keyword group. Including the selected
  // title words means a generic matching title remains eligible even when its
  // description does not say "junior" or "entry level".
  if (!levelTerms) return undefined;
  return `${title.trim()} ${levelTerms}`.trim();
}

export function isSeniorityIncompatible(title: string, preferred: Seniority | null): boolean {
  const listing = titleSeniority(title);
  return Boolean(preferred && preferred !== "senior" && listing === "senior");
}

export function inferTitles(skills: string[]): string[] {
  const titles = new Set<string>();
  if (["machine learning", "llm", "rag", "langchain", "tensorflow"].some((skill) => skills.includes(skill))) {
    ["Machine Learning Engineer", "AI Engineer", "Python Developer"].forEach((title) => titles.add(title));
  }
  if (skills.includes("python") && skills.includes("fastapi")) {
    titles.add("Python Developer");
    titles.add("Backend Engineer");
  }
  if (!titles.size && skills.includes("react")) {
    titles.add("Software Engineer");
    titles.add("Full Stack Engineer");
  }
  if (!titles.size) titles.add("Software Engineer");
  return [...titles].slice(0, 3);
}

export function expandTitles(titles: string[]): string[] {
  const variations = new Map<string, string>();
  const add = (title: string) => {
    if (title.trim() && !variations.has(title.toLowerCase())) variations.set(title.toLowerCase(), title);
  };
  titles.forEach(add);
  for (const title of titles) {
    if (/\b(ai|ml|machine learning)\b/i.test(title)) {
      ["AI Engineer", "Machine Learning Engineer", "Applied AI Engineer"].forEach(add);
    } else if (/\bsoftware\b/i.test(title)) {
      ["Software Engineer", "Full Stack Engineer", "Backend Engineer"].forEach(add);
    } else if (/\b(backend|api)\b/i.test(title)) {
      ["Backend Engineer", "Software Engineer", "Platform Engineer"].forEach(add);
    }
  }
  return [...variations.values()].slice(0, 3);
}

export function workplaceFor(title: string, location: string, description: string): Workplace {
  const heading = `${title} ${location}`;
  if (/\bhybrid\b/i.test(heading) || /\bhybrid (work|schedule|role|position)\b/i.test(description)) return "hybrid";
  if (/\b(on.site|in.office)\b/i.test(heading) ||
    /\b(no remote work|remote work (?:is )?not (?:available|allowed)|on.site (?:only|required))\b/i.test(description)) return "onsite";
  if (/\bremote\b/i.test(heading) ||
    /\b(fully remote|100% remote|remote.only|work from anywhere|this (?:is a|role is|position is) remote)\b/i.test(description)) return "remote";
  return "unknown";
}

function locationWords(location: string): string {
  return location.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

export function matchesLocation(location: string, area: string[], preferred: string): boolean {
  const [city, region] = preferred.split(",").map(locationWords);
  if (!city || ["united states", "us", "usa"].includes(city)) return true;

  const places = [...area, location].map(locationWords).filter(Boolean);
  const normalizedLocation = locationWords(location);
  const cityMatch = places.some((place) => place === city || place.startsWith(`${city} `));
  if (!cityMatch) return false;
  if (!region) return true;

  const aliases: Record<string, string> = {
    al: "alabama", ak: "alaska", az: "arizona", ar: "arkansas", ca: "california", co: "colorado",
    ct: "connecticut", de: "delaware", dc: "district of columbia", fl: "florida", ga: "georgia",
    hi: "hawaii", id: "idaho", il: "illinois", in: "indiana", ia: "iowa", ks: "kansas",
    ky: "kentucky", la: "louisiana", me: "maine", md: "maryland", ma: "massachusetts", mi: "michigan",
    mn: "minnesota", ms: "mississippi", mo: "missouri", mt: "montana", ne: "nebraska", nv: "nevada",
    nh: "new hampshire", nj: "new jersey", nm: "new mexico", ny: "new york", nc: "north carolina",
    nd: "north dakota", oh: "ohio", ok: "oklahoma", or: "oregon", pa: "pennsylvania", ri: "rhode island",
    sc: "south carolina", sd: "south dakota", tn: "tennessee", tx: "texas", ut: "utah", vt: "vermont",
    va: "virginia", wa: "washington", wv: "west virginia", wi: "wisconsin", wy: "wyoming",
  };
  const fullRegion = aliases[region] || region;
  const abbreviation = Object.keys(aliases).find((key) => aliases[key] === fullRegion) || region;
  return places.includes(fullRegion) || places.includes(abbreviation) ||
    normalizedLocation.endsWith(` ${fullRegion}`) || normalizedLocation.endsWith(` ${abbreviation}`);
}

export function matchesSearchMode(mode: SearchMode, workplace: Workplace, nearby: boolean): boolean {
  if (mode === "remote") return workplace === "remote";
  if (mode === "nearby") return workplace !== "remote" && nearby;
  return workplace === "remote" || nearby;
}

export function extractQualifications(description: string) {
  const requiredGroups: string[][] = [];
  const preferredGroups: string[][] = [];
  const ambiguousGroups: string[][] = [];
  const bonusGroups: string[][] = [];
  const generalGroups: string[][] = [];
  const technologyContextGroups: string[][] = [];
  const illustrativeStatements: string[] = [];
  const mandatoryStatements: string[] = [];
  const preferredStatements: string[] = [];
  const bonusStatements: string[] = [];
  const responsibilityStatements: string[] = [];
  const technologyContextStatements: string[] = [];
  let section: JobDescriptionSection = "general";
  const clauses: Array<{ text: string; section: JobDescriptionSection }> = [];
  const appendSegments = (text: string, defaultSection: JobDescriptionSection) => {
    const segments = text.split(/(?<=[.!?;])\s+|(?=\b(?:required|requirements|must have|preferred|bonus|nice to have|essential|minimum requirements)\s*:)/i).filter(Boolean);
    for (const segment of segments) {
      const inlineLabel = segment.match(/^\s*(required|requirements|must have|must demonstrate|minimum requirements|minimum qualifications|basic qualifications|preferred|preferred qualifications|bonus|bonus points|nice to have|essential(?: qualifications?| experience)?)\s*:\s*(.*)$/i);
      const inlineSection = inlineLabel ? sectionFromHeading(inlineLabel[1]) : null;
      const segmentSection = inlineSection ?? defaultSection;
      const segmentText = inlineLabel ? inlineLabel[2] : segment;
      if (segmentText.trim()) clauses.push({ text: segmentText.trim(), section: segmentSection });
    }
  };
  for (const rawLine of description.split(/\r?\n/)) {
    const line = rawLine.replace(/^\s*[•*\-–]\s*/, "").trim();
    if (!line) continue;
    if (/^(?:required|requirements|must have|must demonstrate|preferred|bonus|nice to have|essential(?: qualifications?| experience)?)\s*:\s*\S/i.test(line)) {
      appendSegments(line, section);
      continue;
    }
    const headingMatch = line.match(/^([^:]{2,90}):\s*(.*)$/);
    const candidateHeading = headingMatch?.[1] ?? line;
    const nextSection = sectionFromHeading(candidateHeading);
    if (nextSection) {
      section = nextSection;
      if (headingMatch?.[2]?.trim()) appendSegments(headingMatch[2].trim(), section);
      continue;
    }
    // Some ATS exports flatten an inline heading and its first sentence.
    const inline = line.match(/^([^—–:-]{2,90})\s*[—–:-]\s*(.+)$/i);
    if (inline && sectionFromHeading(inline[1])) {
      section = sectionFromHeading(inline[1]) ?? "general";
      appendSegments(inline[2], section);
      continue;
    }
    appendSegments(line, section);
  }
  for (const item of clauses) {
    const clause = item.text;
    const illustrative = isIllustrativeStatement(clause);
    if (illustrative) {
      illustrativeStatements.push(clause);
      // Examples explain a broader qualification; the listed items are not
      // separate requirements and should not inflate unresolved counts.
      continue;
    }
    const explicitMandatory = /\b(?:required|must(?:\s+(?:be|have))?|mandatory|minimum qualifications|minimum requirements|essential|need to)\b/i.test(clause) ||
      // Some listings describe accepted qualification pathways without the
      // word “required”. Treat only an explicit degree-or-equivalent clause as
      // a qualification statement; generic “accepted” prose stays nonbinding.
      /\b(?:a|an|the)?\s*(?:bachelor(?:'s)?|master(?:'s)?|doctoral|doctorate|degree)\b[^.;\n]{0,100}\bor\b[^.;\n]{0,120}\b(?:equivalent|comparable|substitute)\b[^.;\n]{0,100}\b(?:experience|training|certificate|certification)\b[^.;\n]{0,60}\baccepted\b/i.test(clause);
    if (item.section === "mandatory" || item.section === "general" && explicitMandatory) mandatoryStatements.push(clause);
    if (item.section === "preferred") preferredStatements.push(clause);
    if (item.section === "bonus") bonusStatements.push(clause);
    if (item.section === "responsibilities") responsibilityStatements.push(clause);
    if (item.section === "technology_context") technologyContextStatements.push(clause);
    const preference = item.section === "preferred" || item.section === "bonus" ||
      /\b(preferred|ideally|a plus|nice.to.have|bonus|desirable|optional|not required)\b/i.test(clause);
    const requirement = item.section === "mandatory" || explicitMandatory;
    const groups = skillGroups(clause);
    // Technology-context and responsibility headings describe exposure or work,
    // not mandatory candidate qualifications.
    const classification: "required" | "preferred" | "ambiguous" = preference ? "preferred"
      : requirement && !illustrative ? "required" : "ambiguous";
    if (item.section === "technology_context") {
      technologyContextGroups.push(...groups);
      continue;
    }
    if (item.section === "responsibilities") continue;
    if (item.section === "bonus") {
      bonusGroups.push(...groups);
      continue;
    }
    // A plain, unsectioned technology list is usable as general matching
    // context, but it is not a mandatory qualification. Keep it separate from
    // illustrative examples and from the explicitly non-qualifying tools an
    // employee is expected to encounter.
    if (item.section === "general" && classification === "ambiguous" &&
        !/\b(?:experience|proficiency|knowledge|familiarity|expertise|must|ability|qualification)\b/i.test(clause) &&
        !groups.some((group) => group.length > 1)) {
      generalGroups.push(...groups);
      continue;
    }
    if (classification === "ambiguous" &&
        !/\b(?:experience|proficiency|knowledge|familiarity|expertise|must|ability|qualification)\b/i.test(clause) &&
        !groups.some((group) => group.length > 1)) continue;
    const destination = classification === "required" ? requiredGroups : classification === "preferred" ? preferredGroups : ambiguousGroups;
    destination.push(...groups);
    if (item.section === "general" && classification === "ambiguous") generalGroups.push(...groups);
  }
  const uniqueRequired = uniqueGroups(requiredGroups);
  const uniquePreferred = uniqueGroups(preferredGroups).filter((group) => !uniqueRequired.some((requiredGroup) => sameGroup(requiredGroup, group)));
  const uniqueAmbiguous = uniqueGroups(ambiguousGroups).filter((group) =>
    !uniqueRequired.some((requiredGroup) => sameGroup(requiredGroup, group)) &&
    !uniquePreferred.some((preferredGroup) => sameGroup(preferredGroup, group))
  );
  return {
    requiredGroups: uniqueRequired,
    preferredGroups: uniquePreferred,
    ambiguousGroups: uniqueAmbiguous,
    bonusGroups: uniqueGroups(bonusGroups),
    generalGroups: uniqueGroups(generalGroups),
    technologyContextGroups: uniqueGroups(technologyContextGroups),
    mandatoryStatements,
    preferredStatements,
    bonusStatements,
    responsibilityStatements,
    technologyContextStatements,
    illustrativeStatements,
  };
}

export function extractEngineeringCapabilities(candidateText: string, description: string, additionalCandidateEvidence: CandidateCapabilityEvidence[] = []) {
  const qualifications = extractQualifications(description);
  const candidateEvidence = dedupeCapabilityEvidence([...extractCapabilityEvidence(candidateText), ...additionalCandidateEvidence]);
  const candidate = candidateEvidence.map(({ id, label }) => ({ id, label }));
  const requiredGroups = buildCapabilityRequirementGroups(qualifications.mandatoryStatements, "mandatory");
  const embeddedPreferredGroups = buildCapabilityRequirementGroups(
    capabilityRequirementClauses(qualifications.mandatoryStatements).filter(isPreferredCapabilityClause),
    "preferred",
  );
  const preferredGroups = [...new Map([
    ...buildCapabilityRequirementGroups(qualifications.preferredStatements, "preferred"),
    ...embeddedPreferredGroups,
  ].map((group) => [group.alternatives.map((item) => item.id).sort().join("|") + (group.unresolved ? "|unresolved" : ""), group])).values()];
  const bonusGroups = buildCapabilityRequirementGroups(qualifications.bonusStatements, "bonus");
  const unresolvedRequirements = capabilityRequirementClauses(qualifications.mandatoryStatements).filter((statement) => {
    const mixedScope = isMixedCapabilityPolarity(statement) &&
      !capabilityDefinitions.some((definition) => definition.requirementPattern.test(statement));
    const ordinaryUnknown = !isIllustrativeStatement(statement) && !isNegatedCapabilityRequirement(statement) &&
      !isPreferredCapabilityClause(statement) &&
      // Clearance is evaluated by the existing dedicated eligibility safeguard;
      // do not report it a second time as unclassified technical capability text.
      !/\b(?:security|secret|top secret|ts\s*\/\s*sci)?\s*clearance\b/i.test(statement) &&
      /\b(?:software|technical|engineering|architecture|systems?|application development|data pipelines?|model development|deployment|infrastructure|security)\b/i.test(statement) &&
      (extractSkills(statement).length === 0 || hasUnclassifiedCapabilityActivity(statement)) &&
      !capabilityDefinitions.some((definition) => definition.requirementPattern.test(statement));
    return mixedScope || ordinaryUnknown;
  });
  const required = uniqueCapabilities(requiredGroups.flatMap((group) => group.alternatives));
  const preferred = uniqueCapabilities(preferredGroups.flatMap((group) => group.alternatives)).filter((item) => !required.some((requiredItem) => requiredItem.id === item.id));
  const bonus = uniqueCapabilities(bonusGroups.flatMap((group) => group.alternatives));
  const matches = (group: CapabilityRequirementGroup) => group.unresolved ? undefined : candidateEvidence.find((found) =>
    group.alternatives.some((requiredItem) => capabilitySupports(found.id, requiredItem.id))
  );
  const matchedRequired = requiredGroups.flatMap((group) => {
    const found = matches(group);
    if (!found) return [];
    return [{ id: group.alternatives.find((item) => capabilitySupports(found.id, item.id))?.id ?? found.id, label: group.alternatives.map((item) => item.label).join(" or ") }];
  });
  const missingRequired = requiredGroups.filter((group) => !matches(group)).map((group) => ({
    id: group.alternatives[0].id,
    label: group.alternatives.map((item) => item.label).join(" or "),
  }));
  const matchedPreferred = preferredGroups.flatMap((group) => {
    const found = matches(group);
    return found ? [{ id: group.alternatives.find((item) => capabilitySupports(found.id, item.id))?.id ?? found.id, label: group.alternatives.map((item) => item.label).join(" or ") }] : [];
  });
  const matchedBonus = bonusGroups.flatMap((group) => {
    const found = matches(group);
    return found ? [{ id: group.alternatives.find((item) => capabilitySupports(found.id, item.id))?.id ?? found.id, label: group.alternatives.map((item) => item.label).join(" or ") }] : [];
  });
  return {
    candidate,
    candidateEvidence,
    candidateScanIncomplete: candidateText.length > MAX_CAPABILITY_SCAN_CHARACTERS,
    requiredGroups,
    preferredGroups,
    bonusGroups,
    unresolvedRequirements,
    required,
    preferred,
    bonus,
    missingRequired,
    matchedRequired,
    matchedRequiredEvidence: requiredGroups.flatMap((group) => {
      const found = matches(group);
      if (!found) return [];
      const requiredItem = group.alternatives.find((item) => capabilitySupports(found.id, item.id));
      return [{
        requirement: group.alternatives.map((item) => item.label).join(" or "),
        matchedCapabilityId: requiredItem?.id ?? found.id,
        candidateCapabilityId: found.id,
        source: found.source,
        evidence: found.evidence,
        exact: Boolean(requiredItem && found.id === requiredItem.id),
      }];
    }),
    matchedPreferred,
    matchedBonus,
  };
}

function uniqueCapabilities(items: Array<{ id: EngineeringCapability; label: string }>) {
  return [...new Map(items.map((item) => [item.id, { id: item.id, label: item.label }])).values()];
}

function buildCapabilityRequirementGroups(statements: string[], section: "mandatory" | "preferred" | "bonus"): CapabilityRequirementGroup[] {
  const groups: CapabilityRequirementGroup[] = [];
  for (const statement of capabilityRequirementClauses(statements)) {
    if (isIllustrativeStatement(statement) || isNegatedCapabilityRequirement(statement)) continue;
    if (section === "mandatory" && isPreferredCapabilityClause(statement)) {
      if (isMixedCapabilityPolarity(statement)) {
        const mentioned = capabilityDefinitions.filter((definition) => definition.requirementPattern.test(statement));
        if (mentioned.length) groups.push({ alternatives: [{ id: mentioned[0].id, label: `Unresolved mandatory/preferred capability scope: ${mentioned.map((item) => item.label).join(", ")}` }], unresolved: true });
      }
      continue;
    }
    const matches = capabilityDefinitions.flatMap((definition) => {
      const pattern = new RegExp(definition.requirementPattern.source, `${definition.requirementPattern.flags.replace("g", "")}g`);
      return [...statement.matchAll(pattern)].map((match) => ({
        id: definition.id,
        label: definition.label,
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
      }));
    }).sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
    const unique = uniqueCapabilities(matches);
    if (!unique.length) continue;
    const hasOrClause = /\bor\b|\beither\b/i.test(statement);
    const hasAndClause = /\band\b|,\s*(?:and\s+)?/i.test(statement);
    const hasOr = hasOrClause && unique.length > 1;
    const hasAnd = hasAndClause && unique.length > 1;
    if (hasOr && hasAnd) {
      // Mixed boolean scope is not safely flattened into mandatory points.
      // Keep the entire clause unresolved; candidate evidence cannot satisfy it by chance.
      groups.push({ alternatives: [{ id: unique[0].id, label: `Unresolved mandatory capability scope: ${unique.map((item) => item.label).join(", ")}` }], unresolved: true });
      continue;
    }
    if (unique.length === 1 && matches.length === 1 && hasOrClause &&
          /\b(?:equivalent|comparable|similar|alternative|other)\b/i.test(statement)) {
      groups.push({ alternatives: [{ ...unique[0], label: `Unresolved mandatory capability alternative: ${unique[0].label} or an unparsed equivalent pathway` }], unresolved: true });
      continue;
    }
    if (hasOr) {
      // Keep parent and child labels in an OR group: a broad parent can be a
      // valid alternative to a narrower child, and collapsing it would change semantics.
      groups.push({ alternatives: unique });
      continue;
    }
    const reduced = removeOverlappingAliases(unique);
    for (const item of reduced) groups.push({ alternatives: [item] });
  }
  // Equivalent statements and duplicate parent/child detections must not earn extra points.
  const deduplicated = [...new Map(groups.map((group) => [group.alternatives.map((item) => item.id).sort().join("|") + (group.unresolved ? "|unresolved" : ""), group])).values()];
  const conjunctiveIds = deduplicated.filter((group) => !group.unresolved && group.alternatives.length === 1).map((group) => group.alternatives[0].id);
  return deduplicated.filter((group) => group.unresolved || group.alternatives.length > 1 ||
    !conjunctiveIds.some((other) => other !== group.alternatives[0].id && capabilitySupports(other, group.alternatives[0].id)));
}

function capabilityRequirementClauses(statements: string[]): string[] {
  // Preserve general AND/OR groups, but split a conjunction only when each
  // side carries its own explicit qualification polarity and capability phrase.
  return statements.flatMap((statement) => statement.split(/\b(?:but|however|whereas)\b/i)
    .flatMap((part) => splitExplicitPolarityConjunction(part))
    .map((part) => part.trim()).filter(Boolean));
}

function splitExplicitPolarityConjunction(statement: string): string[] {
  const parts: string[] = [];
  let lastIndex = 0;
  for (const match of statement.matchAll(/\s+and\s+/ig)) {
    const index = match.index ?? 0;
    const left = statement.slice(lastIndex, index).trim();
    const rightStart = index + match[0].length;
    const right = statement.slice(rightStart).trim();
    // A shared predicate (“API and testing are required”) remains one AND group.
    if (hasExplicitCapabilityPolarity(left) && hasExplicitCapabilityPolarity(right) &&
        capabilityDefinitions.some((definition) => definition.requirementPattern.test(left)) &&
        capabilityDefinitions.some((definition) => definition.requirementPattern.test(right))) {
      parts.push(left);
      lastIndex = rightStart;
    }
  }
  if (!parts.length) return [statement];
  parts.push(statement.slice(lastIndex).trim());
  return parts;
}

function hasExplicitCapabilityPolarity(statement: string): boolean {
  return /\b(?:required|mandatory|must(?:\s+(?:have|demonstrate))?|essential|preferred|desirable|optional|bonus|a plus|not necessary|not required|not mandatory)\b/i.test(statement);
}

function isPreferredCapabilityClause(statement: string): boolean {
  return /\b(?:preferred|bonus|nice[ -]to[ -]have|a plus|desirable|optional|not required|not mandatory)\b/i.test(statement);
}

function isMixedCapabilityPolarity(statement: string): boolean {
  const positiveScope = statement.replace(/\bnot\s+(?:required|mandatory)\b/gi, "");
  const mandatory = /\b(?:required|mandatory|must(?:\s+(?:have|demonstrate))?|essential)\b/i.test(positiveScope);
  return mandatory && isPreferredCapabilityClause(statement) &&
    capabilityDefinitions.some((definition) => definition.requirementPattern.test(statement));
}

function hasUnclassifiedCapabilityActivity(statement: string): boolean {
  return /\b(?:build|develop|design|implement|train|evaluate|deploy|operate|maintain|optim|architect|integrate|manage|analyze|engineer)\w*\b/i.test(statement) &&
    /\b(?:system|service|model|pipeline|application|architecture|workflow|platform|infrastructure|data|api|agent|software|technical|engineering)\b/i.test(statement);
}

function removeOverlappingAliases(items: Array<{ id: EngineeringCapability; label: string }>) {
  return items.filter((item) => !items.some((other) => other.id !== item.id && capabilitySupports(other.id, item.id)));
}

function isNegatedCapabilityRequirement(text: string): boolean {
  return /\b(?:not\s+(?:required|necessary|mandatory)|not a requirement|no requirement for|isn't required|is not required|are not required|not required for)\b/i.test(text) ||
    /\bno\b[^.!?;\n]{0,70}\b(?:experience|proficiency|knowledge|exposure)\b[^.!?;\n]{0,45}\b(?:is|are) required\b/i.test(text);
}

function dedupeCapabilityEvidence(items: CandidateCapabilityEvidence[]) {
  // Keep résumé and confirmed-profile provenance independently visible. One
  // source may satisfy a group, but neither should erase evidence from the other.
  const output = new Map<string, CandidateCapabilityEvidence>();
  for (const item of items) {
    const key = `${item.id}:${item.source}`;
    if (!output.has(key)) output.set(key, item);
  }
  return [...output.values()];
}

function isIllustrativeStatement(text: string): boolean {
  return /\b(?:such as|for example|for instance|e\.g\.?|including examples like|examples? (?:include|are|such as)|are (?:only )?examples?|illustrative examples?)\b/i.test(text);
}

function extractCapabilityEvidence(text: string): CandidateCapabilityEvidence[] {
  const segments = capabilityEvidenceSegments(text);
  const evidence: CandidateCapabilityEvidence[] = capabilityDefinitions.flatMap((definition) => {
    for (const segment of segments) {
      const match = definition.candidatePattern.exec(segment);
      if (!match || hasNegatedAction(segment, match.index ?? 0) || hasExternalAttribution(segment.slice(match.index ?? 0, (match.index ?? 0) + match[0].length + 60)) ||
          definition.id === "model_training" && isModelTrainingMentionOnly(segment, match.index ?? 0) ||
          definition.id === "api_development" && isApiConsumerContext(segment) ||
          definition.id === "independent_projects" && /\b(?:no|without|lack(?:s|ing)?|not)\b.{0,50}\b(?:independent|personal|side)\s+projects?\b/i.test(segment)) continue;
      return [{ id: definition.id, label: definition.label, evidence: sourceExcerpt(segment, 0, segment.length, match.index ?? 0, (match.index ?? 0) + match[0].length), source: "resume" }];
    }
    return [];
  });
  for (const project of projectSectionEvidence(text)) {
    if (!evidence.some((item) => item.id === "project_development")) {
      evidence.push({ id: "project_development", label: "software project development", evidence: project, source: "resume" });
    }
  }
  const expanded = [...evidence];
  for (const item of evidence) {
    const definition = capabilityDefinitions.find((entry) => entry.id === item.id);
    for (const parent of definition?.parents ?? []) {
      if (!expanded.some((candidate) => candidate.id === parent)) {
        const parentDefinition = capabilityDefinitions.find((entry) => entry.id === parent);
        if (parentDefinition) expanded.push({ ...item, id: parent, label: parentDefinition.label });
      }
    }
  }
  return dedupeCapabilityEvidence(expanded);
}

function capabilityEvidenceSegments(text: string): string[] {
  const bounded = text.slice(0, MAX_CAPABILITY_SCAN_CHARACTERS);
  const segments = bounded.split(/(?<=[.!?;])\s+|\r?\n+/).map((item) => item.replace(/^\s*(?:[•*\-–]\s*)+/, "").trim()).filter(Boolean);
  return segments.flatMap((segment) => segment.length <= 900
    ? [segment]
    : Array.from({ length: Math.ceil(segment.length / 750) }, (_, index) => segment.slice(index * 750, index * 750 + 900)));
}

function projectSectionEvidence(text: string): string[] {
  const results: string[] = [];
  let inProjectSection = false;
  const projectHeading = /^(?:(?:selected|technical|software|engineering|ai(?:\/ml)?|machine learning|academic|course|personal|independent)\s+)*projects?(?:\s+(?:experience|portfolio))?\s*:?$/i;
  const otherHeading = /^(?:work|professional|employment|career|experience|education|academic background|certifications?|skills|technical skills|summary|profile|objective|publications?|awards?)\s*:?$/i;
  const action = /\b(?:built|created|developed|implemented|shipped|launched|deployed|maintained|designed)\b/i;
  const hasArtifact = /\b(?:software|app(?:lication)?|service|api|system|product|platform|tool|model|web site|website|mobile)\b/i;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^\s*[•*\-–]\s*/, "").trim();
    if (!line) continue;
    const colon = line.match(/^([^:]{2,90}):\s*(.*)$/);
    const heading = colon?.[1] ?? line;
    if (projectHeading.test(heading)) {
      inProjectSection = true;
      if (colon?.[2] && /\b(?:built|created|developed|implemented|shipped|launched|deployed|maintained|designed)\b/i.test(colon[2]) && hasArtifact.test(colon[2])) results.push(sourceExcerpt(colon[2], 0, colon[2].length));
      continue;
    }
    if (otherHeading.test(heading)) {
      inProjectSection = false;
      continue;
    }
    const actionMatch = action.exec(line);
    if (inProjectSection && actionMatch && !hasNegatedAction(line, actionMatch.index) && hasArtifact.test(line)) results.push(sourceExcerpt(line, 0, line.length));
  }
  return results;
}

function hasNegatedAction(text: string, actionStart: number): boolean {
  const before = text.slice(Math.max(0, actionStart - 55), actionStart);
  return /\b(?:never|not yet|have not|has not|had not|did not|do not|does not|havent|hasnt|hadnt|didnt|dont|doesnt)\s+(?:actually\s+)?$/i.test(before) ||
    /\b(?:not|never)\s+(?:familiar with|experienced in|experienced with|proficient in|skilled in)\s+$/i.test(before);
}

function hasExternalAttribution(text: string): boolean {
  return /\b(?:built|created|developed|implemented|designed|maintained|owned)\b[^.!?;\n]{0,65}\b(?:by another team|by a different team|by someone else|by the vendor|by another group|by a separate team)\b/i.test(text) ||
    /\b(?:separately owned|owned by another team|implemented by another team|built by another team)\b/i.test(text);
}

function isModelTrainingMentionOnly(text: string, matchStart: number): boolean {
  const before = text.slice(Math.max(0, matchStart - 45), matchStart);
  return /\b(?:packaged|served|hosted|used|deployed|integrated)\s+(?:(?:a|an|the|pretrained)\s+)*$/i.test(before);
}

function isApiConsumerContext(text: string): boolean {
  return /\b(?:app(?:lication)?|client|frontend|front[ -]end)\b[^.!?;\n]{0,55}\b(?:call(?:ed|s|ing)?|consum(?:ed|es|ing)|integrat(?:ed|es|ing)|us(?:ed|es|ing))\b[^.!?;\n]{0,40}\b(?:rest )?apis?\b/i.test(text);
}

export function analyzeWorkplace(description: string, providerWorkplace: Workplace) {
  const text = description.toLowerCase();
  const remoteDenied = /\b(?:no remote work|remote work (?:is )?(?:not (?:available|allowed|permitted)|prohibited)|not a remote (?:role|position))\b/.test(text);
  const remote = !remoteDenied && /\b(?:fully remote|remote[- ]only|remote work|work from anywhere|remote position|remote role|remote eligible|remote candidates?)\b/.test(text);
  const hybrid = /\bhybrid(?:\s+(?:work|workplace|schedule|arrangement|role|position|model|permitted|eligible))\b|\b(?:work|workplace|schedule|arrangement|role|position)\s+(?:is|may be|can be|are)?\s*hybrid\b|^\s*hybrid\s*$/m.test(text);
  const onsite = /\b(?:on[- ]site (?:work|role|position|only|required)|in[- ]office (?:work|role|position)|office[- ]based|must work from the office)\b/.test(text) || remoteDenied;
  const explicit: Workplace[] = [];
  if (remote) explicit.push("remote");
  if (hybrid) explicit.push("hybrid");
  if (onsite) explicit.push("onsite");
  const conflict = explicit.length > 1 || (providerWorkplace !== "unknown" && explicit.some((value) => value !== providerWorkplace));
  const descriptionWorkplace: Workplace = explicit.length === 1 ? explicit[0] : "unknown";
  const remoteEligibility = providerWorkplace === "remote" && !conflict ? "confirmed"
    : conflict || providerWorkplace === "unknown" ? "unverified" : "not_indicated";
  return { providerWorkplace, descriptionWorkplace, signals: explicit, conflict, remoteEligibility };
}

export function analyzeJobDescription(description: string): JobDescriptionAnalysis {
  const qualification = extractQualifications(description);
  const generalStatements: string[] = [];
  let section: JobDescriptionSection = "general";
  for (const rawLine of description.split(/\r?\n/)) {
    const line = rawLine.replace(/^\s*[•*\-–]\s*/, "").trim();
    if (!line) continue;
    const heading = line.match(/^([^:]{2,90}):\s*(.*)$/);
    const recognized = sectionFromHeading(heading?.[1] ?? line);
    if (recognized) {
      section = recognized;
      const rest = heading?.[2]?.trim();
      if (rest && section === "general") generalStatements.push(rest);
      continue;
    }
    const inlineLabel = line.match(/^\s*(?:required|requirements|must have|preferred|bonus|nice to have|essential)\s*:/i);
    if (inlineLabel) continue;
    if (section === "general") generalStatements.push(line);
  }
  return {
    mandatoryStatements: qualification.mandatoryStatements,
    preferredStatements: qualification.preferredStatements,
    bonusStatements: qualification.bonusStatements,
    responsibilityStatements: qualification.responsibilityStatements,
    technologyContextStatements: qualification.technologyContextStatements,
    generalStatements,
    illustrativeStatements: qualification.illustrativeStatements,
  };
}

function sectionFromHeading(value: string): JobDescriptionSection | null {
  const heading = value.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  if (/^(?:essential)(?: qualifications?| experience)?$/.test(heading) ||
      /^must demonstrate$/.test(heading) ||
      /^(?:minimum|basic|mandatory|required|requirements?)(?: qualifications?| requirements?| experience)?$/.test(heading) ||
      /^(?:essentials? to succeed|must have|what you need|qualifications required|required background|what helps you succeed)$/.test(heading) ||
      /^(?:(?:minimum|basic|mandatory|required|essential) )?(?:professional )?experience requirements?$/.test(heading) ||
      /^(?:(?:minimum|basic|mandatory|required|essential) )?(?:professional )?experience (?:required|qualifications?)$/.test(heading) ||
      /^(?:minimum|basic|mandatory|required|essential) professional experience$/.test(heading) ||
      /^must have (?:the )?experience(?: with the following| for the role)?$/.test(heading) ||
      /^must have experience with (?:the )?following$/.test(heading) ||
      /^required experience with (?:the )?following$/.test(heading)) return "mandatory";
  if (/^(?:preferred|desired)(?: qualifications?| requirements?| experience| background)?$/.test(heading) ||
      /^(?:nice to have|what wed like|what we are looking for|preferred background)$/.test(heading)) return "preferred";
  if (/^(?:bonus points?|bonus qualifications?|additional nice to haves?|extra credit|bonus capabilities?)$/.test(heading)) return "bonus";
  if (/^(?:responsibilities|what youll do|what you will do|your responsibilities|the role)$/.test(heading)) return "responsibilities";
  if (/^(?:technologies youll touch|technology stack|tech stack|tools and technologies|technologies|tools|your stack|technology context|tools you will encounter)$/.test(heading)) return "technology_context";
  if (/^(?:about us|about the company|company overview|company|benefits|perks and benefits|compensation|our offer|what we offer|why join us|our culture|our mission|the opportunity)$/.test(heading)) return "general";
  return null;
}

export interface ExperienceRequirementSummary {
  requiredYears: number | null;
  preferredYears: number | null;
  bonusYears: number | null;
  ambiguousYears: number | null;
  requiredEvidence: string[];
  preferredEvidence: string[];
  bonusEvidence: string[];
  ambiguousEvidence: string[];
  records: ExperienceRequirementRecord[];
}

const yearWords: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

/** Extracts explicit experience-year statements without assigning meaning to employer level numbers. */
export function extractExperienceRequirements(description: string): ExperienceRequirementSummary {
  const result: ExperienceRequirementSummary = {
    requiredYears: null, preferredYears: null, bonusYears: null, ambiguousYears: null,
    requiredEvidence: [], preferredEvidence: [], bonusEvidence: [], ambiguousEvidence: [], records: [],
  };
  let section: "required" | "preferred" | "bonus" | null = null;
  const lines = description.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const heading = line.match(/^([^:]{2,50}):\s*(.*)$/);
    const headingText = heading?.[1] ?? line;
    const rest = heading?.[2];
    const classifiedHeading = sectionFromHeading(headingText);
    let lineSection = section;
    let text = line;
    if (classifiedHeading) {
      section = classifiedHeading === "mandatory" ? "required"
        : classifiedHeading === "preferred" ? "preferred"
        : classifiedHeading === "bonus" ? "bonus"
        : null;
      if (rest === undefined || !rest.trim()) continue;
      lineSection = section;
      text = rest.trim();
    } else if (heading && rest !== undefined) {
      if (/^experience(?: requirements?)?$/i.test(headingText.trim())) lineSection = null;
      else if (/\b(?:preferred|nice to have|desired qualifications|bonus qualifications)\b/i.test(headingText)) {
        lineSection = /\bbonus\b/i.test(headingText) ? "bonus" : "preferred";
      } else if (/\b(?:requirements?|required|required qualifications|minimum qualifications|minimum experience|must have)\b/i.test(headingText)) {
        lineSection = "required";
      }
      text = rest.trim();
    }
    const clauses = text.split(/(?<=[.!?;])\s+|,\s*(?=(?:preferred|ideally|nice.to.have|a plus|bonus|desired|desirable)\b)/i)
      .map((clause) => clause.trim()).filter(Boolean);
    for (const clause of clauses) {
      const experiencePattern = /\b(at least\s+|minimum(?: of)?\s+|min\.?\s+)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s*\(\s*(\d{1,2})\s*\))?(?:\s*(?:[-–—]|to)\s*(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s*(\+))?|\s*(\+))?\s+years?\s*(?:of\s+)?(?:(?:relevant|related|professional|work|industry|commercial|engineering|software|hands.on|production|academic|independent|personal|project)\s+)*(?:experience|exp\b|in\b)?/giu;
      for (const match of clause.matchAll(experiencePattern)) {
        const beforeMatch = clause.slice(0, match.index ?? 0);
        if (/\b(?:within|past|last|previous)\s+(?:the\s+)?$/i.test(beforeMatch) && /\b(?:graduat|awarded|degree|enrolled|student|candidate)\b/i.test(clause)) continue;
        // Parenthetical numerals are a clarification of the written number.
        const yearToken = match[3] ?? match[2].toLowerCase();
        const years = /^\d+$/.test(yearToken) ? Number(yearToken) : yearWords[yearToken];
        const rangeToken = match[4]?.toLowerCase();
        const maximumYears = rangeToken ? (/^\d+$/.test(rangeToken) ? Number(rangeToken) : yearWords[rangeToken] ?? null) : null;
        if (!Number.isInteger(years) || years < 0 || years > 50) continue;
        const explicitlyBonus = lineSection === "bonus" || /\bbonus\b/i.test(clause);
        const explicitlyPreferred = lineSection === "preferred" || /\b(preferred|ideally|nice.to.have|a plus|desired|desirable)\b/i.test(clause);
        const explicitlyRequired = Boolean(match[1]) || /\b(required|requirement|must have|mandatory|minimum qualifications|essential)\b/i.test(clause) || lineSection === "required";
        if (!/\bexperience\b|\bin\b/i.test(match[0]) && !explicitlyPreferred && !explicitlyRequired) continue;
        const category = explicitlyBonus ? "bonus" : explicitlyPreferred ? "preferred" : explicitlyRequired ? "required" : "ambiguous";
        const scope: ExperienceScope = /\bproduction\b/i.test(clause) ? "production"
          : /\bacademic(?:ally)?\b/i.test(clause) ? "academic"
          : /\b(?:independent|personal)\s+projects?\b/i.test(clause) ? "independent_project"
          : /\bprofessional|work|industry|commercial|engineering|software\b/i.test(match[0]) || /\bposition offered|related occupation\b/i.test(clause) ? "professional" : "general";
        result.records.push({ years, maximumYears, plus: Boolean(match[5] || match[6]), section: category, scope, evidence: clause });
        if (category === "required") {
          result.requiredYears = Math.max(result.requiredYears ?? 0, years);
          result.requiredEvidence.push(clause);
        } else if (category === "preferred") {
          result.preferredYears = Math.max(result.preferredYears ?? 0, years);
          result.preferredEvidence.push(clause);
        } else if (category === "bonus") {
          result.bonusYears = Math.max(result.bonusYears ?? 0, years);
          result.bonusEvidence.push(clause);
        } else {
          result.ambiguousYears = Math.max(result.ambiguousYears ?? 0, years);
          result.ambiguousEvidence.push(clause);
        }
      }
    }
  }
  return result;
}

/** Only recognizes explicit candidate statements scoped to professional software/engineering experience. */
export function extractExplicitProfessionalYears(resume: string): number | null {
  const clauses = resume.split(/\r?\n|[.!?;]/).map((item) => item.trim()).filter(Boolean);
  const values: number[] = [];
  for (const clause of clauses) {
    if (/\bno\s+(?:paid\s+)?(?:professional\s+)?(?:software|engineering|technical)\s+experience\b/i.test(clause) ||
      /\bzero\s+years?\s+(?:of\s+)?(?:professional\s+)?(?:software|engineering|technical)\s+experience\b/i.test(clause)) {
      values.push(0);
      continue;
    }
    const scoped = /\b(?:professional|software|engineering|technical)\b/i.test(clause);
    if (!scoped) continue;
    const matches = [
      ...clause.matchAll(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s*\(\s*(\d{1,2})\s*\))?\s*\+?\s+years?\s+(?:of\s+)?(?:(?:professional|software|engineering|technical|relevant)\s+){1,3}experience\b/giu),
      ...clause.matchAll(/\b(?:professional|software|engineering|technical)\s+(?:software\s+|engineering\s+)?experience\s*[:,-]?\s*(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s*\(\s*(\d{1,2})\s*\))?\s*\+?\s+years?\b/giu),
    ];
    for (const match of matches) {
      const token = (match[2] && /^\d+$/.test(match[2]) ? match[2] : match[1]).toLowerCase();
      const years = /^\d+$/.test(token) ? Number(token) : yearWords[token];
      if (Number.isInteger(years) && years >= 0 && years <= 50) values.push(years);
    }
  }
  return values.length ? Math.max(...values) : null;
}

/** Extracts a duration only when the résumé explicitly names the requested scope. */
export function extractExplicitExperienceYears(resume: string, scope: Exclude<ExperienceScope, "professional" | "general">): number | null {
  const scopePattern = scope === "production" ? /\bproduction\b/i
    : scope === "academic" ? /\b(?:academic|coursework|university research|academic research)\b/i
    : /\b(?:independent|personal|side)\s+projects?\b/i;
  const values: number[] = [];
  const durationPattern = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s*\(\s*(\d{1,2})\s*\))?\s*\+?\s+years?\b/giu;
  for (const clause of resume.split(/[.!?;\r\n]/).map((value) => value.trim()).filter(Boolean)) {
    if (!scopePattern.test(clause) || !/\bexperience\b/i.test(clause)) continue;
    for (const match of clause.matchAll(durationPattern)) {
      const token = match[2] ?? match[1].toLowerCase();
      const years = /^\d+$/.test(token) ? Number(token) : yearWords[token];
      if (Number.isInteger(years) && years >= 0 && years <= 50) values.push(years);
    }
  }
  return values.length ? Math.max(...values) : null;
}

export function hasUnmappedEmployerLevel(title: string): boolean {
  return /\b(?:level\s+(?:[1-9]|i|ii|iii|iv|v|vi|vii|viii|ix|x)|(?:engineer|developer|scientist)\s+(?:i|ii|iii|iv|v|[1-9]))\b/i.test(title);
}

function skillGroups(clause: string): string[][] {
  const mentions = skillMentions(clause);
  if (mentions.length > 1 && /\bor\s+(?:a\s+)?(?:similar|equivalent|comparable|another)\b/i.test(clause)) {
    return [[...new Set(mentions.map((item) => item.skill))]];
  }
  const groups: string[][] = [];
  for (let index = 0; index < mentions.length;) {
    const chain = [mentions[index].skill];
    let hasAlternative = false;
    let next = index + 1;
    while (next < mentions.length) {
      const connector = clause.slice(mentions[next - 1].end, mentions[next].start);
      if (!/^\s*(?:(?:,\s*)|(?:,?\s+or\s+)|(?:\/))$/i.test(connector)) break;
      if (/\bor\b|\//i.test(connector)) hasAlternative = true;
      chain.push(mentions[next].skill);
      next += 1;
    }
    const unique = [...new Set(chain)];
    if (hasAlternative && unique.length > 1) groups.push(unique);
    else groups.push(...unique.map((skill) => [skill]));
    index = next;
  }
  return groups;
}

function sameGroup(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((skill) => right.includes(skill));
}

function uniqueGroups(groups: string[][]): string[][] {
  const seen = new Set<string>();
  return groups.filter((group) => {
    const key = [...group].sort().join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function displayGroup(group: string[]): string {
  return group.length > 1 ? `one of: ${group.join(", ")}` : group[0];
}

function titlePoints(title: string, targets: string[]): number {
  const base = (value: string) => locationWords(value.replace(/\b(junior|senior|sr|jr|staff|lead|principal)\b/gi, ""));
  const actual = base(title);
  const words = new Set(actual.split(" "));
  return Math.max(0, ...targets.map((target) => {
    const expected = base(target);
    if (expected === actual) return 25;
    const terms = [...new Set(expected.split(" ").filter(Boolean))];
    const shared = terms.filter((word) => words.has(word)).length;
    return Math.round(20 * shared / Math.max(words.size, terms.length, 1));
  }));
}

export function scoreFit({
  title, description, resume, resumeSkills, targets, seniority, workplace, nearby, descriptionIncomplete = false, profileEvidence,
}: {
  title: string;
  description: string;
  resume: string;
  resumeSkills: string[];
  targets: string[];
  seniority: Seniority | null;
  workplace: Workplace;
  nearby: boolean;
  descriptionIncomplete?: boolean;
  profileEvidence?: { skills: CandidateSkillEvidence[]; capabilities: CandidateCapabilityEvidence[] };
}) {
  const resumeEvidence = extractSkillEvidence(resume);
  const candidateEvidence = [...resumeEvidence, ...(profileEvidence?.skills ?? [])];
  const explicitlyAbsentSkills = new Set(resumeEvidence.filter((item) => item.status === "explicitly_absent").map((item) => item.skill));
  const candidate = new Set(resumeSkills.filter((skill) => !explicitlyAbsentSkills.has(skill)));
  for (const item of candidateEvidence) if (item.status === "supported") candidate.add(item.skill);
  const qualifications = extractQualifications(description);
  const { requiredGroups, preferredGroups, ambiguousGroups, bonusGroups, generalGroups } = qualifications;
  const capabilities = extractEngineeringCapabilities(resume, description, profileEvidence?.capabilities ?? []);
  const workplaceAssessment = analyzeWorkplace(description, workplace);
  const satisfied = (group: string[]) => group.some((skill) => candidateHasSkill(skill, candidate));
  const ordinaryQualificationSkills = [...new Set([...requiredGroups, ...preferredGroups, ...ambiguousGroups, ...generalGroups].flat())];
  const bonusQualificationSkills = [...new Set(bonusGroups.flat())];
  const matched = ordinaryQualificationSkills.filter((skill) => candidateHasSkill(skill, candidate));
  const resumeMatched = ordinaryQualificationSkills.filter((skill) => resumeEvidence.some((item) => item.skill === skill && item.status === "supported"));
  const profileMatched = ordinaryQualificationSkills.filter((skill) => profileEvidence?.skills.some((item) => item.skill === skill && item.status === "supported"));
  const matchedBonusSkills = bonusQualificationSkills.filter((skill) => candidateHasSkill(skill, candidate));
  const missing = requiredGroups.filter((group) => !satisfied(group)).map(displayGroup);
  const confirmedSkillGaps = requiredGroups.filter((group) => !satisfied(group) && group.every((skill) => explicitlyAbsentSkills.has(skill)));
  const missingEvidenceGroups = requiredGroups.filter((group) => !satisfied(group) && !group.every((skill) => explicitlyAbsentSkills.has(skill)));
  const qualificationEvidenceAssessments: QualificationEvidenceAssessment[] = [
    ...requiredGroups.map((group) => qualificationEvidenceAssessment("required", group, satisfied, explicitlyAbsentSkills, candidateEvidence)),
    ...preferredGroups.map((group) => qualificationEvidenceAssessment("preferred", group, satisfied, explicitlyAbsentSkills, candidateEvidence)),
    ...ambiguousGroups.map((group) => qualificationEvidenceAssessment("ambiguous", group, satisfied, explicitlyAbsentSkills, candidateEvidence)),
    ...bonusGroups.map((group) => qualificationEvidenceAssessment("bonus", group, satisfied, explicitlyAbsentSkills, candidateEvidence)),
  ];
  const mandatoryUnitCount = requiredGroups.length + capabilities.requiredGroups.length;
  const mandatoryMatchedCount = requiredGroups.filter(satisfied).length + capabilities.matchedRequired.length;
  const requiredPoints = mandatoryUnitCount
    ? 40 * mandatoryMatchedCount / mandatoryUnitCount
    : matched.length ? 14 : 0;
  const titleMatch = titlePoints(title, targets);
  const level = titleSeniority(title);
  const levelMatch = level && seniority && level === seniority;
  const seniorityMismatch = Boolean(level && seniority && !levelMatch);
  const remoteMatch = workplaceAssessment.remoteEligibility === "confirmed";
  const locationMatch = remoteMatch || nearby;
  const preferredMatches = preferredGroups.filter(satisfied).length;
  const ambiguousMissing = ambiguousGroups.filter((group) => !satisfied(group)).map(displayGroup);
  const matchedBonusCapabilities = capabilities.matchedBonus;
  const matchedBonusCount = matchedBonusSkills.length + matchedBonusCapabilities.length;
  const requiredSkillMatchCount = requiredGroups.filter(satisfied).length;
  const requiredCapabilityMatchCount = capabilities.matchedRequired.length;

  const reasons: string[] = [];
  const gaps: string[] = [];
  const uncertainties: string[] = [];
  if (titleMatch >= 18) reasons.push("Title aligns with your target roles");
  if (resumeMatched.length) reasons.push(`Résumé mentions ${resumeMatched.slice(0, 6).join(", ")}`);
  if (profileMatched.length) reasons.push(`Confirmed profile lists ${profileMatched.slice(0, 6).join(", ")}`);
  if (requiredGroups.length && !missing.length) reasons.push("Résumé evidence satisfies each identified required skill group");
  if (preferredMatches) reasons.push(`Résumé mentions ${preferredMatches} preferred technical skill(s)`);
  if (capabilities.matchedRequired.length) reasons.push(`Résumé shows evidence of ${capabilities.matchedRequired.map((item) => item.label).join(", ")}`);
  if (levelMatch) reasons.push("Listed seniority matches your preference");
  if (locationMatch) reasons.push(remoteMatch ? "Listing indicates remote work" : "Listing matches the requested nearby area");
  if (matchedBonusCount) reasons.push(`Résumé evidence matches ${matchedBonusCount} bonus qualification(s)`);
  if (missingEvidenceGroups.length) uncertainties.push(`Required skills are not evidenced in the résumé: ${missingEvidenceGroups.map(displayGroup).join(", ")}`);
  if (confirmedSkillGaps.length) gaps.push(`The résumé explicitly states no experience with required qualification(s): ${confirmedSkillGaps.map(displayGroup).join(", ")}`);
  if (capabilities.missingRequired.length) uncertainties.push(`Required engineering capabilities are not evidenced in the résumé: ${capabilities.missingRequired.map((item) => item.label).join(", ")}`);
  if (capabilities.unresolvedRequirements.length) uncertainties.push(`Some mandatory technical capability language could not be classified reliably: ${capabilities.unresolvedRequirements.length} statement(s) need review`);
  if (capabilities.candidateScanIncomplete) uncertainties.push("Selected résumé text exceeds the bounded capability review limit; additional evidence may need manual review");
  if (ambiguousMissing.length) uncertainties.push(`Requirement status is unclear for: ${ambiguousMissing.join(", ")}`);
  if (!requiredGroups.length && !generalGroups.length && !capabilities.requiredGroups.length && !capabilities.unresolvedRequirements.length) {
    uncertainties.push("Required technical skills could not be identified from the listing");
  }
  if (workplace === "unknown") uncertainties.push("Workplace arrangement is unspecified");
  if (!level || !seniority) uncertainties.push("Seniority fit could not be confirmed");
  if (level && seniority && !levelMatch) gaps.push(`Listing indicates ${level} level and your selected or inferred level is ${seniority}`);
  if (descriptionIncomplete) uncertainties.push("Adzuna returned a job-description excerpt; additional qualifications may not be shown");
  const clearanceMentioned = /\b(security clearance|secret clearance|top secret|ts\/sci)\b/i.test(description);
  const clearanceRequired = description.split(/\r?\n|[.!?]/).some((clause) =>
    /\b(security clearance|secret clearance|top secret|ts\/sci)\b/i.test(clause) &&
    /\b(require[ds]?|requirement|must|mandatory)\b/i.test(clause) &&
    !/\b(not required|no clearance|no security clearance|ability to obtain|eligible to obtain)\b/i.test(clause)
  );
  const lacksClearance = /\b(no|without|do not hold|don['’]t have|do not have)\s+(?:(?:a|an|current|active)\s+)*(?:security clearance|secret clearance|top secret clearance|ts\/sci)\b/i.test(resume);
  const disqualifier = clearanceRequired && lacksClearance;
  if (disqualifier) gaps.push("The listing requires clearance and the résumé explicitly states the candidate does not have it");
  else if (clearanceMentioned) uncertainties.push("Verify clearance requirements and eligibility directly");

  const bonusPoints = Math.min(4, matchedBonusCount * 2);
  const skillEvidenceBreadthPoints = Math.min(14, matched.length * 4);
  const seniorityPoints = levelMatch ? 9 : 0;
  const workplacePoints = locationMatch ? 8 : 0;
  const preferredPoints = Math.min(4, preferredMatches * 2);
  const points = titleMatch + requiredPoints + skillEvidenceBreadthPoints + bonusPoints + seniorityPoints + workplacePoints + preferredPoints;
  const majorMandatoryGap = missing.length > 0 || capabilities.missingRequired.length > 0;
  const scoreCap = disqualifier ? { value: 35, reason: "An explicit mandatory clearance conflict is present." }
    : majorMandatoryGap ? { value: 55, reason: "At least one identified mandatory technical qualification lacks supporting résumé or profile evidence." }
    : workplaceAssessment.conflict ? { value: 58, reason: "Provider workplace metadata conflicts with explicit employer language." }
    : seniorityMismatch && seniority === "entry" && level === "senior" ? { value: 42, reason: "The listing is explicitly senior while the selected experience preference is entry-level." }
    : missing.length || clearanceMentioned || descriptionIncomplete || seniorityMismatch ? { value: 72, reason: "A mandatory qualification, clearance mention, incomplete description, or seniority alignment needs review." }
    : { value: 100, reason: "No score cap condition was activated." };
  const pointsRemoved = Math.max(0, points - scoreCap.value);
  const fitScore = Math.round(Math.min(points, scoreCap.value));
  const recommendation: Recommendation = disqualifier || fitScore < 43 ? "skip"
    : fitScore >= 74 && !missing.length && !capabilities.missingRequired.length && !capabilities.unresolvedRequirements.length && !capabilities.candidateScanIncomplete && !clearanceMentioned && !descriptionIncomplete && !seniorityMismatch ? "apply" : "maybe";
  const mandatoryDenominator = requiredGroups.length + capabilities.requiredGroups.length;
  const matchedRequiredEvidence = qualificationEvidenceAssessments
    .filter((item) => item.section === "required" && item.status === "matched")
    .flatMap((item) => item.candidateEvidence.map((evidence) => ({ qualification: item.qualification, ...evidence, specificity: "exact" as const })));
  const capabilityEvidence = capabilities.matchedRequiredEvidence.map((item) => ({
    qualification: item.requirement,
    source: item.source,
    evidence: item.evidence,
    specificity: item.exact ? "exact" as const : "supported" as const,
  }));
  const strongestEvidence = [...matchedRequiredEvidence, ...capabilityEvidence]
    .filter((item, index, all) => all.findIndex((other) => other.qualification === item.qualification && other.source === item.source && other.evidence === item.evidence) === index)
    .slice(0, 8);
  const scoringBreakdown: ScoreBreakdown = {
    components: {
      titleRelevance: { points: titleMatch, maximum: 25 },
      mandatoryCoverage: {
        points: requiredPoints,
        maximum: mandatoryDenominator ? 40 : 14,
        matchedGroups: mandatoryMatchedCount,
        totalGroups: mandatoryDenominator,
        skillGroups: { matched: requiredSkillMatchCount, total: requiredGroups.length },
        capabilityGroups: { matched: requiredCapabilityMatchCount, total: capabilities.requiredGroups.length },
        fallbackApplied: mandatoryDenominator === 0 && matched.length > 0,
      },
      skillEvidenceBreadth: { points: skillEvidenceBreadthPoints, maximum: 14, matchedCount: matched.length, matchedSkills: [...matched] },
      bonusQualifications: { points: bonusPoints, maximum: 4, matchedCount: matchedBonusCount, matchedSkills: matchedBonusSkills, matchedCapabilities: matchedBonusCapabilities.map((item) => item.label) },
      seniorityAlignment: { points: seniorityPoints, maximum: 9, status: levelMatch ? "matched" : seniorityMismatch ? "mismatch" : "unknown" },
      workplaceAlignment: { points: workplacePoints, maximum: 8, status: workplaceAssessment.conflict ? "conflict" : locationMatch ? "matched" : "unknown", basis: remoteMatch ? "remote" : nearby ? "nearby" : "none" },
      preferredQualifications: { points: preferredPoints, maximum: 4, matchedGroups: preferredMatches, totalGroups: preferredGroups.length },
    },
    evidence: {
      matchedRequiredSkills: requiredSkillMatchCount,
      totalRequiredSkills: requiredGroups.length,
      matchedRequiredCapabilities: requiredCapabilityMatchCount,
      totalRequiredCapabilities: capabilities.requiredGroups.length,
      resumeSupportedRequiredSkills: requiredGroups.filter((group) => satisfied(group) && resumeEvidence.some((item) => item.status === "supported" && group.some((skill) => candidateHasSkill(skill, new Set([item.skill]))))).length,
      resumeSupportedRequiredCapabilities: capabilities.matchedRequiredEvidence.filter((item) => item.source === "resume").length,
      exactRequiredCapabilityEvidence: capabilities.matchedRequiredEvidence.filter((item) => item.source === "resume" && item.exact).length,
      strongest: strongestEvidence,
    },
    rawScore: points,
    scoreCap: { ...scoreCap, applied: points > scoreCap.value, pointsRemoved },
    cappedScore: fitScore,
    eligibilityPenalty: 0,
    eligibilityPenalties: [],
    finalAdjustedScore: fitScore,
    recommendation,
    recommendationReasons: recommendation === "apply"
      ? ["The current score meets the Apply threshold and the identified technical checks do not contain an unresolved gap."]
      : recommendation === "skip"
      ? [disqualifier ? "A confirmed mandatory clearance conflict prevents an Apply recommendation." : "The matching score is below the existing minimum threshold for primary recommendations."]
      : ["One or more requirements, evidence signals, or existing score thresholds call for manual review."],
  };
  return {
    fitScore, recommendation, reasons, gaps, uncertainties, scoringBreakdown,
    requiredSkills: uniqueGroups(requiredGroups).map(displayGroup),
    preferredSkills: uniqueGroups(preferredGroups).map(displayGroup),
    bonusSkills: uniqueGroups(qualifications.bonusGroups).map(displayGroup),
    technologyContext: uniqueGroups(qualifications.technologyContextGroups).map(displayGroup),
    capabilityMatches: capabilities.matchedRequired.map((item) => item.label),
    capabilityEvidenceMissing: capabilities.missingRequired.map((item) => item.label),
    bonusQualificationMatches: matchedBonusSkills,
    bonusCapabilityMatches: matchedBonusCapabilities.map((item) => item.label),
    candidateSkillEvidence: candidateEvidence,
    candidateCapabilityEvidence: capabilities.candidateEvidence,
    qualificationEvidenceAssessments,
    candidateEvidenceCompleteness: {
      status: "assessed" as const,
      sourceCharacters: resume.length,
      recognizedSkillCount: candidateEvidence.filter((item) => item.status === "supported").length,
      recognizedCapabilityCount: capabilities.candidateEvidence.length,
      requiredWithoutEvidenceCount: missingEvidenceGroups.length + capabilities.missingRequired.length,
      confirmedSkillGapCount: confirmedSkillGaps.length,
    },
    workplaceAssessment,
  };
}


function candidateHasSkill(requiredSkill: string, candidate: Set<string>): boolean {
  if (candidate.has(requiredSkill)) return true;
  if (requiredSkill === "llm") return ["openai", "anthropic", "gemini", "llama", "ollama", "langchain"].some((skill) => candidate.has(skill));
  return false;
}

function qualificationEvidenceAssessment(
  section: QualificationEvidenceAssessment["section"],
  group: string[],
  satisfied: (skills: string[]) => boolean,
  explicitlyAbsentSkills: Set<string>,
  evidence: CandidateSkillEvidence[],
): QualificationEvidenceAssessment {
  const absent = group.every((skill) => explicitlyAbsentSkills.has(skill));
  const status: QualificationEvidenceAssessment["status"] = satisfied(group) ? "matched"
    : section === "ambiguous" ? "unresolved"
    : absent ? "confirmed_gap" : "missing_evidence";
  return {
    section,
    qualification: displayGroup(group),
    status,
    candidateEvidence: evidence.filter((item) => item.status === "supported" &&
      group.some((skill) => candidateHasSkill(skill, new Set([item.skill])))).map(({ source, evidence: excerpt }) => ({ source, evidence: excerpt })),
  };
}
