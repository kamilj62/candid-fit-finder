export type Seniority = "entry" | "mid" | "senior";
export type SearchMode = "remote" | "nearby" | "both";
export type Workplace = "remote" | "hybrid" | "onsite" | "unknown";
export type Recommendation = "apply" | "maybe" | "skip";

const knownSkills = [
  "python", "javascript", "typescript", "java", "c++", "c#", "go", "ruby", "php",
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

function titleSeniority(title: string): Seniority | null {
  if (/\b(intern|internship|junior|jr|entry.level|associate|new grad)\b/i.test(title)) return "entry";
  if (/\b(senior|sr|staff|principal|lead|architect|director|vp|head of)\b/i.test(title)) return "senior";
  if (/\b(mid.level|intermediate)\b/i.test(title)) return "mid";
  return null;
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
  const required = new Set<string>();
  const preferred = new Set<string>();
  let section: "required" | "preferred" | null = null;
  const clauses = description.split(/\r?\n|;|[.!?](?=\s|$)|(?=\b(?:preferred|nice to have|bonus):)/i);
  for (const clause of clauses) {
    if (/^\s*(?:about us|responsibilities|benefits|compensation)\b/i.test(clause)) section = null;
    const preference = /\b(preferred|ideally|a plus|nice.to.have|bonus|desirable|optional|not required)\b/i.test(clause);
    const requirement = /\b(required|requirements|must have|mandatory|minimum qualifications|essential)\b/i.test(clause);
    const classification: "required" | "preferred" | null = preference ? "preferred" : requirement ? "required" : section;
    if (!classification) continue;
    // Standalone headings apply to subsequent list items. Inline labels apply only to this clause.
    if ((preference || requirement) && /^\s*[^:]+:\s*$/.test(clause)) section = classification;
    for (const skill of extractSkills(clause)) (classification === "required" ? required : preferred).add(skill);
  }
  return { required: [...required], preferred: [...preferred].filter((skill) => !required.has(skill)) };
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
  title, description, resume, resumeSkills, targets, seniority, workplace, nearby,
}: {
  title: string;
  description: string;
  resume: string;
  resumeSkills: string[];
  targets: string[];
  seniority: Seniority | null;
  workplace: Workplace;
  nearby: boolean;
}) {
  const candidate = new Set(resumeSkills);
  const { required, preferred } = extractQualifications(description);
  const matched = extractSkills(description).filter((skill) => candidate.has(skill));
  const missing = required.filter((skill) => !candidate.has(skill));
  const requiredPoints = required.length ? 40 * (required.length - missing.length) / required.length : matched.length ? 14 : 0;
  const titleMatch = titlePoints(title, targets);
  const level = titleSeniority(title);
  const levelMatch = level && seniority && level === seniority;
  const locationMatch = workplace === "remote" || nearby;
  const preferredMatches = preferred.filter((skill) => candidate.has(skill)).length;

  const reasons: string[] = [];
  const gaps: string[] = [];
  const uncertainties: string[] = [];
  if (titleMatch >= 18) reasons.push("Title aligns with your target roles");
  if (matched.length) reasons.push(`Résumé mentions ${matched.slice(0, 6).join(", ")}`);
  if (required.length && !missing.length) reasons.push("Résumé mentions all identified required technical skills");
  if (preferredMatches) reasons.push(`Résumé mentions ${preferredMatches} preferred technical skill(s)`);
  if (levelMatch) reasons.push("Listed seniority matches your preference");
  if (locationMatch) reasons.push(workplace === "remote" ? "Listing indicates remote work" : "Listing matches the requested area");
  if (missing.length) gaps.push(`Required skills not evidenced in the résumé: ${missing.join(", ")}`);
  if (!required.length) uncertainties.push("Required technical skills could not be identified from the listing");
  if (workplace === "unknown") uncertainties.push("Workplace arrangement is unspecified");
  if (!level || !seniority) uncertainties.push("Seniority fit could not be confirmed");
  if (level && seniority && !levelMatch) gaps.push(`Listing indicates ${level} level and your selected or inferred level is ${seniority}`);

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
  const fitScore = Math.round(Math.min(points, disqualifier ? 35 : missing.length || clearanceMentioned ? 72 : 100));
  const recommendation: Recommendation = disqualifier || fitScore < 43 ? "skip"
    : fitScore >= 74 && !missing.length && !clearanceMentioned ? "apply" : "maybe";
  return { fitScore, recommendation, reasons, gaps, uncertainties, requiredSkills: required, preferredSkills: preferred };
}
