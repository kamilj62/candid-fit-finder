// Independent adversarial cases. The frozen 29-case benchmark is intentionally unchanged.
// @vitest-environment node

import { describe, expect, it } from "vitest";
import { assessMandatoryEligibility, parseDegreeRequirement } from "../supabase/functions/search-jobs/eligibility";
import { emptyCandidateProfile, type CandidateProfileSnapshot } from "../supabase/functions/search-jobs/profile-evidence";
import { applySearchRankingPolicy } from "../supabase/functions/search-jobs/policy";

const record = (program: string, fieldOfStudy: string, degreeLevel: CandidateProfileSnapshot["education"][number]["degreeLevel"] = "bachelors", overrides: Partial<CandidateProfileSnapshot["education"][number]> = {}) => ({
  institution: "Synthetic Institute", program, degreeLevel, fieldOfStudy, completionStatus: "completed", enrollmentStatus: "completed" as const,
  graduationDate: "2024-05-01", evidence: "Synthetic fixture", confirmed: true, ...overrides,
});
const profile = (...education: CandidateProfileSnapshot["education"]): CandidateProfileSnapshot => ({
  ...emptyCandidateProfile(), educationHistoryComplete: true, education,
});
const assess = (requirement: string, candidate: CandidateProfileSnapshot, descriptionPrefix = "Minimum Qualifications") =>
  assessMandatoryEligibility(`${descriptionPrefix}:\n${requirement}`, "", candidate);

