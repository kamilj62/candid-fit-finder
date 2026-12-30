// @vitest-environment node

import { describe, expect, it } from "vitest";
import { assessMandatoryEligibility } from "../supabase/functions/search-jobs/eligibility";
import { applySearchRankingPolicy, type SearchPolicyListing } from "../supabase/functions/search-jobs/policy";
import { emptyCandidateProfile, normalizeCandidateProfile, type CandidateProfileSnapshot } from "../supabase/functions/search-jobs/profile-evidence";

const base = (patch: Partial<CandidateProfileSnapshot> = {}): CandidateProfileSnapshot => ({ ...emptyCandidateProfile(), ...patch });
const profile = (employment: Array<Record<string, unknown>> = [], projects: Array<Record<string, unknown>> = [], years: number | null = null, status: "confirmed" | "unknown" = "unknown") =>
  normalizeCandidateProfile({ employment, projects, eligibility: { professional_experience_years: { status, years } } });
const job = (description: string): SearchPolicyListing => ({ externalId: "synthetic-experience", title: "Software Engineer", description, descriptionIncomplete: false, workplace: "remote", queryTitle: "Software Engineer" });
const role = (line: string) => `Minimum Qualifications:\n${line}`;
const work = (patch: Record<string, unknown> = {}) => ({ organization: "Synthetic Employer", title: "Software Engineer", summary: "Built and maintained software services.", experience_type: "employee", start: "2021-01", end: "2026-01", confirmation_status: "confirmed", ...patch });

