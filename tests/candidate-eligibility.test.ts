// @vitest-environment node

import { describe, expect, it } from "vitest";
import { assessMandatoryEligibility } from "../supabase/functions/search-jobs/eligibility";
import { extractSkills } from "../supabase/functions/search-jobs/fit";
import { applySearchRankingPolicy, type SearchPolicyListing } from "../supabase/functions/search-jobs/policy";
import { emptyCandidateProfile, extractProfileEvidence, normalizeCandidateProfile, type CandidateProfileSnapshot } from "../supabase/functions/search-jobs/profile-evidence";

const listing = (description: string): SearchPolicyListing => ({
  externalId: "synthetic-eligibility", title: "Software Engineer", description,
  descriptionIncomplete: false, workplace: "remote", queryTitle: "Software Engineer",
});
const baseProfile = (patch: Partial<CandidateProfileSnapshot> = {}): CandidateProfileSnapshot => ({ ...emptyCandidateProfile(), ...patch });
const policy = (description: string, resume: string, profile = emptyCandidateProfile()) => applySearchRankingPolicy([listing(description)], {
  resume, resumeSkills: extractSkills(resume), profile, targets: ["Software Engineer"], seniority: "entry", nearby: false, searchMode: "remote",
});
const primaryOrSkipped = (result: ReturnType<typeof policy>) => result.primary[0] ?? result.notRecommended[0];

