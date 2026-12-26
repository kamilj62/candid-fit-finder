export type ResumeEducation = {
  institution: string;
  program: string;
  start: string | null;
  end: string | null;
  evidence: string;
};

export type ResumeEmployment = {
  employer: string;
  title: string;
  start: string | null;
  end: string | null;
  summary: string | null;
  evidence: string;
};

export type ResumeCertification = {
  name: string;
  issuer: string | null;
  date: string | null;
  evidence: string;
};

export type ResumeProject = {
  name: string;
  description: string;
  technologies: string[];
  url: string | null;
  kind: "independent" | "coursework" | "unknown";
  evidence: string;
};

export type ResumeProfileProposal = {
  fullName: string | null;
  contactEmail: string | null;
  phone: string | null;
  portfolioUrl: string | null;
  githubUrl: string | null;
  linkedinUrl: string | null;
  education: ResumeEducation[];
  employment: ResumeEmployment[];
  certifications: ResumeCertification[];
  projects: ResumeProject[];
  technicalSkills: { name: string; evidence: string }[];
  suggestedJobTitles: string[];
  experienceLevel: "entry" | "mid" | "senior" | null;
  experienceLevelEvidence: string | null;
};

const keys = {
  proposal: [
    "fullName", "contactEmail", "phone", "portfolioUrl", "githubUrl", "linkedinUrl",
    "education", "employment", "certifications", "projects", "technicalSkills",
    "suggestedJobTitles", "experienceLevel", "experienceLevelEvidence",
  ],
  education: ["institution", "program", "start", "end", "evidence"],
  employment: ["employer", "title", "start", "end", "summary", "evidence"],
  certification: ["name", "issuer", "date", "evidence"],
  project: ["name", "description", "technologies", "url", "kind", "evidence"],
  skill: ["name", "evidence"],
} as const;

