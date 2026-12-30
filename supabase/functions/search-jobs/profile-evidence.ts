import { extractEngineeringCapabilities, extractSkillEvidence, extractSkills, type CandidateCapabilityEvidence, type CandidateSkillEvidence } from "./fit.ts";
import { capabilityDefinitions, capabilityFromProfileLabel } from "./capability-ontology.ts";

export type ConfirmationState = "unknown" | "unconfirmed" | "confirmed" | "contradicted";
export type DegreeLevel = "doctoral" | "masters" | "bachelors" | "associate" | "other" | "unknown";
export type ProfileEducationRecord = {
  institution: string;
  program: string;
  degreeLevel: DegreeLevel;
  fieldOfStudy: string;
  completionStatus: string;
  enrollmentStatus: "current" | "completed" | "not_enrolled" | "unknown";
  graduationDate: string;
  evidence: string;
  confirmed: boolean;
  credentialType?: string;
  durationMonths?: number | null;
};
export type ProfileEmploymentRecord = {
  organization: string;
  title: string;
  summary: string;
  technologies: string[];
  experienceType: string;
  start: string;
  end: string;
  confirmed: boolean;
};
export type ProfileProjectRecord = {
  name: string;
  description: string;
  technologies: string[];
  capabilities: string[];
  kind: "independent" | "coursework" | "unknown";
  confirmed: boolean;
};
export type ExplicitEligibilityClaim = {
  status: ConfirmationState;
  degreeLevel: DegreeLevel;
  fieldOfStudy: string;
  graduationDate: string;
  years: number | null;
};
export type FederalEligibilitySnapshot = {
  citizenship: "unknown" | "us_citizen" | "us_national" | "permanent_resident" | "other_authorized" | "not_eligible";
  veteran: "unknown" | "veteran" | "not_veteran";
  federalEmployment: "unknown" | "current_or_former" | "none";
  clearance: "unknown" | "none" | "confidential" | "secret" | "top_secret" | "sci" | "other";
};
export type CandidateProfileSnapshot = {
  technicalSkills: string[];
  education: ProfileEducationRecord[];
  employment: ProfileEmploymentRecord[];
  certifications: Array<{ name: string; issuer: string; date: string; confirmed: boolean; completionStatus?: string; fieldOfStudy?: string; credentialType?: string; durationMonths?: number | null }>;
  projects: ProfileProjectRecord[];
  educationHistoryComplete: boolean;
  currentEnrollment: ExplicitEligibilityClaim;
  recentGraduate: ExplicitEligibilityClaim;
  professionalExperience: ExplicitEligibilityClaim;
  /** Optional self-declarations. These are never inferred from résumé text. */
  federalEligibility: FederalEligibilitySnapshot;
};
export type ProfileEvidence = {
  skills: CandidateSkillEvidence[];
  capabilities: CandidateCapabilityEvidence[];
};

export function emptyCandidateProfile(): CandidateProfileSnapshot {
  return {
    technicalSkills: [], education: [], employment: [], certifications: [], projects: [], educationHistoryComplete: false,
    currentEnrollment: emptyClaim(), recentGraduate: emptyClaim(), professionalExperience: emptyClaim(), federalEligibility: emptyFederalEligibility(),
  };
}

