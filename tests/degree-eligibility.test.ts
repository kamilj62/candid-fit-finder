// @vitest-environment node

import { describe, expect, it } from "vitest";
import { assessMandatoryEligibility, parseDegreeRequirement } from "../supabase/functions/search-jobs/eligibility";
import { emptyCandidateProfile, type CandidateProfileSnapshot } from "../supabase/functions/search-jobs/profile-evidence";

const educationProfile = (field: string, options: { level?: CandidateProfileSnapshot["education"][number]["degreeLevel"]; historyComplete?: boolean; program?: string } = {}): CandidateProfileSnapshot => ({
  ...emptyCandidateProfile(),
  educationHistoryComplete: options.historyComplete ?? true,
  education: [{
    institution: "Synthetic University", program: options.program ?? `Bachelor of Science in ${field}`,
    degreeLevel: options.level ?? "bachelors", fieldOfStudy: field, completionStatus: "completed",
    enrollmentStatus: "completed", graduationDate: "2024-05-01", evidence: "Synthetic fixture", confirmed: true,
  }],
});

const assessment = (requirement: string, profile: CandidateProfileSnapshot, resume = "") =>
  assessMandatoryEligibility(`Minimum Qualifications:\n${requirement}`, resume, profile);

describe("degree requirement parsing and safe eligibility", () => {
  it("accepts exact degree level and discipline evidence", () => {
    const result = assessment("A bachelor's degree in Computer Science is required.", educationProfile("Computer Science"));
    expect(result.status).toBe("eligible");
    expect(result.checks[0]).toMatchObject({ reasonCode: "confirmed_discipline_match", explanation: expect.any(String) });
  });

  it("preserves listed disciplines as alternatives and degree levels as alternatives", () => {
    const parsed = parseDegreeRequirement("Bachelor's or master's degree in Computer Science, Mathematics, or Statistics.");
    expect(parsed?.status).toBe("complete");
    expect(parsed?.groups).toHaveLength(1);
    expect(parsed?.groups[0]?.[0]?.levels).toEqual(["bachelors"]);
    expect(parsed?.groups[0]?.[1]?.levels).toEqual(["masters"]);
    expect(parsed?.fields).toEqual(expect.arrayContaining(["Computer Science", "Mathematics", "Statistics"]));
    expect(assessment("Bachelor's or master's degree in Computer Science, Mathematics, or Statistics.", educationProfile("Statistics")).status).toBe("eligible");
  });

  it("preserves conjoined degree requirements and a field shared after the final degree marker", () => {
    const parsed = parseDegreeRequirement("A bachelor's and master's degree in Finance are required.");
    expect(parsed?.groups).toHaveLength(2);
    expect(parsed?.groups.flat().map((path) => path.disciplineGroups)).toEqual([[ ["Finance"] ], [ ["Finance"] ]]);
    const both = educationProfile("Finance", { level: "masters", program: "Bachelor of Arts in Finance and Master of Science in Finance" });
    expect(assessment("A bachelor's and master's degree in Finance are required.", both).status).toBe("eligible");
  });

  it("does not borrow a discipline across separate confirmed degree records within one combined program", () => {
    const profile = { ...educationProfile("Computer Science"), education: [{
      institution: "Synthetic University", program: "Bachelor of Science in Computer Science and Master of Science in History",
      degreeLevel: "bachelors" as const, fieldOfStudy: "Computer Science and History", completionStatus: "completed",
      enrollmentStatus: "completed" as const, graduationDate: "2024", evidence: "Synthetic fixture", confirmed: true,
    }] };
    expect(assessment("A master's degree in Computer Science is required.", profile).status).toBe("incompatible");
  });

  it("treats explicitly open related-discipline language as unknown unless an exact field is listed", () => {
    const role = "Bachelor's degree in Engineering or a closely related quantitative discipline is required.";
    const physics = assessment(role, educationProfile("Physics"));
    const zoology = assessment(role, educationProfile("Zoology"));
    expect(physics.status).toBe("unknown");
    expect(zoology.status).toBe("unknown");
    expect(physics.checks[0]).toMatchObject({ reasonCode: "ambiguous_related_discipline" });
  });

  it("marks a confirmed discipline incompatible only when the employer gave a closed list", () => {
    const result = assessment("Bachelor's degree in Computer Science, Mathematics, or Statistics is required.", educationProfile("Zoology"));
    expect(result.status).toBe("incompatible");
    expect(result.checks[0]).toMatchObject({ reasonCode: "confirmed_incompatibility" });
  });

  it("recognizes common degree abbreviations and alternative terminology", () => {
    const result = assessment("A Bachelor of Science in Mathematics or equivalent bachelor's credential is required.", educationProfile("Applied Mathematics", { program: "B.S. Applied Mathematics" }));
    expect(result.status).toBe("eligible");
    expect(assessment("A bachelor's degree in Computer Science is required.", emptyCandidateProfile(), "B.S. Computer Science").status).toBe("eligible");
  });

  it("distinguishes an unrestricted degree from an incomplete discipline parse", () => {
    const unrestricted = parseDegreeRequirement("A bachelor's degree is required.");
    const malformed = parseDegreeRequirement("A bachelor's degree with a concentration focused on computational sciences is required.");
    expect(unrestricted).toMatchObject({ status: "complete", disciplineMode: "unrestricted" });
    expect(malformed).toMatchObject({ status: "incomplete", disciplineMode: "unresolved" });
    expect(assessment("A bachelor's degree is required.", educationProfile("Zoology")).status).toBe("eligible");
    expect(assessment("A bachelor's degree with a concentration focused on computational sciences is required.", educationProfile("Computer Science")).status).toBe("unknown");
  });

  it("keeps ambiguous or missing candidate education unknown rather than using degree level alone", () => {
    const noField = educationProfile("");
    const partial = educationProfile("Zoology", { historyComplete: false });
    const requirement = "Bachelor's degree in Computer Science or a closely related field is required.";
    expect(assessment(requirement, noField).status).toBe("unknown");
    expect(assessment("Bachelor's degree in Computer Science is required.", partial).status).toBe("unknown");
  });

  it("does not treat certificates, bootcamps, or professional training as degrees", () => {
    const profile = { ...educationProfile("Computer Science"), education: [{
      institution: "Synthetic Training", program: "Computer Science Certificate", degreeLevel: "other" as const,
      fieldOfStudy: "Computer Science", completionStatus: "completed", enrollmentStatus: "completed" as const,
      graduationDate: "", evidence: "Synthetic fixture", confirmed: true,
    }] };
    expect(assessment("Bachelor's degree in Computer Science is required.", profile).status).toBe("incompatible");
  });

  it("keeps preferred education out of mandatory eligibility", () => {
    const result = assessMandatoryEligibility("Preferred Qualifications:\nA PhD in Computer Science is preferred.", "", educationProfile("Zoology"));
    expect(result.status).toBe("not_required");
    expect(result.checks).toEqual([]);
  });

  it("recognizes a mandatory education section without promoting preferred education", () => {
    const result = assessMandatoryEligibility("Required Education:\n- Bachelor's degree in Economics.\nPreferred Education:\n- Master's degree in Finance.", "", educationProfile("Economics"));
    expect(result.status).toBe("eligible");
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]?.requirement).toContain("Economics");
  });

  it("keeps a wrapped required-education field attached instead of treating the partial degree as unrestricted", () => {
    const description = "Required Education:\n- Bachelor's\n  degree in Economics\n\nPreferred Education:\n- Master's in Finance";
    expect(assessment(description, educationProfile("Zoology")).status).toBe("incompatible");
  });

  it("evaluates an explicitly linked professional-experience alternative without borrowing separate experience wording", () => {
    const linked = assessment("Bachelor's degree in Computer Science or equivalent professional experience of five years.", emptyCandidateProfile());
    const unrelated = assessment("Bachelor's degree in Computer Science or equivalent experience. Separately, five years of professional experience is required.", emptyCandidateProfile());
    expect(linked.status).toBe("unknown");
    expect(linked.checks[0]?.reasonCode).toBe("alternative_path_unresolved");
    expect(unrelated.status).toBe("unknown");
    expect(unrelated.checks[0]?.reasonCode).toBe("alternative_path_unresolved");
  });
});