describe("structured candidate profile and mandatory eligibility (development fixtures)", () => {
  it("requires confirmed current doctoral enrollment for a mandatory student condition", () => {
    const role = "Mandatory Qualifications:\nApplicants must be currently enrolled in a PhD program in Economics or a related field.";
    const unknown = assessMandatoryEligibility(role, "PhD student in Economics", emptyCandidateProfile());
    const confirmed = assessMandatoryEligibility(role, "Unrelated résumé text", baseProfile({ currentEnrollment: {
      status: "confirmed", degreeLevel: "doctoral", fieldOfStudy: "Economics", graduationDate: "", years: null,
    } }));
    expect(unknown.status).toBe("unknown");
    expect(confirmed.status).toBe("eligible");
  });

  it("accepts a confirmed recent PhD graduate inside the stated window and leaves missing dates unknown", () => {
    const role = "Minimum Qualifications:\nPhD in Economics or a related field, currently enrolled or graduated within the past 2 years.";
    const recent = baseProfile({ recentGraduate: { status: "confirmed", degreeLevel: "doctoral", fieldOfStudy: "Economics", graduationDate: "2025-06-01", years: null } });
    const old = baseProfile({ recentGraduate: { status: "confirmed", degreeLevel: "doctoral", fieldOfStudy: "Economics", graduationDate: "2020-06-01", years: null } });
    expect(assessMandatoryEligibility(role, "", recent, new Date("2026-12-01T00:00:00Z")).status).toBe("eligible");
    expect(assessMandatoryEligibility(role, "", emptyCandidateProfile(), new Date("2026-12-01T00:00:00Z")).status).toBe("unknown");
    // Being outside the recent-graduate window does not prove the user is not
    // currently enrolled; that alternative remains unresolved.
    expect(assessMandatoryEligibility(role, "", old, new Date("2026-12-01T00:00:00Z")).status).toBe("unknown");
  });

  it("does not treat a preferred doctoral degree as a mandatory exclusion", () => {
    const result = assessMandatoryEligibility("Preferred Qualifications:\nPhD in Economics preferred.", "Bachelor's degree in Biology", emptyCandidateProfile());
    expect(result.status).toBe("not_required");
    expect(result.checks).toEqual([]);
  });

  it("accepts a documented equivalent professional-experience pathway", () => {
    const result = assessMandatoryEligibility(
      "Minimum Requirements:\nBachelor's degree in Computer Science or equivalent professional experience of five (5) years.",
      "5 years of professional software engineering experience.", emptyCandidateProfile(),
    );
    expect(result.status).toBe("eligible");
    expect(result.checks.some((item) => item.kind === "degree" && item.status === "eligible")).toBe(true);
  });

  it("does not borrow an unrelated mandatory experience duration as degree equivalence", () => {
    const result = assessMandatoryEligibility(
      "Minimum Requirements:\nBachelor's degree in Computer Science or equivalent professional experience. Separately, 2 years of professional engineering experience is required.",
      "2 years of professional engineering experience.", emptyCandidateProfile(),
    );
    const degree = result.checks.find((item) => item.kind === "degree");
    expect(degree?.status).toBe("unknown");
    expect(degree?.alternatives).toContain("equivalent professional experience (duration not explicitly connected)");
  });

  it("does not satisfy an explicitly connected equivalence duration when confirmed years are insufficient", () => {
    const profile = baseProfile({ educationHistoryComplete: true, professionalExperience: {
      status: "confirmed", degreeLevel: "unknown", fieldOfStudy: "", graduationDate: "", years: 2,
    } });
    const result = assessMandatoryEligibility(
      "Minimum Requirements:\nBachelor's degree or equivalent professional experience (5 years).",
      "", profile,
    );
    expect(result.status).toBe("incompatible");
    expect(result.checks.find((item) => item.kind === "degree")?.status).toBe("incompatible");
  });

  it("does not count independent project duration as professional employment tenure", () => {
    const result = assessMandatoryEligibility(
      "Minimum Requirements:\n3 years of professional software engineering experience.",
      "3 years building independent software projects.", emptyCandidateProfile(),
    );
    expect(result.status).toBe("unknown");
    expect(result.checks[0]).toMatchObject({ kind: "professional_experience", status: "unknown" });
  });

  it("makes confirmed profile eligibility conflicts skip regardless of résumé content or fit", () => {
    const profile = baseProfile({ currentEnrollment: { status: "contradicted", degreeLevel: "unknown", fieldOfStudy: "", graduationDate: "", years: null } });
    const result = policy(
      "Mandatory Qualifications:\nApplicants must currently be enrolled in a PhD program. Required: Python.",
      "Currently enrolled in a PhD program. Python React SQL Docker.", profile,
    );
    expect(result.primary).toHaveLength(0);
    expect(result.notRecommended[0]?.recommendation).toBe("skip");
    expect(result.notRecommended[0]?.eligibilityAssessment.status).toBe("incompatible");
  });

  it("keeps candidate profile qualifications separate from selected-résumé evidence", () => {
    const profile = baseProfile({ projects: [{ name: "Candidate Project", description: "Built an LLM application and multi-agent workflow.", technologies: ["Python"], capabilities: ["API development", "agent orchestration", "model evaluation", "LLM development", "cloud deployment", "product delivery"], kind: "independent", confirmed: true }] });
    const result = primaryOrSkipped(policy("Required: Python and agent development.", "Python.", profile));
    expect(result.candidateSkillEvidence.find((item) => item.skill === "python")?.source).toBe("resume");
    expect(result.candidateCapabilityEvidence.some((item) => item.id === "agent_development")).toBe(true);
    expect(result.candidateCapabilityEvidence).toContainEqual(expect.objectContaining({ id: "agent_development", source: "profile" }));
    expect(result.candidateCapabilityEvidence.map((item) => item.id)).toEqual(expect.arrayContaining([
      "applied_ai", "api_development", "agent_development", "evaluation", "deployment", "product_delivery", "independent_projects",
    ]));
  });

  it("ignores unconfirmed imported records as candidate evidence", () => {
    const profile = baseProfile({ projects: [{ name: "Imported Project", description: "Built an agent workflow with model evaluation.", technologies: [], capabilities: [], kind: "independent", confirmed: false }] });
    expect(extractProfileEvidence(profile).capabilities).toEqual([]);
  });

  it("uses explicit record confirmation states and treats contradictions as non-evidence", () => {
    const confirmed = normalizeCandidateProfile({ projects: [{ name: "Confirmed", description: "Built a multi-agent application.", capabilities: [], kind: "independent", verified: false, confirmation_status: "confirmed" }] });
    const contradicted = normalizeCandidateProfile({ projects: [{ name: "Incorrect", description: "Built a multi-agent application.", capabilities: [], kind: "independent", verified: true, confirmation_status: "contradicted" }] });
    expect(extractProfileEvidence(confirmed).capabilities.some((item) => item.id === "agent_development")).toBe(true);
    expect(extractProfileEvidence(contradicted).capabilities).toEqual([]);
  });

  it("normalizes legacy profiles without new fields and bounds/validates eligibility claims", () => {
    const legacy = normalizeCandidateProfile({ education: [{ institution: "Old School", program: "Old Degree", verified: true }] });
    expect(legacy.education[0]).toMatchObject({ institution: "Old School", degreeLevel: "unknown", confirmed: true });
    expect(legacy.currentEnrollment.status).toBe("unknown");
    const malicious = normalizeCandidateProfile({ eligibility: { current_enrollment: { status: "admin_verified", degree_level: "doctoral", years: 999 } } });
    expect(malicious.currentEnrollment).toMatchObject({ status: "unknown", degreeLevel: "doctoral", years: null });
  });
});