const emptyClaim = (): ExplicitEligibilityClaim => ({ status: "unknown", degreeLevel: "unknown", fieldOfStudy: "", graduationDate: "", years: null });
export const emptyFederalEligibility = (): FederalEligibilitySnapshot => ({
  citizenship: "unknown", veteran: "unknown", federalEmployment: "unknown", clearance: "unknown",
});
const bounded = (value: unknown, limit: number): string => typeof value === "string" ? value.trim().slice(0, limit) : "";
const boundedDurationMonths = (value: unknown): number | null | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1200 ? value : undefined;
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function records(value: unknown, limit: number): Record<string, unknown>[] {
  return Array.isArray(value) ? value.slice(0, limit).map(record).filter((item): item is Record<string, unknown> => item !== null) : [];
}
function degreeLevel(value: unknown): DegreeLevel {
  return value === "doctoral" || value === "masters" || value === "bachelors" || value === "associate" || value === "other" ? value : "unknown";
}
function confirmation(value: unknown): ConfirmationState {
  return value === "confirmed" || value === "contradicted" || value === "unconfirmed" ? value : "unknown";
}
function recordConfirmed(item: Record<string, unknown>): boolean {
  const explicit = confirmation(item.confirmation_status);
  return explicit === "confirmed" || item.confirmation_status === undefined && item.verified === true;
}
function enrollment(value: unknown): ProfileEducationRecord["enrollmentStatus"] {
  return value === "current" || value === "completed" || value === "not_enrolled" ? value : "unknown";
}
function stringList(value: unknown, count: number, length: number): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.slice(0, count).flatMap((item) => typeof item === "string" && item.trim() ? [item.trim().slice(0, length)] : []))];
}
function eligibilityClaim(value: unknown): ExplicitEligibilityClaim {
  const item = record(value);
  if (!item) return emptyClaim();
  const years = typeof item.years === "number" && Number.isFinite(item.years) && item.years >= 0 && item.years <= 60 ? item.years : null;
  return {
    status: confirmation(item.status),
    degreeLevel: degreeLevel(item.degree_level),
    fieldOfStudy: bounded(item.field_of_study, 120),
    graduationDate: bounded(item.graduation_date, 40),
    years,
  };
}
function federalEligibility(value: unknown): FederalEligibilitySnapshot {
  const item = record(value) ?? {};
  const isOneOf = <T extends string>(candidate: unknown, allowed: readonly T[]): T =>
    typeof candidate === "string" && allowed.includes(candidate as T) ? candidate as T : "unknown" as T;
  return {
    citizenship: isOneOf(item.citizenship, ["us_citizen", "us_national", "permanent_resident", "other_authorized", "not_eligible"] as const),
    veteran: isOneOf(item.veteran, ["veteran", "not_veteran"] as const),
    federalEmployment: isOneOf(item.federal_employment, ["current_or_former", "none"] as const),
    clearance: isOneOf(item.clearance, ["none", "confidential", "secret", "top_secret", "sci", "other"] as const),
  };
}

/** Accepts only the small, authenticated profile projection read by search-jobs. */
export function normalizeCandidateProfile(value: unknown): CandidateProfileSnapshot {
  const root = record(value) ?? {};
  const education = records(root.education, 50).flatMap((item) => {
    const institution = bounded(item.institution ?? item.organization, 180);
    const program = bounded(item.program ?? item.title, 180);
    if (!institution && !program) return [];
    return [{
      institution, program, degreeLevel: degreeLevel(item.degree_level ?? item.degreeLevel),
      fieldOfStudy: bounded(item.field_of_study ?? item.fieldOfStudy, 120),
      completionStatus: bounded(item.completion_status ?? item.completionStatus, 40),
      enrollmentStatus: enrollment(item.enrollment_status ?? item.enrollmentStatus),
      graduationDate: bounded(item.graduation_date ?? item.graduationDate ?? item.end, 40),
      evidence: bounded(item.evidence, 500), confirmed: recordConfirmed(item),
      ...(typeof (item.credential_type ?? item.credentialType) === "string" ? { credentialType: bounded(item.credential_type ?? item.credentialType, 50) } : {}),
      ...(boundedDurationMonths(item.duration_months ?? item.durationMonths) !== undefined ? { durationMonths: boundedDurationMonths(item.duration_months ?? item.durationMonths) } : {}),
    }];
  });
  const employment = records(root.employment, 50).flatMap((item) => {
    const title = bounded(item.title, 180);
    const organization = bounded(item.organization ?? item.employer, 180);
    if (!title && !organization) return [];
    return [{
      organization, title, summary: bounded(item.summary, 1200),
      technologies: stringList(item.technologies, 60, 80),
      experienceType: bounded(item.experience_type ?? item.experienceType, 40) || "unknown",
      start: bounded(item.start, 40), end: bounded(item.end, 40), confirmed: recordConfirmed(item),
    }];
  });
  const projects = records(root.projects, 50).flatMap((item) => {
    const name = bounded(item.name, 180);
    if (!name) return [];
    const kind: ProfileProjectRecord["kind"] = item.kind === "independent" || item.kind === "coursework" ? item.kind : "unknown";
    return [{
      name, description: bounded(item.description, 2000), technologies: stringList(item.technologies, 60, 80),
      capabilities: stringList(item.capabilities, 40, 120), kind, confirmed: recordConfirmed(item),
    }];
  });
  const certifications = records(root.certifications, 50).flatMap((item) => {
    const name = bounded(item.name, 180);
    const duration = boundedDurationMonths(item.duration_months ?? item.durationMonths);
    return name ? [{
      name, issuer: bounded(item.issuer, 180), date: bounded(item.date, 40), confirmed: recordConfirmed(item),
      ...(typeof (item.completion_status ?? item.completionStatus) === "string" ? { completionStatus: bounded(item.completion_status ?? item.completionStatus, 40) } : {}),
      ...(typeof (item.field_of_study ?? item.fieldOfStudy) === "string" ? { fieldOfStudy: bounded(item.field_of_study ?? item.fieldOfStudy, 120) } : {}),
      ...(typeof (item.credential_type ?? item.credentialType) === "string" ? { credentialType: bounded(item.credential_type ?? item.credentialType, 50) } : {}),
      ...(duration !== undefined ? { durationMonths: duration } : {}),
    }] : [];
  });
  const eligibility = record(root.eligibility) ?? {};
  return {
    technicalSkills: stringList(root.technical_skills, 100, 80), education, employment, certifications, projects,
    educationHistoryComplete: eligibility.education_history_complete === true,
    currentEnrollment: eligibilityClaim(eligibility.current_enrollment),
    recentGraduate: eligibilityClaim(eligibility.recent_graduate),
    professionalExperience: eligibilityClaim(eligibility.professional_experience_years),
    federalEligibility: federalEligibility(eligibility.federal),
  };
}