function record(value: unknown, expectedKeys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === expectedKeys.length && expectedKeys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function string(value: unknown, max: number): value is string;
function string(value: unknown, max: number, nullable: true): value is string | null;
function string(value: unknown, max: number, nullable = false): value is string | null {
  if (nullable && value === null) return true;
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function sourceEvidence(value: unknown, resumeText: string): value is string {
  return string(value, 500) && resumeText.toLocaleLowerCase().includes(value.trim().toLocaleLowerCase());
}

function evidenceIncludes(evidence: string, value: string | null): boolean {
  return value === null || evidence.toLocaleLowerCase().includes(value.trim().toLocaleLowerCase());
}

function evidenceCoversTechnologies(evidence: unknown, technologies: unknown): boolean {
  return typeof evidence === "string" && Array.isArray(technologies) && technologies.every((technology) =>
    typeof technology === "string" && evidence.toLocaleLowerCase().includes(technology.toLocaleLowerCase()));
}

function strings(value: unknown, maxItems: number, maxLength: number): value is string[] {
  return Array.isArray(value) && value.length <= maxItems && value.every((item) => string(item, maxLength));
}

function safeUrl(value: unknown, nullable: true): value is string | null;
function safeUrl(value: unknown, nullable: false): value is string;
function safeUrl(value: unknown, nullable: boolean): value is string | null {
  if (nullable && value === null) return true;
  if (!string(value, 500)) return false;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

export function validateResumeProfileProposal(value: unknown, resumeText: string): ResumeProfileProposal | null {
  if (!record(value, keys.proposal)) return null;
  if (
    !string(value.fullName, 120, true) || !string(value.contactEmail, 254, true) ||
    !string(value.phone, 60, true) || !safeUrl(value.portfolioUrl, true) ||
    !safeUrl(value.githubUrl, true) || !safeUrl(value.linkedinUrl, true) ||
    !Array.isArray(value.education) || value.education.length > 20 ||
    !Array.isArray(value.employment) || value.employment.length > 20 ||
    !Array.isArray(value.certifications) || value.certifications.length > 50 ||
    !Array.isArray(value.projects) || value.projects.length > 50 ||
    !Array.isArray(value.technicalSkills) || value.technicalSkills.length > 100 ||
    !strings(value.suggestedJobTitles, 10, 120) ||
    !(value.experienceLevel === null || value.experienceLevel === "entry" || value.experienceLevel === "mid" || value.experienceLevel === "senior") ||
    !string(value.experienceLevelEvidence, 500, true)
  ) return null;

  if (!value.education.every((item) => record(item, keys.education) &&
    string(item.institution, 180) && string(item.program, 180) &&
    string(item.start, 80, true) && string(item.end, 80, true) && sourceEvidence(item.evidence, resumeText) &&
    evidenceIncludes(item.evidence, item.institution) && evidenceIncludes(item.evidence, item.program) &&
    evidenceIncludes(item.evidence, item.start) && evidenceIncludes(item.evidence, item.end) &&
    resumeText.toLocaleLowerCase().includes(item.institution.toLocaleLowerCase()) && resumeText.toLocaleLowerCase().includes(item.program.toLocaleLowerCase()))) return null;

  if (!value.employment.every((item) => record(item, keys.employment) &&
    string(item.employer, 180) && string(item.title, 180) && string(item.start, 80, true) &&
    string(item.end, 80, true) && string(item.summary, 500, true) && sourceEvidence(item.evidence, resumeText) &&
    evidenceIncludes(item.evidence, item.employer) && evidenceIncludes(item.evidence, item.title) &&
    evidenceIncludes(item.evidence, item.start) && evidenceIncludes(item.evidence, item.end) &&
    evidenceIncludes(item.evidence, item.summary) &&
    resumeText.toLocaleLowerCase().includes(item.employer.toLocaleLowerCase()) && resumeText.toLocaleLowerCase().includes(item.title.toLocaleLowerCase()))) return null;

  if (!value.certifications.every((item) => record(item, keys.certification) &&
    string(item.name, 180) && string(item.issuer, 180, true) && string(item.date, 80, true) && sourceEvidence(item.evidence, resumeText) &&
    evidenceIncludes(item.evidence, item.name) && evidenceIncludes(item.evidence, item.issuer) && evidenceIncludes(item.evidence, item.date) &&
    resumeText.toLocaleLowerCase().includes(item.name.toLocaleLowerCase()))) return null;

  if (!value.projects.every((item) => record(item, keys.project) &&
    string(item.name, 180) && string(item.description, 800) && strings(item.technologies, 30, 80) &&
    safeUrl(item.url, true) && (item.kind === "independent" || item.kind === "coursework" || item.kind === "unknown") &&
    typeof item.evidence === "string" &&
    sourceEvidence(item.evidence, resumeText) &&
    evidenceIncludes(item.evidence, item.name) && evidenceIncludes(item.evidence, item.description) &&
    evidenceCoversTechnologies(item.evidence, item.technologies) && evidenceIncludes(item.evidence, item.url) &&
    (item.kind === "unknown" || item.evidence.toLocaleLowerCase().includes(item.kind)) &&
    resumeText.toLocaleLowerCase().includes(item.name.toLocaleLowerCase()))) return null;

  if (!value.technicalSkills.every((item) => record(item, keys.skill) &&
    string(item.name, 80) && sourceEvidence(item.evidence, resumeText) &&
    item.evidence.toLocaleLowerCase().includes(item.name.toLocaleLowerCase()))) return null;

  if (value.contactEmail !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.contactEmail)) return null;
  if (value.fullName !== null && !resumeText.toLocaleLowerCase().includes(value.fullName.toLocaleLowerCase())) return null;
  if (value.contactEmail !== null && !resumeText.toLocaleLowerCase().includes(value.contactEmail.toLocaleLowerCase())) return null;
  if (value.phone !== null) {
    const phoneDigits = value.phone.replace(/\D/g, "");
    if (phoneDigits.length < 7 || !resumeText.replace(/\D/g, "").includes(phoneDigits)) return null;
  }
  for (const url of [value.portfolioUrl, value.githubUrl, value.linkedinUrl]) {
    if (url !== null && !resumeText.includes(url)) return null;
  }
  if (value.experienceLevel !== null && (value.experienceLevelEvidence === null || !sourceEvidence(value.experienceLevelEvidence, resumeText))) return null;
  if (value.experienceLevel === null && value.experienceLevelEvidence !== null) return null;

  return value as ResumeProfileProposal;
}

export function extractContactHints(text: string): Pick<ResumeProfileProposal,
  "contactEmail" | "phone" | "portfolioUrl" | "githubUrl" | "linkedinUrl"> {
  const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? null;
  const phone = text.match(/\b(?:phone|mobile|tel(?:ephone)?)\s*[:-]?\s*(\+?[\d().-\s]{7,24})/i)?.[1]?.trim() ?? null;
  const urls = [...text.matchAll(/https?:\/\/[^\s<>(){}"']+/gi)].flatMap((match) => {
    const url = match[0].replace(/[.,;]+$/, "");
    try {
      const parsed = new URL(url);
      return parsed.protocol === "https:" || parsed.protocol === "http:" ? [{ url, host: parsed.hostname.toLowerCase() }] : [];
    } catch {
      return [];
    }
  });
  const githubUrl = urls.find(({ host }) => host === "github.com" || host.endsWith(".github.io"))?.url ?? null;
  const linkedinUrl = urls.find(({ host }) => host === "linkedin.com" || host.endsWith(".linkedin.com"))?.url ?? null;
  const portfolioUrl = urls.find(({ url }) => url !== githubUrl && url !== linkedinUrl)?.url ?? null;
  return { contactEmail: email, phone, portfolioUrl, githubUrl, linkedinUrl };
}