// These holdout cases are independently phrased from the development fixtures above.
describe("candidate eligibility holdout cases", () => {
  it("handles a distinct enrollment alternative without rejecting unknown status", () => {
    const role = "Applicants need to be enrolled in a doctoral economics program or to have earned that degree no more than 18 months before the internship begins.";
    const unknown = assessMandatoryEligibility(role, "", emptyCandidateProfile(), new Date("2026-12-01T00:00:00Z"));
    const current = assessMandatoryEligibility(role, "", baseProfile({ currentEnrollment: { status: "confirmed", degreeLevel: "doctoral", fieldOfStudy: "Economics", graduationDate: "", years: null } }), new Date("2026-12-01T00:00:00Z"));
    expect(unknown.status).toBe("unknown");
    expect(current.status).toBe("eligible");
  });

  it("accepts an explicitly dated recent doctoral graduate using a month-based window", () => {
    const role = "Applicants need to be enrolled in a doctoral economics program or to have earned that degree no more than 18 months before the internship begins.";
    const recent = baseProfile({ recentGraduate: { status: "confirmed", degreeLevel: "doctoral", fieldOfStudy: "Economics", graduationDate: "2025-12-01", years: null } });
    expect(assessMandatoryEligibility(role, "", recent, new Date("2026-12-01T00:00:00Z")).status).toBe("eligible");
  });

  it("keeps contradictory enrollment declarations unresolved while evaluating a recent-graduate alternative independently", () => {
    const role = "Required: Currently enrolled PhD students or candidates who graduated within the past 2 years are eligible.";
    const currentRecordConflicts = normalizeCandidateProfile({
      education: [{ institution: "Example University", program: "PhD Economics", degree_level: "doctoral", field_of_study: "Economics", completion_status: "in_progress", enrollment_status: "current", confirmation_status: "confirmed" }],
      eligibility: { current_enrollment: { status: "contradicted", degree_level: "doctoral", field_of_study: "Economics" } },
    });
    expect(assessMandatoryEligibility(role, "", currentRecordConflicts, new Date("2026-12-01T00:00:00Z")).status).toBe("unknown");

    const recentAlternative = normalizeCandidateProfile({
      education: [{ institution: "Example University", program: "PhD Economics", degree_level: "doctoral", field_of_study: "Economics", completion_status: "completed", enrollment_status: "completed", graduation_date: "2025-06-01", confirmation_status: "confirmed" }],
      eligibility: { current_enrollment: { status: "contradicted", degree_level: "doctoral", field_of_study: "Economics" }, recent_graduate: { status: "confirmed", degree_level: "doctoral", field_of_study: "Economics", graduation_date: "2025-06-01" } },
    });
    expect(assessMandatoryEligibility(role, "", recentAlternative, new Date("2026-12-01T00:00:00Z")).status).toBe("eligible");
  });

  it("does not allow contradictory confirmed enrollment declarations to resolve as eligible", () => {
    const role = "Required: Applicants must currently be enrolled in a doctoral economics program.";
    const profile = normalizeCandidateProfile({
      education: [{ institution: "Example University", program: "PhD Economics", degree_level: "doctoral", field_of_study: "Economics", completion_status: "in_progress", enrollment_status: "current", confirmation_status: "confirmed" }],
      eligibility: { current_enrollment: { status: "confirmed", degree_level: "doctoral", field_of_study: "Economics" } },
    });
    // The record is current while the explicit user declaration is changed to
    // not-current; neither source is silently preferred over the other.
    profile.currentEnrollment.status = "contradicted";
    expect(assessMandatoryEligibility(role, "", profile).status).toBe("unknown");
  });

  it("treats a standalone confirmed non-enrollment declaration as incompatible only when it is not contradicted by a matching record", () => {
    const role = "Required: Applicants must currently be enrolled in a doctoral economics program.";
    const confirmedNotEnrolled = normalizeCandidateProfile({ eligibility: { current_enrollment: { status: "contradicted", degree_level: "doctoral", field_of_study: "Economics" } } });
    const contradictoryRecord = normalizeCandidateProfile({
      education: [{ institution: "Example University", program: "PhD Economics", degree_level: "doctoral", field_of_study: "Economics", completion_status: "in_progress", enrollment_status: "current", confirmation_status: "confirmed" }],
      eligibility: { current_enrollment: { status: "contradicted", degree_level: "doctoral", field_of_study: "Economics" } },
    });
    expect(assessMandatoryEligibility(role, "", confirmedNotEnrolled).status).toBe("incompatible");
    expect(assessMandatoryEligibility(role, "", contradictoryRecord).status).toBe("unknown");
  });

  it("does not let a selected résumé's degree override complete, confirmed profile history", () => {
    const profile = baseProfile({ educationHistoryComplete: true, education: [{ institution: "Example College", program: "Bachelor of Arts", degreeLevel: "bachelors", fieldOfStudy: "History", completionStatus: "completed", enrollmentStatus: "completed", graduationDate: "2022-05-01", evidence: "", confirmed: true }] });
    const result = assessMandatoryEligibility("Minimum Qualifications:\nPhD in Economics required.", "PhD in Economics", profile);
    expect(result.status).toBe("incompatible");
  });
});