/** Builds provenance-tagged evidence from confirmed profile records only. */
export function extractProfileEvidence(profile: CandidateProfileSnapshot): ProfileEvidence {
  const skills = new Map<string, CandidateSkillEvidence>();
  const capabilities = new Map<string, CandidateCapabilityEvidence>();
  const addText = (text: string, capabilityText = text) => {
    for (const item of extractSkillEvidence(text, "profile")) if (!skills.has(item.skill)) skills.set(item.skill, item);
    const extracted = extractEngineeringCapabilities(capabilityText, "");
    for (const item of extracted.candidateEvidence) if (!capabilities.has(item.id)) capabilities.set(item.id, { ...item, source: "profile" });
  };
  for (const skill of profile.technicalSkills) {
    const recognized = extractSkills(skill);
    for (const name of recognized) {
      const item: CandidateSkillEvidence = { skill: name, evidence: `Candidate-confirmed profile skill: ${skill}`, status: "supported", source: "profile" };
      if (!skills.has(name)) skills.set(name, item);
    }
  }
  for (const item of profile.education.filter((entry) => entry.confirmed)) addText(`${item.institution} ${item.program} ${item.fieldOfStudy} ${item.evidence}`);
  for (const item of profile.certifications.filter((entry) => entry.confirmed)) addText(`${item.name} ${item.issuer} ${item.date}`);
  for (const item of profile.employment.filter((entry) => entry.confirmed)) {
    addText(`${item.title} ${item.organization} ${item.summary} ${item.technologies.join(" ")}`, `${item.title}. ${item.summary}`);
  }
  for (const item of profile.projects.filter((entry) => entry.confirmed)) {
    const evidence = `Confirmed profile project: ${item.name}. ${item.description}`.trim();
    addText(`${evidence} ${item.technologies.join(" ")}`, evidence);
    for (const capability of item.capabilities) {
      const mapped = profileCapability(capability);
      if (mapped && !capabilities.has(mapped.id)) {
        const evidence: CandidateCapabilityEvidence = { ...mapped, evidence: `Confirmed project capability: ${item.name} — ${capability}`, source: "profile" };
        capabilities.set(mapped.id, evidence);
        for (const parent of capabilityDefinitions.find((definition) => definition.id === mapped.id)?.parents ?? []) {
          const parentDefinition = capabilityDefinitions.find((definition) => definition.id === parent);
          if (parentDefinition && !capabilities.has(parent)) capabilities.set(parent, { ...evidence, id: parent, label: parentDefinition.label });
        }
      }
    }
    if (item.kind === "independent" && !capabilities.has("independent_projects")) {
      capabilities.set("independent_projects", { id: "independent_projects", label: "independent software projects", evidence, source: "profile" });
    }
  }
  for (const item of profile.employment.filter((entry) => entry.confirmed && entry.experienceType === "independent_project")) {
    const evidence = `Confirmed independent project record: ${item.title}. ${item.summary}`.trim();
    if (!capabilities.has("independent_projects")) capabilities.set("independent_projects", { id: "independent_projects", label: "independent software projects", evidence, source: "profile" });
  }
  return { skills: [...skills.values()], capabilities: [...capabilities.values()] };
}

function profileCapability(value: string): Pick<CandidateCapabilityEvidence, "id" | "label"> | null {
  const id = capabilityFromProfileLabel(value);
  const definition = id ? capabilityDefinitions.find((item) => item.id === id) : undefined;
  return definition ? { id: definition.id, label: definition.label } : null;
}
