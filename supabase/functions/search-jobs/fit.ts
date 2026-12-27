export type Seniority = "entry" | "mid" | "senior";
export type SearchMode = "remote" | "nearby" | "both";
export type Workplace = "remote" | "hybrid" | "onsite" | "unknown";
export type Recommendation = "apply" | "maybe" | "skip";

const knownSkills = [
  "python", "javascript", "typescript", "java", "c++", "c#", "go", "ruby", "php",
  "ci/cd",
  "react", "react native", "node", "node.js", "next.js", "vue", "angular",
  "html", "css", "tailwind", "sql", "postgres", "mysql", "mongodb", "firebase",
  "supabase", "aws", "gcp", "azure", "docker", "kubernetes", "terraform",
  "fastapi", "django", "flask", "express", "rest api", "graphql", "git", "linux",
  "machine learning", "deep learning", "llm", "openai", "anthropic", "rag",
  "langchain", "tensorflow", "pytorch", "scikit-learn", "pandas", "numpy",
  "xgboost", "opencv", "mediapipe", "vercel",
];

const aliases: Record<string, string> = {
  go: "go(?:lang)?",
  "ci/cd": "(?:ci\\s*[/&+]\\s*cd|cicd)",
  postgres: "postgres(?:ql)?",
  react: "react(?!\\s+native\\b)",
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
  let section: "required" | "preferred" | null = null;
  const clauses = description.split(/\r?\n|;|[.!?](?=\s|$)|(?=\b(?:preferred|nice to have|bonus):)/i);
  for (const clause of clauses) {
    if (/^\s*(?:about us|responsibilities|benefits|compensation)\b/i.test(clause)) section = null;
    const preference = /\b(preferred|ideally|a plus|nice.to.have|bonus|desirable|optional|not required)\b/i.test(clause);
    const requirement = /\b(required|requirements|must have|mandatory|minimum qualifications|essential)\b/i.test(clause);
    const classification: "required" | "preferred" | "ambiguous" = preference ? "preferred" : requirement ? "required" : section ?? "ambiguous";
    // Standalone headings apply to subsequent list items. Inline labels apply only to this clause.
    if ((preference || requirement) && /^\s*[^:]+:\s*$/.test(clause)) {
      section = classification === "ambiguous" ? null : classification;
      continue;
    }
    const groups = skillGroups(clause);
    if (classification === "ambiguous" &&
        !/\b(?:experience|proficiency|knowledge|familiarity|expertise)\b/i.test(clause) &&
        !groups.some((group) => group.length > 1)) continue;
    const destination = classification === "required" ? requiredGroups : classification === "preferred" ? preferredGroups : ambiguousGroups;
    destination.push(...groups);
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
  };
}

export interface ExperienceRequirementSummary {
  requiredYears: number | null;
  preferredYears: number | null;
  ambiguousYears: number | null;
  requiredEvidence: string[];
  preferredEvidence: string[];
  ambiguousEvidence: string[];
}

const yearWords: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