describe("degree eligibility adversarial regressions", () => {
  const professionalCandidate = (years: number | null, status: CandidateProfileSnapshot["professionalExperience"]["status"] = "confirmed", employment: CandidateProfileSnapshot["employment"] = []): CandidateProfileSnapshot => ({
    ...profile(),
    professionalExperience: { status, degreeLevel: "unknown", fieldOfStudy: "", graduationDate: "", years },
    employment,
  });
  const electricianWork: CandidateProfileSnapshot["employment"][number] = {
    organization: "Synthetic Utility", title: "Electrical Trades Technician", summary: "Performed Electrical Trades installation and safety inspections.",
    technologies: ["Electrical installation"], experienceType: "employee", start: "2014-01-01", end: "2026-01-01", confirmed: true,
  };

  it("keeps degree and specified professional-experience alternatives in one OR group in either order", () => {
    for (const requirement of [
      "A bachelor's degree in Electrical Trades or five years of relevant professional experience is required.",
      "Five years of relevant professional experience or a bachelor's degree in Electrical Trades is required.",
    ]) {
      const parsed = parseDegreeRequirement(requirement);
      expect(parsed?.status).toBe("complete");
      expect(parsed?.groups).toHaveLength(1);
      expect(parsed?.groups[0]?.map((path) => path.kind)).toEqual(["degree", "equivalent_experience"]);
      expect(parsed?.groups[0]?.[1]?.experienceYears).toBe(5);
      expect(assess(requirement, professionalCandidate(12, "confirmed", [electricianWork])).status).toBe("eligible");
    }
  });

  it("keeps multiple degree and duration alternatives in the same OR group", () => {
    const parsed = parseDegreeRequirement("A bachelor's degree in Electrical Trades or a master's degree in Engineering or five years of relevant professional experience is required.");
    expect(parsed?.status).toBe("complete");
    expect(parsed?.groups).toHaveLength(1);
    expect(parsed?.groups[0]?.map((path) => path.kind)).toEqual(["degree", "degree", "equivalent_experience"]);
    expect(parsed?.groups[0]?.[2]?.experienceYears).toBe(5);
    expect(parseDegreeRequirement("A degree or five years of relevant professional experience is accepted.")?.groups[0]?.map((path) => path.kind)).toEqual(["degree", "equivalent_experience"]);
    expect(parseDegreeRequirement("Five years of relevant professional experience or a degree is accepted.")?.groups[0]?.map((path) => path.kind)).toEqual(["degree", "equivalent_experience"]);
  });

  it("accepts a degree pathway, an experience pathway, or both, and rejects only when both are confirmed unsatisfied", () => {
    const requirement = "A bachelor's degree in Electrical Trades or five years of relevant professional experience is required.";
    const degree = profile(record("Bachelor of Science in Electrical Trades", "Electrical Trades"));
    expect(assess(requirement, degree).status).toBe("eligible");
    expect(assess(requirement, professionalCandidate(12)).status).toBe("eligible");
    expect(assess(requirement, { ...degree, professionalExperience: { status: "confirmed", degreeLevel: "unknown", fieldOfStudy: "", graduationDate: "", years: 12 } }).status).toBe("eligible");
    expect(assess(requirement, professionalCandidate(2)).status).toBe("incompatible");
  });

  it("keeps failed-degree plus unknown experience as Unknown, including incomplete employment histories", () => {
    const requirement = "A bachelor's degree in Electrical Trades or five years of relevant professional experience is required.";
    expect(assess(requirement, professionalCandidate(null, "unknown")).status).toBe("unknown");
    expect(assess(requirement, { ...professionalCandidate(null, "unknown"), educationHistoryComplete: false }).status).toBe("unknown");
  });

  it("requires scoped evidence for a domain-specific experience alternative and does not count projects or coursework as employment", () => {
    const requirement = "A bachelor's degree in Electrical Trades or five years of Electrical Trades professional experience is required.";
    const unrelated = { ...professionalCandidate(12), employment: [{ ...electricianWork, title: "Finance Analyst", summary: "Prepared financial reports and quarterly forecasts." }] };
    expect(assess(requirement, unrelated).status).toBe("unknown");
    expect(assess(requirement, professionalCandidate(12, "confirmed", [electricianWork])).status).toBe("eligible");
    const projectOnly = { ...profile(), projects: [{ name: "Electrical Trades project", description: "Completed an independent Electrical Trades installation project.", technologies: [], capabilities: [], kind: "independent" as const, confirmed: true }] };
    expect(assess(requirement, projectOnly).status).toBe("unknown");
    const courseworkOnly = { ...profile(), projects: [{ name: "Electrical Trades coursework", description: "Studied Electrical Trades installation.", technologies: [], capabilities: [], kind: "coursework" as const, confirmed: true }] };
    expect(assess(requirement, courseworkOnly).status).toBe("unknown");
  });

  it("preserves independently mandatory AND requirements after a parenthesized degree-or-experience group", () => {
    const requirement = "(A bachelor's degree in Electrical Trades or five years of relevant professional experience) and a master's degree in Engineering are required.";
    const parsed = parseDegreeRequirement(requirement);
    expect(parsed?.status).toBe("complete");
    expect(parsed?.groups).toHaveLength(2);
    expect(parsed?.groups[0]?.map((path) => path.kind)).toEqual(["degree", "equivalent_experience"]);
    expect(assess(requirement, professionalCandidate(12, "confirmed", [electricianWork])).status).toBe("incompatible");
  });

  it("preserves a whole-requirement experience alternative and independent unresolved requirements", () => {
    const compound = "(A bachelor's degree in Computer Science and a master's degree in Engineering) or equivalent professional experience of five years.";
    expect(assess(compound, professionalCandidate(6)).status).toBe("eligible");
    const separate = "A bachelor's degree in Computer Science or five years of professional experience is required. A master's degree in Engineering is independently required.";
    const result = assess(separate, professionalCandidate(6));
    expect(result.status).toBe("incompatible");
    expect(result.checks.some((item) => item.status === "eligible")).toBe(true);
    expect(result.checks.some((item) => item.status === "incompatible")).toBe(true);
  });

  it("keeps a separate unresolved work-activity condition as Review after the education OR path is satisfied", () => {
    const description = "Minimum Qualifications: a bachelor's degree in Electrical Trades or five years of relevant professional experience. Demonstrated Electrical installation work is required.";
    const result = assessMandatoryEligibility(description, "Licensed Electrician; Electrical installation and inspection.", professionalCandidate(12, "confirmed", [electricianWork]));
    expect(result.checks.find((item) => item.kind === "degree")).toMatchObject({ status: "eligible" });
    expect(result.checks.some((item) => item.status === "unknown")).toBe(true);
    expect(result.status).toBe("unknown");
  });

  it("does not treat preferred degree or experience alternatives as mandatory eligibility gates", () => {
    const result = assess("Preferred: a bachelor's degree in Electrical Trades or five years of relevant professional experience.", professionalCandidate(0));
    expect(result.status).toBe("not_required");
  });

  it.each([
    ["A bachelor's degree is not required, and a master's degree in Statistics is required.", ["masters"]],
    ["A master's degree is not required, and a bachelor's degree in Mathematics is required.", ["bachelors"]],
    ["Neither a bachelor's nor master's degree is required; a PhD in Physics is mandatory.", ["doctoral"]],
  ])("keeps separate negated and mandatory degree clauses: %s", (text, expectedLevels) => {
    const parsed = parseDegreeRequirement(text);
    expect(parsed?.status).toBe("complete");
    expect(parsed?.levels).toEqual(expectedLevels);
  });

  it("does not split discipline conjunctions as separate credential clauses", () => {
    const parsed = parseDegreeRequirement("A bachelor's degree in Mathematics and Statistics is required.");
    expect(parsed?.groups).toHaveLength(1);
    expect(parsed?.groups[0]?.[0]?.disciplineGroups).toEqual([["Mathematics"], ["Statistics"]]);
    expect(assess("A bachelor's degree in Mathematics and Statistics is required.", profile(record("Bachelor of Science in Mathematics", "Mathematics"))).status).toBe("unknown");
  });

  it.each([
    ["BA in History is required.", "Bachelor of Arts in History", "eligible"],
    ["B.A. in History is required.", "Bachelor of Arts in History", "eligible"],
    ["BS in Biology is required.", "Bachelor of Science in Biology", "eligible"],
    ["MS in Statistics is required.", "Master of Science in Statistics", "eligible"],
    ["MA in Fine Arts is required.", "Master of Arts in Fine Arts", "eligible"],
    ["MBBS or MD is required for medical licensure.", "Doctor of Medicine", "eligible"],
  ] as const)("recognizes academic abbreviation in sufficient context: %s", (requirement, program, expected) => {
    expect(assess(requirement, profile(record(program, program, program.startsWith("Master") ? "masters" : program.includes("Doctor") ? "other" : "bachelors"))).status).toBe(expected);
  });

  it.each([
    ["BA Business Analyst experience is preferred.", "not-required"],
    ["MS Office experience is required; no academic degree is required.", "not-required"],
    ["Build LLM applications; no degree required.", "not-required"],
    ["An MS is required.", "unknown"],
    ["An M.S. is required.", "unknown"],
    ["A B.S. is required.", "unknown"],
  ] as const)("does not turn a nonacademic or ambiguous abbreviation into a false credential: %s", (requirement, expected) => {
    const result = assess(requirement, emptyCandidateProfile());
    expect(result.status).toBe(expected === "unknown" ? "unknown" : "not_required");
  });

  it("keeps an unparenthesized degree conjunction plus equivalent experience unresolved", () => {
    const requirement = "Bachelor's degree in Biology and master's degree in Public Health or six years equivalent experience.";
    const parsed = parseDegreeRequirement(requirement);
    expect(parsed?.status).toBe("incomplete");
    expect(assess(requirement, profile()).status).toBe("unknown");
  });

  it("keeps explicit degree and accepted certificate alternatives in separate AND/OR groups", () => {
    const requirement = "A bachelor's degree in Data Science and either a completed Data Science certificate or a master's degree in Statistics.";
    const parsed = parseDegreeRequirement(requirement);
    expect(parsed?.status).toBe("complete");
    expect(parsed?.groups).toHaveLength(2);
    expect(parsed?.groups[0]?.map((path) => path.kind)).toEqual(["degree"]);
    expect(parsed?.groups[1]?.map((path) => path.kind)).toEqual(["degree", "equivalent_training"]);
    expect(assess(requirement, profile()).status).toBe("incompatible");
  });

  it("accepts a locally scoped training alternative without substituting it for a separate mandatory degree", () => {
    const requirement = "A bachelor's degree in Mathematics and (a master's degree in Biology or a completed Biology certificate accepted in lieu of the master's degree) are required.";
    const candidate = {
      ...profile(record("Bachelor of Science in Mathematics", "Mathematics")),
      certifications: [{ name: "Completed Certificate in Biology", issuer: "Synthetic Institute", date: "2025", confirmed: true }],
    };
    const parsed = parseDegreeRequirement(requirement);
    expect(parsed?.status).toBe("complete");
    expect(parsed?.groups).toHaveLength(2);
    expect(assess(requirement, candidate).status).toBe("eligible");
  });

  it("validates explicitly accepted training type, subject, completion and duration", () => {
    const requirement = "Bachelor degree in Data Science or equivalent professional training completed over at least one year.";
    const sufficient = {
      ...emptyCandidateProfile(),
      certifications: [{ name: "Completed 12-month professional training in Data Science", issuer: "Synthetic Institute", date: "2025", confirmed: true }],
    };
    const incomplete = {
      ...emptyCandidateProfile(),
      certifications: [{ name: "Professional training in Data Science", issuer: "Synthetic Institute", date: "2025", confirmed: true }],
    };
    expect(assess(requirement, sufficient).status).toBe("eligible");
    expect(assess(requirement, incomplete).status).toBe("unknown");
    expect(assess(requirement, emptyCandidateProfile()).status).toBe("unknown");
  });

  it("does not use a preferred certificate to satisfy a mandatory discipline alternative", () => {
    const requirement = "A bachelor degree in Mathematics or Statistics is required, and a certificate is preferred.";
    const candidate = {
      ...profile(),
      certifications: [{ name: "Completed Certificate in Cybersecurity", issuer: "Synthetic Institute", date: "2025", confirmed: true }],
    };
    const result = assess(requirement, candidate);
    expect(result.status).toBe("incompatible");
    expect(result.checks).toHaveLength(1);
    const ranked = applySearchRankingPolicy([{
      externalId: "preferred-certificate-control", title: "Software Engineer", description: `${requirement} Required: Python and SQL.`,
      descriptionIncomplete: false, workplace: "remote", queryTitle: "Software Engineer",
    }], {
      resume: "Python SQL", resumeSkills: ["python", "sql"], profile: candidate, targets: ["Software Engineer"],
      seniority: "entry", nearby: false, searchMode: "remote",
    }, { separateNotRecommended: true });
    expect(ranked.primary).toHaveLength(0);
    expect(ranked.notRecommended[0]).toMatchObject({ recommendation: "skip", eligibilityAssessment: { status: "incompatible" } });
  });

  it.each([
    ["A bachelor's degree in Mathematics or Statistics is required, and professional training is preferred.", "incompatible"],
    ["A bachelor's degree in Mathematics or Statistics is required; a Cybersecurity certificate is preferred.", "incompatible"],
    ["A bachelor's degree in Mathematics or Statistics or a Cybersecurity certificate is preferred, but the degree is required.", "unknown"],
    ["A bachelor's degree in Mathematics or Statistics is required, and equivalent experience is preferred.", "incompatible"],
    ["A bachelor's degree in Mathematics or Statistics is required. Preferred Qualifications: A certificate in Cybersecurity.", "incompatible"],
    ["A bachelor's degree in Mathematics or Statistics is required, and an unrelated certificate is preferred.", "incompatible"],
    ["A bachelor's degree in Mathematics or Statistics is required, and a certificate is required.", "unknown"],
    ["A bachelor's degree is preferred, and a certificate in Cybersecurity is required.", "unknown"],
    ["A bachelor's degree in Mathematics or Statistics is required, and a certificate is preferred. More role context says experience or education may be helpful.", "incompatible"],
  ] as const)("keeps separately preferred or unsupported credentials out of a degree alternative: %s", (requirement, expected) => {
    const candidate = {
      ...profile(),
      certifications: [{ name: "Completed Certificate in Cybersecurity", issuer: "Synthetic Institute", date: "2025", confirmed: true }],
    };
    expect(assess(requirement, candidate).status).toBe(expected);
  });

  it.each([
    ["A bachelor's degree in Data Science or a completed certificate in Data Science accepted in lieu of the degree is required.", "Completed Certificate in Data Science"],
    ["A bachelor's degree in Data Science or (a completed Data Science certificate accepted in lieu of the degree) is required.", "Completed Certificate in Data Science"],
    ["A completed certificate in Data Science is accepted in lieu of a bachelor's degree in Data Science.", "Completed Certificate in Data Science"],
    ["A bachelor's degree in Data Science or equivalent professional training completed over at least one year is required.", "Completed 12-month professional training in Data Science"],
  ] as const)("accepts an explicitly locally connected degree alternative: %s", (requirement, candidateCredential) => {
    const candidate = {
      ...emptyCandidateProfile(), educationHistoryComplete: true,
      certifications: [{ name: candidateCredential, issuer: "Synthetic Institute", date: "2025", confirmed: true }],
    };
    expect(assess(requirement, candidate).status).toBe("eligible");
  });

  it("returns an unresolved check for a mandatory nondegree credential the evaluator cannot assess", () => {
    const result = assess("A bachelor's degree in Mathematics is preferred, and a certificate in Cybersecurity is required.", profile());
    expect(result.status).toBe("unknown");
    expect(result.checks.some((check) => check.status === "unknown")).toBe(true);
    const ranked = applySearchRankingPolicy([{
      externalId: "mandatory-credential-review", title: "Software Engineer", description: "Preferred: bachelor's degree in Mathematics. Required: certificate in Cybersecurity.",
      descriptionIncomplete: false, workplace: "remote", queryTitle: "Software Engineer",
    }], {
      resume: "Python SQL", resumeSkills: ["python", "sql"], profile: profile(), targets: ["Software Engineer"],
      seniority: "entry", nearby: false, searchMode: "remote",
    });
    expect(ranked.reviewRequired[0]).toMatchObject({ recommendation: "maybe", eligibilityAssessment: { status: "unknown" } });
  });

  it("explains missing accepted training using the actual training pathway rather than experience", () => {
    const result = assess("A bachelor's degree in Data Science or a completed certificate in Data Science accepted in lieu of the degree is required.", emptyCandidateProfile());
    expect(result.status).toBe("unknown");
    expect(result.checks[0]?.explanation?.toLowerCase()).toContain("certificate");
    expect(result.checks[0]?.explanation?.toLowerCase()).not.toContain("experience alternative");
  });

  it("does not count a training program's duration as professional experience", () => {
    const requirement = "Bachelor degree in Data Science or equivalent professional training completed over at least one year.";
    const candidate = {
      ...emptyCandidateProfile(),
      educationHistoryComplete: true,
      certifications: [{ name: "Completed 12-month professional training in Data Science", issuer: "Synthetic Institute", date: "2025", confirmed: true }],
    };
    const result = assess(requirement, candidate);
    expect(result.status).toBe("eligible");
    expect(result.checks.every((check) => check.kind !== "professional_experience")).toBe(true);
  });

  it("does not let generic tenure satisfy a specialty-specific equivalent-experience path", () => {
    const requirement = "Bachelor's degree in Biology or six years of equivalent public-health experience.";
    const genericYears = {
      ...emptyCandidateProfile(),
      educationHistoryComplete: true,
      professionalExperience: { status: "confirmed" as const, degreeLevel: "unknown" as const, fieldOfStudy: "", graduationDate: "", years: 8 },
    };
    const relevantDatedWork = {
      ...genericYears,
      employment: [{ organization: "Synthetic Health Group", title: "Public Health Analyst", summary: "Public health policy analysis", technologies: [], experienceType: "employee", start: "2018-01-01", end: "2024-01-01", confirmed: true }],
    };
    expect(assess(requirement, genericYears).status).toBe("unknown");
    expect(assess(requirement, relevantDatedWork).status).toBe("eligible");
  });

  it("does not claim an open-ended equivalent education pathway is satisfied by any certificate", () => {
    const candidate = {
      ...emptyCandidateProfile(),
      educationHistoryComplete: true,
      certifications: [{ name: "Completed Certificate in Data Science", issuer: "Synthetic Institute", date: "2025", confirmed: true }],
    };
    const result = assess("A bachelor's degree in Data Science or comparable education is required.", candidate);
    expect(result.status).toBe("unknown");
    expect(result.checks[0]?.reasonCode).toBe("alternative_path_unresolved");
  });

  it.each([
    ["No degree is required.", "none"],
    ["No BSc is required.", "none"],
    ["No MBA is necessary.", "none"],
    ["A bachelor's degree is not required.", "none"],
    ["A bachelor's degree isn't required.", "none"],
    ["A degree is preferred but not required.", "none"],
    ["No master's degree required, but a bachelor's degree in Mathematics is mandatory.", "bachelors-only"],
    ["A bachelor's degree in Computer Science is not required, but a bachelor's degree in Mathematics is required.", "bachelors-only"],
  ])("does not invent a mandatory check from scoped negation: %s", (requirement, expected) => {
    const result = assess(requirement, profile(record("Bachelor of Science in Mathematics", "Mathematics")));
    if (expected === "none") {
      expect(result.status).toBe("not_required");
      expect(result.checks).toEqual([]);
    } else {
      expect(result.status).toBe("eligible");
      expect(result.checks).toHaveLength(1);
      expect(result.checks[0]?.requirement).toContain("Mathematics");
    }
  });

  it("does not treat ‘not only’ as negation", () => {
    const parsed = parseDegreeRequirement("Not only a bachelor's degree but also a master's degree in Finance is required.");
    expect(parsed?.status).toBe("complete");
    expect(parsed?.groups.flat().map((path) => path.levels[0])).toEqual(["bachelors", "masters"]);
    expect(assess("Not only a bachelor's degree but also a master's degree in Finance is required.", profile(record("Bachelor of Arts in Finance and Master of Science in Finance", "Finance", "masters"))).status).toBe("eligible");
  });

  it("keeps ambiguous negation unresolved rather than removing the requirement", () => {
    const parsed = parseDegreeRequirement("A bachelor's degree may not be required.");
    expect(parsed?.status).toBe("incomplete");
    expect(assess("A bachelor's degree may not be required.", profile(record("Bachelor of Science in Finance", "Finance"))).status).toBe("unknown");
  });

  it("propagates no-requirement, unknown, and confirmed-conflict states to Apply, Review, and Skip", () => {
    const base = {
      externalId: "synthetic-degree-policy", title: "Software Engineer", descriptionIncomplete: false as const, workplace: "remote" as const,
    };
    const input = (candidate: CandidateProfileSnapshot) => ({
      resume: "Python SQL React", resumeSkills: ["python", "sql", "react"], profile: candidate,
      targets: ["Software Engineer"], seniority: "entry" as const, nearby: false, searchMode: "remote" as const,
    });
    const evaluate = (description: string, candidate: CandidateProfileSnapshot) => applySearchRankingPolicy(
      [{ ...base, description }], input(candidate), { separateNotRecommended: true },
    );
    const noDegree = evaluate("A bachelor's degree is not required. Required: Python and SQL.", emptyCandidateProfile());
    expect(noDegree.primary[0]).toMatchObject({ recommendation: "apply", eligibilityAssessment: { status: "not_required" }, eligibilityPenalty: 0 });
    const unknown = evaluate("A bachelor's degree in Computer Science is required. Required: Python and SQL.", emptyCandidateProfile());
    expect(unknown.primary[0]).toMatchObject({ recommendation: "maybe", eligibilityAssessment: { status: "unknown" } });
    const confirmedConflict = evaluate("A bachelor's degree in Computer Science is required. Required: Python and SQL.", profile());
    expect(confirmedConflict.primary).toHaveLength(0);
    expect(confirmedConflict.notRecommended[0]).toMatchObject({ recommendation: "skip", eligibilityAssessment: { status: "incompatible" } });
  });

  it("does not promote preferred education from a separate section", () => {
    const result = assess(
      "Bachelor's degree in Mathematics is required.\nPreferred Qualifications:\nMaster's degree in Computer Science preferred.",
      profile(record("Bachelor of Science in Mathematics", "Mathematics")),
    );
    expect(result.status).toBe("eligible");
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]?.requirement).toContain("Mathematics");
  });

  it("stops required education at an inline preferred heading", () => {
    const result = assess(
      "Bachelor's degree in Mathematics is required.\nPreferred Education: Master's degree in Computer Science preferred.",
      profile(record("Bachelor of Science in Mathematics", "Mathematics")),
    );
    expect(result.status).toBe("eligible");
    expect(result.checks).toHaveLength(1);
  });

  it.each([
    ["BEng in Electrical Engineering is required.", "bachelors"],
    ["BSc in Physics is required.", "bachelors"],
    ["MSc in Statistics is required.", "masters"],
    ["MEng in Mechanical Engineering is required.", "masters"],
    ["An MBA is required.", "masters"],
    ["BTech in Information Technology is required.", "bachelors"],
    ["An LL.M. in Tax Law is required.", "masters"],
  ])("recognizes common credential aliases without changing their level: %s", (text, level) => {
    const parsed = parseDegreeRequirement(text);
    expect(parsed?.status).toBe("complete");
    expect(parsed?.levels).toContain(level);
  });

  it("recognizes JD and LLB without claiming universal level equivalence", () => {
    expect(parseDegreeRequirement("A JD is required.")?.levels).toEqual(["other"]);
    expect(parseDegreeRequirement("An LLB is required.")?.levels).toEqual(["other"]);
    expect(assess("A JD is required.", profile(record("Juris Doctor", "Law", "other"))).status).toBe("eligible");
    expect(assess("A JD is required.", profile(record("J.D.", "Law", "other"))).status).toBe("eligible");
    expect(assess("An LLB is required.", profile(record("Bachelor of Laws", "Law", "other"))).status).toBe("eligible");
    expect(assess("An LLB is required.", profile(record("LL.B.", "Law", "other"))).status).toBe("eligible");
    expect(assess("A JD is required.", profile(record("Doctor of Philosophy", "Physics", "doctoral"))).status).toBe("incompatible");
  });

  it("keeps detected but unparseable degree language in Review and ignores unrelated credentials", () => {
    const malformed = parseDegreeRequirement("BEng in is required.");
    expect(malformed?.status).toBe("incomplete");
    expect(assess("BEng in is required.", profile(record("BEng", "", "bachelors"))).status).toBe("unknown");
    expect(parseDegreeRequirement("CFA certification is required.")).toBeNull();
    expect(parseDegreeRequirement("Experience building LLM applications is required.")).toBeNull();
    expect(assessMandatoryEligibility("A PhD is required.", "LLM projects and Python experience.", emptyCandidateProfile()).status).toBe("unknown");
  });

  it("does not leak an aggregate field from a later credential onto an earlier degree", () => {
    const combined = profile(record("Bachelor of Arts and Master of Science in Engineering", "Engineering", "masters"));
    const mismatch = assess("A bachelor's degree in Computer Science is required.", combined);
    expect(mismatch.status).toBe("unknown");
    const acceptedHigherDegree = assess("A bachelor's degree in Engineering is required.", combined);
    // A master's in Engineering can satisfy a bachelor's minimum, but the evidence
    // must identify the master's segment and must not claim the bachelor's was in Engineering.
    expect(acceptedHigherDegree.status).toBe("eligible");
    expect(acceptedHigherDegree.checks[0]?.evidence[0]).toContain("Master of Science in Engineering");
    expect(acceptedHigherDegree.checks[0]?.evidence[0]).not.toContain("Bachelor of Arts; field Engineering");
  });

  it("keeps reverse-order degrees and multiple fields attached to their own credential segments", () => {
    const reverse = profile(record("Master of Science in Biology and Bachelor of Arts in History", "Biology and History", "masters"));
    expect(assess("A bachelor's degree in History is required.", reverse).status).toBe("eligible");
    expect(assess("A master's degree in History is required.", reverse).status).toBe("incompatible");
  });

  it("does not let a higher unrelated credential replace a lower qualifying credential", () => {
    const candidate = profile(record("Bachelor of Science in Mathematics and Master of Science in History", "Mathematics and History", "masters"));
    expect(assess("A bachelor's degree in Mathematics is required.", candidate).status).toBe("eligible");
    expect(assess("A master's degree in Mathematics is required.", candidate).status).toBe("incompatible");
  });

  it("accepts shared profile fields only when the source explicitly says both degrees share the field", () => {
    const explicit = profile(record("Both a Bachelor of Arts and a Master of Science in Engineering", "Engineering", "masters"));
    expect(assess("A bachelor's degree in Engineering is required.", explicit).status).toBe("eligible");
    const ambiguous = profile(record("Bachelor of Arts and Master of Science in Engineering", "Engineering", "masters"));
    expect(assess("A bachelor's degree in Computer Science is required.", ambiguous).status).toBe("unknown");
  });

  it("evaluates equivalent experience at the correct AND/OR scope", () => {
    const simpleAlternative = parseDegreeRequirement("Bachelor's degree in CS or equivalent professional experience of five years.");
    expect(simpleAlternative?.groups[0]?.map((path) => path.kind)).toEqual(["degree", "equivalent_experience"]);
    const andDegrees = parseDegreeRequirement("Bachelor's degree in CS and master's degree in Engineering.");
    expect(andDegrees?.groups).toHaveLength(2);
    const nestedAlternative = parseDegreeRequirement("Bachelor's degree in CS and (master's degree in Engineering or equivalent professional experience of five years).");
    expect(nestedAlternative?.groups).toHaveLength(2);
    expect(nestedAlternative?.groups[1]?.map((path) => path.kind)).toEqual(["degree", "equivalent_experience"]);
    const wholeAlternative = parseDegreeRequirement("(Bachelor's degree in CS and master's degree in Engineering) or equivalent professional experience of five years.");
    expect(wholeAlternative?.wholeRequirementAlternatives).toHaveLength(1);
    const ambiguous = assess("Bachelor's degree in CS and master's degree in Engineering or equivalent professional experience of five years.", profile());
    expect(ambiguous.status).toBe("unknown");
    expect(ambiguous.checks[0]?.reasonCode).toBe("degree_requirement_incomplete");
  });

  it("does not allow equivalent experience to replace the degree pathway without explicit grouping", () => {
    const candidate = { ...profile(), professionalExperience: { status: "confirmed" as const, years: 6 } };
    expect(assess("(Bachelor's degree in CS and master's degree in Engineering) or equivalent professional experience of five years.", candidate).status).toBe("eligible");
    expect(assess("Bachelor's degree in CS and master's degree in Engineering or equivalent professional experience of five years.", candidate).status).toBe("unknown");
  });

  it("fails closed to incomplete when degree-path complexity exceeds documented bounds", () => {
    const longAlternatives = Array.from({ length: 13 }, (_, index) => `Bachelor's degree in Field ${index}`).join(" or ");
    expect(parseDegreeRequirement(longAlternatives)).toMatchObject({ status: "incomplete", disciplineMode: "unresolved" });
    expect(assess(longAlternatives, profile(record("Bachelor of Science in Field 1", "Field 1"))).status).toBe("unknown");
    expect(parseDegreeRequirement(`Bachelor's degree ${"in Computer Science or ".repeat(180)}required`)).toMatchObject({ status: "incomplete" });
  });
});