describe("USAJOBS federal eligibility (synthetic fixtures)", () => {
  const federalListing = {
    provider: "usajobs",
    whoMayApply: "United States Citizens",
    hiringPaths: ["The public"],
    securityClearanceRequired: false,
    securityClearance: null,
  };

  it("uses only explicit profile citizenship declarations and leaves unknown status unresolved", () => {
    const role = "Federal announcement";
    expect(assessMandatoryEligibility(role, "U.S. citizen", emptyCandidateProfile(), new Date(), federalListing).status).toBe("unknown");
    const citizen = baseProfile({ federalEligibility: { ...emptyCandidateProfile().federalEligibility, citizenship: "us_citizen" } });
    expect(assessMandatoryEligibility(role, "No citizenship statement", citizen, new Date(), federalListing).status).toBe("eligible");
    const resident = baseProfile({ federalEligibility: { ...emptyCandidateProfile().federalEligibility, citizenship: "permanent_resident" } });
    expect(assessMandatoryEligibility(role, "Résumé mentions a citizenship status", resident, new Date(), federalListing).status).toBe("incompatible");
    const national = baseProfile({ federalEligibility: { ...emptyCandidateProfile().federalEligibility, citizenship: "us_national" } });
    expect(assessMandatoryEligibility("Federal announcement accepts U.S. citizens and nationals.", "", national, new Date(), federalListing).status).toBe("eligible");
  });

  it("enforces mandatory citizenship despite public hiring scope, with only explicit exceptions", () => {
    const publicCitizenOnly = { ...federalListing, whoMayApply: "The Public", hiringPaths: ["The public"] };
    const requirement = "Applicants must be United States citizens. Other eligibility requirements apply.";
    expect(assessMandatoryEligibility(requirement, "", emptyCandidateProfile(), new Date(), publicCitizenOnly).status).toBe("unknown");
    const citizen = baseProfile({ federalEligibility: { ...emptyCandidateProfile().federalEligibility, citizenship: "us_citizen" } });
    expect(assessMandatoryEligibility(requirement, "", citizen, new Date(), publicCitizenOnly).status).toBe("eligible");
    const resident = baseProfile({ federalEligibility: { ...emptyCandidateProfile().federalEligibility, citizenship: "permanent_resident" } });
    expect(assessMandatoryEligibility(requirement, "", resident, new Date(), publicCitizenOnly).status).toBe("incompatible");
    expect(assessMandatoryEligibility("Applicants must be United States citizens, except lawful permanent residents may apply.", "", resident, new Date(), publicCitizenOnly).status).toBe("eligible");
    const other = baseProfile({ federalEligibility: { ...emptyCandidateProfile().federalEligibility, citizenship: "other_authorized" } });
    expect(assessMandatoryEligibility("U.S. citizens or non-citizens with current work authorization may apply.", "", other, new Date(), publicCitizenOnly).status).toBe("eligible");
  });

  it("treats federal hiring paths as OR alternatives and leaves unknown declarations reviewable", () => {
    const restricted = { ...federalListing, whoMayApply: "Veterans and current federal employees", hiringPaths: ["Veterans", "Current or former federal employees"] };
    expect(assessMandatoryEligibility("Federal announcement", "Veteran", emptyCandidateProfile(), new Date(), restricted).status).toBe("unknown");
    const veteran = baseProfile({ federalEligibility: { ...emptyCandidateProfile().federalEligibility, veteran: "veteran" } });
    expect(assessMandatoryEligibility("Federal announcement", "No veteran record", veteran, new Date(), restricted).status).toBe("eligible");
    const noPath = baseProfile({ federalEligibility: { ...emptyCandidateProfile().federalEligibility, veteran: "not_veteran", federalEmployment: "none" } });
    expect(assessMandatoryEligibility("Federal announcement", "No federal-status record", noPath, new Date(), restricted).status).toBe("incompatible");
  });

  it("does not infer clearance or federal facts from résumé text and never maps GS grade to seniority", () => {
    const clearance = { ...federalListing, securityClearanceRequired: true, securityClearance: "Secret" };
    expect(assessMandatoryEligibility("Applicants must currently hold an active Secret clearance.", "Active Secret clearance; federal employee.", emptyCandidateProfile(), new Date(), clearance).status).toBe("unknown");
    const noClearance = baseProfile({ federalEligibility: { ...emptyCandidateProfile().federalEligibility, clearance: "none" } });
    expect(assessMandatoryEligibility("Applicants must currently hold an active Secret clearance.", "GS-14 software engineer", noClearance, new Date(), clearance).status).toBe("incompatible");
    expect(assessMandatoryEligibility("Federal announcement with structured clearance requirement.", "No clearance claim in résumé.", noClearance, new Date(), clearance).status).toBe("incompatible");
    expect(assessMandatoryEligibility("Pay plan GS, grade 14.", "Entry-level developer", emptyCandidateProfile(), new Date(), { ...federalListing, whoMayApply: "The public", payPlan: "GS", lowGrade: "14" }).status).toBe("not_required");
  });
});