describe("experience eligibility (development and independent safeguards)", () => {
  it("counts confirmed employee and self-employed work, but not only traditional salaried work", () => {
    const statement = role("At least three years of professional software engineering experience is required.");
    expect(assessMandatoryEligibility(statement, "", profile([work()]), new Date("2026-12-28")).status).toBe("eligible");
    expect(assessMandatoryEligibility(statement, "", profile([work({ experience_type: "self_employed", title: "Freelance Software Developer" })]), new Date("2026-12-28")).status).toBe("eligible");
  });

  it("unions overlapping dates instead of double-counting parallel roles", () => {
    const roles = [work({ start: "2022-01", end: "2025-01" }), work({ title: "Software Engineer Consultant", experience_type: "contract", start: "2023-01", end: "2026-01" })];
    const assessment = assessMandatoryEligibility(role("Five years of professional software engineering experience is required."), "", profile(roles), new Date("2026-12-28"));
    expect(assessment.status).toBe("unknown");
    expect(assessment.checks[0]?.explanation).toContain("duration is not confirmed");
  });

  it("uses a confirmed explicit duration and rejects a confirmed shortfall", () => {
    const statement = role("Five years of professional experience is required.");
    expect(assessMandatoryEligibility(statement, "", profile([], [], 6, "confirmed")).status).toBe("eligible");
    expect(assessMandatoryEligibility(statement, "", profile([], [], 2, "confirmed")).status).toBe("incompatible");
    const contradicted = { ...emptyCandidateProfile(), professionalExperience: { status: "contradicted" as const, degreeLevel: "unknown" as const, fieldOfStudy: "", graduationDate: "", years: null } };
    expect(assessMandatoryEligibility(statement, "", contradicted).status).toBe("incompatible");
  });

  it("does not invent duration from projects, education dates, or partial employment dates", () => {
    const project = [{ name: "Independent application", description: "Built and deployed a software application.", kind: "independent", confirmation_status: "confirmed" }];
    expect(assessMandatoryEligibility(role("Three years of professional software experience is required."), "", profile([], project)).status).toBe("unknown");
    expect(assessMandatoryEligibility(role("Three years of professional software experience is required."), "", profile([work({ start: "2022", end: "present" })]), new Date("2026-12-28")).status).toBe("unknown");
  });

  it("does not assign all employment months to a technology mentioned without dated technology-specific evidence", () => {
    const statement = role("Five years of professional experience with Python is required.");
    const profileWithToolList = profile([work({ summary: "Python, AWS, Docker" })], [], 8, "confirmed");
    expect(assessMandatoryEligibility(statement, "", profileWithToolList, new Date("2026-12-28")).status).toBe("unknown");
  });

  it("distinguishes mandatory, preferred, negated and no-prior-experience wording", () => {
    expect(assessMandatoryEligibility(role("Hands-on machine learning experience is required."), "", base()).status).toBe("unknown");
    expect(assessMandatoryEligibility("Preferred Qualifications:\nPrior research experience is preferred.", "", base()).status).toBe("not_required");
    expect(assessMandatoryEligibility(role("No prior professional experience is required."), "", base()).status).toBe("not_required");
    expect(assessMandatoryEligibility(role("Commercial experience is preferred, not required."), "", base()).status).toBe("not_required");
    expect(assessMandatoryEligibility("Requirements:\nPrior production experience is not required.", "", base()).status).toBe("not_required");
    expect(assessMandatoryEligibility(role("Experience is not necessarily required."), "", base()).status).toBe("unknown");
  });

  it("splits mixed mandatory and preferred clauses without dropping the mandatory clause", () => {
    const result = assessMandatoryEligibility(role("Hands-on machine learning experience is required; prior research experience is preferred."), "", base());
    expect(result.status).toBe("unknown");
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]?.requirement).toContain("machine learning");
  });

  it("separates preferred professional work from mandatory research in one sentence", () => {
    const listing = "Professional experience is preferred, but prior research experience is required.";
    const candidate = profile([work({ title: "Research Assistant", summary: "Conducted research studies and analyzed collected data." })]);
    expect(assessMandatoryEligibility(listing, "", candidate).status).toBe("eligible");
    expect(assessMandatoryEligibility(listing, "", base()).status).toBe("unknown");
  });

  it("treats not-only professional and research clauses as mandatory conjunctions", () => {
    const listing = role("Not only professional experience but also research experience is required.");
    const researchOnly = profile([work({ experience_type: "volunteer", title: "Research Assistant", summary: "Conducted experiments and analyzed research results." })]);
    expect(assessMandatoryEligibility(listing, "", researchOnly).status).toBe("unknown");
  });

  it("recognizes a required professional development record and keeps mixed scope ambiguity in Review", () => {
    const selfEmployed = profile([work({ experience_type: "self_employed", title: "Software Developer" })]);
    expect(assessMandatoryEligibility(role("A record of professional software development is required."), "", selfEmployed).status).toBe("eligible");
    expect(assessMandatoryEligibility(role("Professional or research experience and production experience are required."), "", selfEmployed).status).toBe("unknown");
  });

  it("does not grant technology-specific tenure from unrelated dated work", () => {
    const candidate = profile([work({ title: "Retail Operations Manager", summary: "Managed inventory; occasionally used Python for reports.", start: "2018-01", end: "2025-01" })], [], 7, "confirmed");
    expect(assessMandatoryEligibility(role("Two years of Python experience is required."), "", candidate).status).toBe("unknown");
    expect(assessMandatoryEligibility(role("Experience using Python is required."), "", candidate).status).toBe("unknown");
  });

  it("deduplicates repeated clauses and bounds the returned assessment without dropping requirements silently", () => {
    const repeated = Array.from({ length: 100 }, () => "Prior research experience is required.").join("\n");
    const repeatedResult = assessMandatoryEligibility(`Minimum Qualifications:\n${repeated}`, "", base());
    expect(repeatedResult.checks).toHaveLength(1);
    const manyDistinct = Array.from({ length: 40 }, (_, index) => `Experience in synthetic specialty ${index} is required.`).join("\n");
    const bounded = assessMandatoryEligibility(`Minimum Qualifications:\n${manyDistinct}`, "", base());
    expect(bounded.status).toBe("unknown");
    expect(bounded.checks.length).toBeLessThanOrEqual(30);
    expect(bounded.checks.at(-1)?.explanation).toContain("omitted requirements are not treated as satisfied");
  });

  it("requires actual research activity and does not infer research from a science degree or coursework", () => {
    const statement = role("Prior research experience is required.");
    const scienceEducation = base({ education: [{ institution: "Synthetic University", program: "BSc Biology", degreeLevel: "bachelors", fieldOfStudy: "Biology", completionStatus: "completed", enrollmentStatus: "completed", graduationDate: "2024-05", evidence: "", confirmed: true }] });
    const coursework = profile([work({ experience_type: "unknown", title: "Student", summary: "Completed coursework in research methods." })]);
    const research = profile([work({ experience_type: "volunteer", title: "Volunteer Research Assistant", summary: "Conducted field research and analyzed study data." })]);
    expect(assessMandatoryEligibility(statement, "", scienceEducation).status).toBe("unknown");
    expect(assessMandatoryEligibility(statement, "", coursework).status).toBe("unknown");
    expect(assessMandatoryEligibility(statement, "", research).status).toBe("eligible");
  });

  it("treats volunteering and internships as practical evidence, not automatic professional employment", () => {
    const professional = role("Professional software engineering experience is required.");
    const practical = role("Equivalent practical software engineering experience is required.");
    const volunteer = profile([work({ experience_type: "volunteer", title: "Volunteer Software Developer" })]);
    const intern = profile([work({ experience_type: "internship", title: "Software Engineering Intern" })]);
    expect(assessMandatoryEligibility(professional, "", volunteer).status).toBe("unknown");
    expect(assessMandatoryEligibility(professional, "", intern).status).toBe("unknown");
    expect(assessMandatoryEligibility(practical, "", volunteer).status).toBe("eligible");
    expect(assessMandatoryEligibility(practical, "", intern).status).toBe("eligible");
  });

  it("recognizes explicit production work but does not equate any deployment with production experience", () => {
    const statement = role("Experience building and deploying production systems is required.");
    const deployedProject = profile([], [{ name: "Demo app", description: "Built and deployed an independent application.", kind: "independent", confirmation_status: "confirmed" }]);
    const productionWork = profile([work({ summary: "Built, deployed, and operated production systems for customers." })]);
    expect(assessMandatoryEligibility(statement, "", deployedProject).status).toBe("unknown");
    expect(assessMandatoryEligibility(statement, "", productionWork).status).toBe("eligible");
  });

  it("requires the stated domain and does not turn volunteer activity into industry experience", () => {
    const statement = role("Relevant healthcare industry experience is required.");
    const healthcareWork = profile([work({ summary: "Developed software for healthcare providers and hospital operations." })]);
    const financeWork = profile([work({ summary: "Developed software for banking and financial reporting." })]);
    const volunteer = profile([work({ experience_type: "volunteer", summary: "Conducted healthcare research." })]);
    expect(assessMandatoryEligibility(statement, "", healthcareWork).status).toBe("eligible");
    expect(assessMandatoryEligibility(statement, "", financeWork).status).toBe("unknown");
    expect(assessMandatoryEligibility(statement, "", volunteer).status).toBe("unknown");
    const unlistedDomain = role("Experience in quantum agriculture is required.");
    expect(assessMandatoryEligibility(unlistedDomain, "", profile([work({ summary: "Built software services for a generic employer." })])).status).toBe("unknown");
  });

  it("does not treat a technology-only mention as demonstrated experience", () => {
    const statement = role("Professional experience with Python is required.");
    expect(assessMandatoryEligibility(statement, "", profile([work({ summary: "Python, AWS, Docker" })], [], 8, "confirmed")).status).toBe("unknown");
  });

  it("requires project records for independent-project experience and never borrows employment months", () => {
    const statement = role("Demonstrated experience through independent software projects is required.");
    expect(assessMandatoryEligibility(statement, "", profile([work()])).status).toBe("unknown");
    expect(assessMandatoryEligibility(statement, "", profile([], [{ name: "Personal product", description: "Built and tested a software application.", kind: "independent", confirmation_status: "confirmed" }])).status).toBe("eligible");
    expect(assessMandatoryEligibility(statement, "", profile([], [{ name: "Class project", description: "Built a software application for coursework.", kind: "coursework", confirmation_status: "confirmed" }])).status).toBe("unknown");
  });

  it("keeps OR pathways independent and AND pathways unresolved unless each is supported", () => {
    const orResult = assessMandatoryEligibility(role("Professional or research experience is required."), "", profile([work({ experience_type: "volunteer", title: "Research Assistant", summary: "Conducted research studies." })]));
    const andResult = assessMandatoryEligibility(role("Professional and research experience are required."), "", profile([work()]));
    expect(orResult.status).toBe("eligible");
    expect(andResult.status).toBe("unknown");
  });

  it("requires both professional and research evidence in a not-only/but-also clause", () => {
    const statement = role("Not only professional experience but also research experience is required.");
    const professionalOnly = profile([work()]);
    const researchOnly = profile([work({ experience_type: "volunteer", title: "Research Assistant", summary: "Conducted research studies and analyzed results." })]);
    const both = profile([work({ title: "Research Engineer", summary: "Built software tools, designed experiments, and conducted research studies." })]);
    expect(assessMandatoryEligibility(statement, "", professionalOnly).status).toBe("unknown");
    expect(assessMandatoryEligibility(statement, "", researchOnly).status).toBe("unknown");
    const supported = assessMandatoryEligibility(statement, "", both);
    expect(supported.status).toBe("eligible");
    expect(supported.checks[0]?.evidence[0]).toContain("Confirmed profile:");
  });

  it("accepts only confirmed practical evidence for an explicitly stated equivalent-practical degree pathway", () => {
    const statement = role("A bachelor's degree in computer science or equivalent practical experience is required.");
    const project = profile([], [{ name: "Candidate product", description: "Built and tested an API application.", kind: "independent", confirmation_status: "confirmed" }]);
    expect(assessMandatoryEligibility(statement, "", project).status).toBe("eligible");
    const unresolved = assessMandatoryEligibility(statement, "", base());
    expect(unresolved.status).toBe("unknown");
    expect(unresolved.checks[0]?.explanation).toContain("equivalent practical");
    expect(unresolved.checks[0]?.alternatives).toContain("equivalent practical experience (duration not explicitly connected)");
    const coursework = profile([], [{ name: "Course project", description: "Built an API application for coursework.", kind: "coursework", confirmation_status: "confirmed" }]);
    expect(assessMandatoryEligibility(statement, "", coursework).status).toBe("unknown");
  });

  it("does not omit explicitly accepted generic-degree experience pathways", () => {
    const statement = role("A degree or equivalent practical experience is accepted.");
    const project = profile([], [{ name: "Independent application", description: "Built and tested an independent software product.", kind: "independent", confirmation_status: "confirmed" }]);
    const coursework = profile([], [{ name: "Course project", description: "Built an API application for coursework.", kind: "coursework", confirmation_status: "confirmed" }]);
    expect(assessMandatoryEligibility(statement, "", project).status).toBe("eligible");
    expect(assessMandatoryEligibility(statement, "", coursework).status).toBe("unknown");
    expect(assessMandatoryEligibility(role("A degree or equivalent professional experience is accepted."), "", profile([], [], 8, "confirmed")).status).toBe("unknown");
    expect(assessMandatoryEligibility(role("A degree or five years of equivalent professional experience is accepted."), "", profile([], [work()], 5, "confirmed")).status).toBe("eligible");
    const dated = profile([work({ start: "2020-01-01", end: "2025-01-01" })]);
    expect(assessMandatoryEligibility(statement.replace("equivalent practical experience", "five years of equivalent professional experience"), "", dated, new Date("2026-12-28")).status).toBe("eligible");
  });

  it("does not use complete education history as proof that work history is complete", () => {
    const statement = role("A bachelor's degree in Computer Science or five years of equivalent professional experience is required.");
    const candidate = normalizeCandidateProfile({
      education: [],
      employment: [work({ start: "2020-01", end: "2025-01" })],
      eligibility: { education_history_complete: true },
    });
    expect(assessMandatoryEligibility(statement, "", candidate, new Date("2026-12-28")).status).toBe("unknown");
    const explicitlyInsufficient = normalizeCandidateProfile({
      education: [],
      eligibility: { education_history_complete: true, professional_experience_years: { status: "confirmed", years: 3 } },
    });
    expect(assessMandatoryEligibility(statement, "", explicitlyInsufficient).status).toBe("incompatible");
    const degreeAlternative = normalizeCandidateProfile({
      education: [{ institution: "Synthetic University", program: "Bachelor of Science in Computer Science", degree_level: "bachelors", field_of_study: "Computer Science", completion_status: "completed", confirmation_status: "confirmed" }],
      eligibility: { education_history_complete: true },
    });
    expect(assessMandatoryEligibility(statement, "", degreeAlternative).status).toBe("eligible");
  });

  it("uses conservative bounds for subject-specific alternative durations", () => {
    const statement = role("A bachelor's degree in Computer Science or five years of equivalent Python experience is required.");
    const candidate = (start: string, end: string, title = "Python Engineer", summary = "Built Python services.", confirmed = true) => normalizeCandidateProfile({
      education: [],
      employment: [{ organization: "Synthetic Employer", title, summary, experience_type: "employee", start, end, confirmation_status: confirmed ? "confirmed" : "unconfirmed" }],
      eligibility: { education_history_complete: true },
    });
    const asOf = new Date("2026-12-28T00:00:00.000Z");
    expect(assessMandatoryEligibility(statement, "", candidate("2020-01", "2025-01"), asOf).status).toBe("unknown");
    expect(assessMandatoryEligibility(statement, "", candidate("2020-01-01", "2025-01-01"), asOf).status).toBe("eligible");
    expect(assessMandatoryEligibility(statement, "", candidate("2019-01", "2025-02"), asOf).status).toBe("eligible");
    expect(assessMandatoryEligibility(statement, "", candidate("2020", "present"), asOf).status).toBe("unknown");
    expect(assessMandatoryEligibility(statement, "", candidate("2018-01-01", "2025-02-01", "Software Engineer", "Built products with Python."), asOf).status).toBe("unknown");
    expect(assessMandatoryEligibility(statement, "", candidate("2018-01-01", "2025-02-01", "Python Engineer", "Built Python services.", false), asOf).status).toBe("unknown");
  });

  it("unions overlapping subject-specific intervals instead of double-counting", () => {
    const statement = role("A bachelor's degree in Computer Science or five years of equivalent Python experience is required.");
    const candidate = normalizeCandidateProfile({
      education: [],
      employment: [
        { organization: "Synthetic A", title: "Python Engineer", summary: "Built Python services.", experience_type: "employee", start: "2018-01-01", end: "2022-01-01", confirmation_status: "confirmed" },
        { organization: "Synthetic B", title: "Python Developer", summary: "Developed Python APIs.", experience_type: "contract", start: "2020-01-01", end: "2025-02-01", confirmation_status: "confirmed" },
      ],
      eligibility: { education_history_complete: true },
    });
    const result = assessMandatoryEligibility(statement, "", candidate, new Date("2026-12-28T00:00:00.000Z"));
    expect(result.status).toBe("eligible");
    expect(result.checks[0]?.evidence[0]).toContain(": 7 years");
  });

  it("keeps numeric professional and explicit practical OR pathways independent", () => {
    const statement = role("Five years of professional software engineering experience or equivalent practical software engineering experience is required.");
    const candidateProject = profile([], [{ name: "Independent application", description: "Built and tested an independent software product.", kind: "independent", confirmation_status: "confirmed" }], 0, "confirmed");
    expect(assessMandatoryEligibility(statement, "", candidateProject).status).toBe("eligible");
    expect(assessMandatoryEligibility(statement, "", profile([], [], 0, "confirmed")).status).toBe("unknown");
  });

  it("does not treat an unspecified professional-experience equivalence as satisfied by total tenure alone", () => {
    const candidate = normalizeCandidateProfile({
      education: [{ institution: "Synthetic University", program: "Bachelor of Arts in History", degree_level: "bachelors", field_of_study: "History", completion_status: "completed", confirmation_status: "confirmed" }],
      eligibility: { education_history_complete: true, professional_experience_years: { status: "confirmed", years: 8 } },
    });
    const result = assessMandatoryEligibility(
      role("A bachelor's degree in Computer Science or equivalent professional experience is required."),
      "",
      candidate,
    );
    expect(result.status).toBe("unknown");
    expect(result.checks.some((check) => check.status === "unknown" && check.explanation?.includes("alternative was not confirmed"))).toBe(true);
  });

  it("keeps incomplete, unconfirmed, and contradictory evidence unresolved", () => {
    const statement = role("Three years of professional software engineering experience is required.");
    expect(assessMandatoryEligibility(statement, "", profile([work({ confirmation_status: "unconfirmed" })])).status).toBe("unknown");
    const conflicting = profile([work({ start: "2019-01", end: "2026-01" })], [], 1, "confirmed");
    expect(assessMandatoryEligibility(statement, "", conflicting, new Date("2026-12-28")).status).toBe("unknown");
  });

  it("keeps mandatory experience Unknown in Review with the existing penalty, while confirmed shortfall Skips", () => {
    const listing = job(role("Four years of professional software experience is required."));
    const unknown = applySearchRankingPolicy([listing], { resume: "", resumeSkills: [], profile: base(), targets: ["Software Engineer"], seniority: "entry", nearby: false, searchMode: "remote" });
    expect(unknown.primary[0]?.recommendation).toBe("maybe");
    expect(unknown.primary[0]?.eligibilityAssessment.status).toBe("unknown");
    expect(unknown.primary[0]?.eligibilityPenalty).toBeGreaterThan(0);
    const incompatible = applySearchRankingPolicy([listing], { resume: "", resumeSkills: [], profile: profile([], [], 1, "confirmed"), targets: ["Software Engineer"], seniority: "entry", nearby: false, searchMode: "remote" });
    expect(incompatible.notRecommended[0]?.recommendation).toBe("skip");
    expect(incompatible.notRecommended[0]?.eligibilityAssessment.status).toBe("incompatible");
  });
});