/** Extracts explicit experience-year statements without assigning meaning to employer level numbers. */
export function extractExperienceRequirements(description: string): ExperienceRequirementSummary {
  const result: ExperienceRequirementSummary = {
    requiredYears: null, preferredYears: null, ambiguousYears: null,
    requiredEvidence: [], preferredEvidence: [], ambiguousEvidence: [],
  };
  let section: "required" | "preferred" | null = null;
  const lines = description.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const heading = line.match(/^([^:]{2,50}):\s*(.*)$/);
    const headingText = heading?.[1] ?? line;
    const rest = heading?.[2];
    if (/^\s*(?:preferred(?: qualifications| experience)?|nice to have|desired qualifications|bonus qualifications)\s*:?\s*$/i.test(line)) {
      section = "preferred";
      continue;
    }
    if (/^\s*(?:requirements?|required|required qualifications|minimum qualifications|minimum experience|must have)\s*:?\s*$/i.test(line)) {
      section = "required";
      continue;
    }
    if (/^(?:responsibilities|about us|benefits|compensation|what you(?:'|’)ll do)\b/i.test(line)) {
      section = null;
      continue;
    }
    const lineSection = heading && rest !== undefined && /^experience(?: requirements?)?$/i.test(headingText.trim())
      ? null
      : heading && rest !== undefined && /\b(?:preferred|nice to have|desired qualifications|bonus qualifications)\b/i.test(headingText)
      ? "preferred"
      : heading && rest !== undefined && /\b(?:requirements?|required|required qualifications|minimum qualifications|minimum experience|must have)\b/i.test(headingText)
      ? "required"
      : section;
    const text = heading && rest ? rest : line;
    const clauses = text.split(/(?<=[.!?;])\s+|,\s*(?=(?:preferred|ideally|nice.to.have|a plus|bonus|desired|desirable)\b)/i)
      .map((clause) => clause.trim()).filter(Boolean);
    for (const clause of clauses) {
      for (const match of clause.matchAll(/\b(at least\s+|minimum(?: of)?\s+|min\.?\s+)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s*(?:[-–—]|to)\s*(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten))?\s*\+?\s+years?\s*(?:of\s+)?(?:(?:relevant|related|professional|work|industry|commercial|engineering|software|hands.on)\s+)*(?:experience|exp\b|in\b)?/giu)) {
        const yearToken = match[2].toLowerCase();
        const years = /^\d+$/.test(yearToken) ? Number(yearToken) : yearWords[yearToken];
        if (!Number.isInteger(years) || years < 0 || years > 50) continue;
        const explicitlyPreferred = lineSection === "preferred" || /\b(preferred|ideally|nice.to.have|a plus|bonus|desired|desirable)\b/i.test(clause);
        const explicitlyRequired = Boolean(match[1]) || /\b(required|requirement|must have|mandatory|minimum qualifications|essential)\b/i.test(clause) || lineSection === "required";
        if (!/\bexperience\b|\bin\b/i.test(match[0]) && !explicitlyPreferred && !explicitlyRequired) continue;
        const category = explicitlyPreferred ? "preferred" : explicitlyRequired ? "required" : "ambiguous";
        if (category === "required") {
          result.requiredYears = Math.max(result.requiredYears ?? 0, years);
          result.requiredEvidence.push(clause);
        } else if (category === "preferred") {
          result.preferredYears = Math.max(result.preferredYears ?? 0, years);
          result.preferredEvidence.push(clause);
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
      ...clause.matchAll(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s*\+?\s+years?\s+(?:of\s+)?(?:(?:professional|software|engineering|technical|relevant)\s+){1,3}experience\b/giu),
      ...clause.matchAll(/\b(?:professional|software|engineering|technical)\s+(?:software\s+|engineering\s+)?experience\s*[:,-]?\s*(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s*\+?\s+years?\b/giu),
    ];
    for (const match of matches) {
      const token = match[1].toLowerCase();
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
  title, description, resume, resumeSkills, targets, seniority, workplace, nearby, descriptionIncomplete = false,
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
}) {
  const candidate = new Set(resumeSkills);
  const { requiredGroups, preferredGroups, ambiguousGroups } = extractQualifications(description);
  const matched = extractSkills(description).filter((skill) => candidate.has(skill));
  const satisfied = (group: string[]) => group.some((skill) => candidate.has(skill));
  const missing = requiredGroups.filter((group) => !satisfied(group)).map(displayGroup);
  const requiredPoints = requiredGroups.length
    ? 40 * requiredGroups.filter(satisfied).length / requiredGroups.length
    : matched.length ? 14 : 0;
  const titleMatch = titlePoints(title, targets);
  const level = titleSeniority(title);
  const levelMatch = level && seniority && level === seniority;
  const seniorityMismatch = Boolean(level && seniority && !levelMatch);
  const locationMatch = workplace === "remote" || nearby;
  const preferredMatches = preferredGroups.filter(satisfied).length;
  const ambiguousMissing = ambiguousGroups.filter((group) => !satisfied(group)).map(displayGroup);

  const reasons: string[] = [];
  const gaps: string[] = [];
  const uncertainties: string[] = [];
  if (titleMatch >= 18) reasons.push("Title aligns with your target roles");
  if (matched.length) reasons.push(`Résumé mentions ${matched.slice(0, 6).join(", ")}`);
  if (requiredGroups.length && !missing.length) reasons.push("Résumé evidence satisfies each identified required skill group");
  if (preferredMatches) reasons.push(`Résumé mentions ${preferredMatches} preferred technical skill(s)`);
  if (levelMatch) reasons.push("Listed seniority matches your preference");
  if (locationMatch) reasons.push(workplace === "remote" ? "Listing indicates remote work" : "Listing matches the requested area");
  if (missing.length) gaps.push(`Required skills not evidenced in the résumé: ${missing.join(", ")}`);
  if (ambiguousMissing.length) uncertainties.push(`Requirement status is unclear for: ${ambiguousMissing.join(", ")}`);
  if (!requiredGroups.length) uncertainties.push("Required technical skills could not be identified from the listing");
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

  const points = titleMatch + requiredPoints + Math.min(14, matched.length * 4) +
    (levelMatch ? 9 : 0) + (locationMatch ? 8 : 0) + Math.min(4, preferredMatches * 2);
  const fitScore = Math.round(Math.min(points,
    disqualifier ? 35
      : seniorityMismatch && seniority === "entry" && level === "senior" ? 42
      : missing.length || clearanceMentioned || descriptionIncomplete || seniorityMismatch ? 72
      : 100
  ));
  const recommendation: Recommendation = disqualifier || fitScore < 43 ? "skip"
    : fitScore >= 74 && !missing.length && !clearanceMentioned && !descriptionIncomplete && !seniorityMismatch ? "apply" : "maybe";
  return {
    fitScore, recommendation, reasons, gaps, uncertainties,
    requiredSkills: uniqueGroups(requiredGroups).map(displayGroup),
    preferredSkills: uniqueGroups(preferredGroups).map(displayGroup),
  };
}
