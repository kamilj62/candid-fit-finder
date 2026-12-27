export type ResumeEducation = {
  institution: string;
  program: string;
  start: string | null;
  end: string | null;
  evidence: string;
  dateText?: string | null;
  credentialType?: "degree" | "certificate" | "professional_training" | "coursework" | "unknown";
  completionStatus?: "completed" | "in_progress" | "not_stated";
  degreeLevel?: "doctoral" | "masters" | "bachelors" | "associate" | "other" | "unknown";
  fieldOfStudy?: string | null;
  enrollmentStatus?: "current" | "completed" | "not_enrolled" | "unknown";
  graduationDate?: string | null;
};

export type ResumeExperienceType = "employee" | "self_employed" | "volunteer" | "independent_project" | "internship" | "contract" | "unknown";

export type ResumeEmployment = {
  employer: string;
  title: string;
  start: string | null;
  end: string | null;
  summary: string | null;
  evidence: string;
  experienceType?: ResumeExperienceType;
  technologies?: string[];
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
  capabilities?: string[];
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

const nullableString = { type: ["string", "null"] } as const;
const evidenceString = { type: "string", minLength: 1, maxLength: 500 } as const;

/** Strict JSON Schema sent to structured-output providers. The validator below remains authoritative. */
export const RESUME_PROFILE_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: [
    "fullName", "contactEmail", "phone", "portfolioUrl", "githubUrl", "linkedinUrl",
    "education", "employment", "certifications", "projects", "technicalSkills",
    "suggestedJobTitles", "experienceLevel", "experienceLevelEvidence",
  ],
  properties: {
    fullName: nullableString,
    contactEmail: nullableString,
    phone: nullableString,
    portfolioUrl: nullableString,
    githubUrl: nullableString,
    linkedinUrl: nullableString,
    education: { type: "array", maxItems: 20, items: { type: "object", additionalProperties: false, required: ["institution", "program", "start", "end", "evidence"], properties: { institution: { type: "string" }, program: { type: "string" }, start: nullableString, end: nullableString, evidence: evidenceString, dateText: nullableString, credentialType: { type: "string", enum: ["degree", "certificate", "professional_training", "coursework", "unknown"] }, completionStatus: { type: "string", enum: ["completed", "in_progress", "not_stated"] }, degreeLevel: { type: "string", enum: ["doctoral", "masters", "bachelors", "associate", "other", "unknown"] }, fieldOfStudy: nullableString, enrollmentStatus: { type: "string", enum: ["current", "completed", "not_enrolled", "unknown"] }, graduationDate: nullableString } } },
    employment: { type: "array", maxItems: 20, items: { type: "object", additionalProperties: false, required: ["employer", "title", "start", "end", "summary", "evidence"], properties: { employer: { type: "string" }, title: { type: "string" }, start: nullableString, end: nullableString, summary: nullableString, evidence: evidenceString, experienceType: { type: "string", enum: ["employee", "self_employed", "volunteer", "independent_project", "internship", "contract", "unknown"] }, technologies: { type: "array", maxItems: 30, items: { type: "string", maxLength: 80 } } } } },
    certifications: { type: "array", maxItems: 50, items: { type: "object", additionalProperties: false, required: ["name", "issuer", "date", "evidence"], properties: { name: { type: "string" }, issuer: nullableString, date: nullableString, evidence: evidenceString } } },
    projects: { type: "array", maxItems: 50, items: { type: "object", additionalProperties: false, required: ["name", "description", "technologies", "url", "kind", "evidence"], properties: { name: { type: "string" }, description: { type: "string" }, technologies: { type: "array", maxItems: 30, items: { type: "string" } }, url: nullableString, kind: { type: "string", enum: ["independent", "coursework", "unknown"] }, evidence: evidenceString, capabilities: { type: "array", maxItems: 20, items: { type: "string", maxLength: 120 } } } } },
    technicalSkills: { type: "array", maxItems: 100, items: { type: "object", additionalProperties: false, required: ["name", "evidence"], properties: { name: { type: "string" }, evidence: evidenceString } } },
    suggestedJobTitles: { type: "array", maxItems: 10, items: { type: "string", maxLength: 120 } },
    experienceLevel: { type: ["string", "null"], enum: ["entry", "mid", "senior", null] },
    experienceLevelEvidence: nullableString,
  },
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

function recordWithOptional(value: unknown, requiredKeys: readonly string[], optionalKeys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return requiredKeys.every((key) => actual.includes(key)) && actual.every((key) => requiredKeys.includes(key) || optionalKeys.includes(key));
}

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

function evidenceSupportsCapabilities(evidence: unknown, capabilities: unknown): boolean {
  if (typeof evidence !== "string" || !Array.isArray(capabilities)) return false;
  const text = evidence.toLocaleLowerCase();
  const supported = (capability: string): boolean => {
    const claim = capability.trim().toLocaleLowerCase();
    if (!claim) return false;
    if (text.includes(claim)) return true;
    const actionBefore = (artifact: string) => new RegExp(`\\b(?:built|developed|implemented|created|designed|deployed|shipped|launched|evaluated|tested|orchestrated)\\b[^.!?;]{0,100}\\b(?:${artifact})\\b`, "i").test(evidence);
    const actionAfter = (artifact: string) => new RegExp(`\\b(?:${artifact})\\b[^.!?;]{0,100}\\b(?:built|developed|implemented|created|designed|deployed|shipped|launched|evaluated|tested|orchestrated)\\b`, "i").test(evidence);
    if (/^(?:api development|api implementation)$/i.test(claim)) return actionBefore("apis?|rest(?:ful)? endpoints?|api services?") || actionAfter("apis?|rest(?:ful)? endpoints?|api services?");
    if (/^(?:agent development and orchestration|agent development|agent orchestration)$/i.test(claim)) return actionBefore("agents?|agent workflows?|multi[ -]?agent systems?") || actionAfter("agents?|agent workflows?|multi[ -]?agent systems?");
    if (/^(?:software testing|automated testing)$/i.test(claim)) return actionBefore("tests?|test suites?|testing") || actionAfter("tests?|test suites?|testing");
    if (/^(?:model or software evaluation|evaluation workflows?)$/i.test(claim)) return actionBefore("evaluations?|evals?|benchmarks?") || actionAfter("evaluations?|evals?|benchmarks?");
    if (/^(?:application deployment|cloud deployment)$/i.test(claim)) return actionBefore("applications?|services?|systems?|products?") || actionAfter("applications?|services?|systems?|products?");
    if (/^(?:product development and delivery|product delivery)$/i.test(claim)) return actionBefore("products?|applications?|platforms?") || actionAfter("products?|applications?|platforms?");
    if (/^(?:applied ai or machine learning|applied ai|machine learning development)$/i.test(claim)) return actionBefore("(?:ai|machine learning|ml|computer vision|language model)s?") || actionAfter("(?:ai|machine learning|ml|computer vision|language model)s?");
    if (/^independent software projects?$/i.test(claim)) return /\b(?:independent|personal|side)\s+projects?\b/i.test(evidence);
    return false;
  };
  return capabilities.every((capability) => typeof capability === "string" && capability.length <= 120 && supported(capability));
}

function strings(value: unknown, maxItems: number, maxLength: number): value is string[] {
  return Array.isArray(value) && value.length <= maxItems && value.every((item) => string(item, maxLength));
}

function educationDate(value: unknown): value is string | null {
  if (value === null) return true;
  if (!string(value, 80)) return false;
  return /^(?:(?:19|20)\d{2}(?:[-–—](?:(?:19|20)?\d{2}))?|(?:19|20)\d{2}-(?:0[1-9]|1[0-2])|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(?:19|20)\d{2}|present|current)$/i.test(value.trim());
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

  if (!value.education.every((item) => recordWithOptional(item, keys.education, ["dateText", "credentialType", "completionStatus", "degreeLevel", "fieldOfStudy", "enrollmentStatus", "graduationDate"]) &&
    string(item.institution, 180) && string(item.program, 180) &&
    educationDate(item.start) && educationDate(item.end) && sourceEvidence(item.evidence, resumeText) &&
    (item.dateText === undefined || item.dateText === null || educationDate(item.dateText) && evidenceIncludes(item.evidence, item.dateText)) &&
    (item.credentialType === undefined || ["degree", "certificate", "professional_training", "coursework", "unknown"].includes(String(item.credentialType))) &&
    (item.completionStatus === undefined || ["completed", "in_progress", "not_stated"].includes(String(item.completionStatus))) &&
    (item.degreeLevel === undefined || ["doctoral", "masters", "bachelors", "associate", "other", "unknown"].includes(String(item.degreeLevel))) &&
    (item.fieldOfStudy === undefined || string(item.fieldOfStudy, 120, true) && evidenceIncludes(item.evidence, item.fieldOfStudy)) &&
    (item.enrollmentStatus === undefined || ["current", "completed", "not_enrolled", "unknown"].includes(String(item.enrollmentStatus))) &&
    (item.graduationDate === undefined || item.graduationDate === null || educationDate(item.graduationDate) && evidenceIncludes(item.evidence, item.graduationDate)) &&
    (item.degreeLevel === undefined || item.degreeLevel === "unknown" || item.degreeLevel === "other" || item.degreeLevel === "doctoral" && /\b(?:ph\s*\.?\s*d\.?|doctorate|doctoral)\b/i.test(item.evidence) || item.degreeLevel === "masters" && /\b(?:master(?:'s)?|m\s*\.?\s*s\.?|m\s*\.?\s*a\.?)\b/i.test(item.evidence) || item.degreeLevel === "bachelors" && /\b(?:bachelor(?:'s)?|b\s*\.?\s*s\.?|b\s*\.?\s*a\.?)\b/i.test(item.evidence) || item.degreeLevel === "associate" && /\b(?:associate(?:'s)?|a\s*\.?\s*a\.?)\b/i.test(item.evidence)) &&
    (item.enrollmentStatus === undefined || item.enrollmentStatus === "unknown" || item.enrollmentStatus === "current" && /\b(?:currently enrolled|enrolled|pursuing|in progress)\b/i.test(item.evidence) || item.enrollmentStatus === "completed" && /\b(?:completed|graduated|earned|awarded)\b/i.test(item.evidence) || item.enrollmentStatus === "not_enrolled" && /\bnot currently enrolled\b/i.test(item.evidence)) &&
    (item.credentialType === undefined || item.credentialType === "unknown" || item.credentialType === "degree" && /\b(?:b\.?s\.?|b\.?a\.?|m\.?s\.?|m\.?a\.?|a\.?a\.?|ph\.?d\.?|bachelor|master|associate|doctorate|degree)\b/i.test(item.evidence) || item.credentialType === "certificate" && /\bcertificate\b/i.test(item.evidence) || item.credentialType === "professional_training" && /\b(?:training|bootcamp|course|program)\b/i.test(item.evidence) || item.credentialType === "coursework" && /\b(?:coursework|class)\b/i.test(item.evidence)) &&
    (item.completionStatus === undefined || item.completionStatus === "not_stated" || item.completionStatus === "completed" && /\b(?:completed|graduated|earned|awarded)\b/i.test(item.evidence) || item.completionStatus === "in_progress" && /\b(?:in progress|currently enrolled|ongoing|expected to complete)\b/i.test(item.evidence)) &&
    evidenceIncludes(item.evidence, item.institution) && evidenceIncludes(item.evidence, item.program) &&
    evidenceIncludes(item.evidence, item.start) && evidenceIncludes(item.evidence, item.end) &&
    resumeText.toLocaleLowerCase().includes(item.institution.toLocaleLowerCase()) && resumeText.toLocaleLowerCase().includes(item.program.toLocaleLowerCase()))) return null;

  const experienceTypes = ["employee", "self_employed", "volunteer", "independent_project", "internship", "contract", "unknown"];
  const explicitExperienceEvidence: Record<string, RegExp> = {
    employee: /\b(?:employee|employed|staff member|paid employee|paid position)\b/i,
    self_employed: /\b(?:self[- ]employed|freelance|sole proprietor)\b/i,
    volunteer: /\bvolunteer(?:ed|ing)?\b/i,
    independent_project: /\b(?:independent|personal) project\b/i,
    internship: /\bintern(?:ship|ed|ing)?\b/i,
    contract: /\bcontract(?:or|ual)?\b/i,
  };
  if (!value.employment.every((item) => recordWithOptional(item, keys.employment, ["experienceType", "technologies"]) &&
    string(item.employer, 180) && string(item.title, 180) && string(item.start, 80, true) &&
    string(item.end, 80, true) && string(item.summary, 500, true) && sourceEvidence(item.evidence, resumeText) &&
    (item.experienceType === undefined || experienceTypes.includes(String(item.experienceType))) &&
    (item.technologies === undefined || strings(item.technologies, 30, 80) && evidenceCoversTechnologies(item.evidence, item.technologies)) &&
    (typeof item.experienceType !== "string" || item.experienceType === "unknown" || explicitExperienceEvidence[item.experienceType]?.test(item.evidence) === true) &&
    evidenceIncludes(item.evidence, item.employer) && evidenceIncludes(item.evidence, item.title) &&
    evidenceIncludes(item.evidence, item.start) && evidenceIncludes(item.evidence, item.end) &&
    evidenceIncludes(item.evidence, item.summary) &&
    resumeText.toLocaleLowerCase().includes(item.employer.toLocaleLowerCase()) && resumeText.toLocaleLowerCase().includes(item.title.toLocaleLowerCase()))) return null;

  if (!value.certifications.every((item) => record(item, keys.certification) &&
    string(item.name, 180) && string(item.issuer, 180, true) && string(item.date, 80, true) && sourceEvidence(item.evidence, resumeText) &&
    evidenceIncludes(item.evidence, item.name) && evidenceIncludes(item.evidence, item.issuer) && evidenceIncludes(item.evidence, item.date) &&
    resumeText.toLocaleLowerCase().includes(item.name.toLocaleLowerCase()))) return null;

  if (!value.projects.every((item) => recordWithOptional(item, keys.project, ["capabilities"]) &&
    string(item.name, 180) && string(item.description, 800) && strings(item.technologies, 30, 80) &&
    (item.capabilities === undefined || strings(item.capabilities, 20, 120) && evidenceSupportsCapabilities(item.evidence, item.capabilities)) &&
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
  const phone = text.match(/\b(?:phone|mobile|tel(?:ephone)?)\s*[:-]?\s*(\+?[\d().-\s]{7,24})/i)?.[1]?.trim().replace(/[.,;]+$/, "") ?? null;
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

/** Extract only compact, explicitly labeled skill lists; each retained skill carries its exact source fragment. */
export function extractExplicitTechnicalSkills(text: string): { name: string; evidence: string }[] {
  const skills = new Map<string, { name: string; evidence: string }>();
  const heading = /^\s*(?:technical\s+skills?|skills?|tech(?:nology)?\s+stack|technologies|programming\s+languages|frameworks)\s*[:-]\s*(.{1,600})$/i;
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(heading);
    if (!match) continue;
    for (const raw of match[1].split(/[,;|•]/)) {
      for (const separated of raw.split(/\s+(?:and|&)\s+/i)) {
        const name = separated.trim().replace(/^[\s*•-]+|[\s.,;]+$/g, "");
        if (!name || name.length > 80) continue;
        const key = name.toLocaleLowerCase();
        if (!skills.has(key)) skills.set(key, { name, evidence: name });
        if (skills.size >= 100) return [...skills.values()];
      }
    }
  }
  return [...skills.values()];
}
