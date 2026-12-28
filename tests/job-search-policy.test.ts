// @vitest-environment node

import { describe, expect, it } from "vitest";
import { applySearchRankingPolicy, type SearchPolicyListing } from "../supabase/functions/search-jobs/policy";
import { extractSkills } from "../supabase/functions/search-jobs/fit";

const resume = "1 year of professional software engineering experience. Python React SQL Docker.";
const input = {
  resume,
  resumeSkills: extractSkills(resume),
  targets: ["Software Engineer", "Python Developer"],
  seniority: "entry" as const,
  nearby: true,
};
const requirements = "Required: Python, React, SQL and Docker.";

function listing(overrides: Partial<SearchPolicyListing> = {}): SearchPolicyListing {
  return {
    externalId: "synthetic-1",
    title: "Software Engineer",
    description: requirements,
    descriptionIncomplete: false,
    workplace: "remote",
    queryTitle: "Software Engineer",
    ...overrides,
  };
}

describe("production job-search policy", () => {
  it("excludes only explicitly incompatible senior titles and keeps generic titles eligible", () => {
    const result = applySearchRankingPolicy([
      listing({ externalId: "generic" }),
      listing({ externalId: "senior", title: "Staff Software Engineer" }),
      listing({ externalId: "level", title: "Software Engineer, Level 4" }),
    ], input);
    expect(result.primary.map((item) => item.externalId)).toContain("generic");
    expect(result.excludedSeniority.map((item) => item.externalId)).toEqual(["senior"]);
    expect(result.reviewRequired.map((item) => item.externalId)).toContain("level");
  });

  it("separates confirmed mandatory experience mismatches from preferred experience", () => {
    const result = applySearchRankingPolicy([
      listing({ externalId: "required-five", description: `${requirements}\nAt least 5 years of professional experience required.` }),
      listing({ externalId: "preferred-five", description: `${requirements}\nPreferred: 5 years of relevant experience.` }),
    ], input);
    expect(result.notRecommended.map((item) => item.externalId)).toContain("required-five");
    expect(result.primary.map((item) => item.externalId)).toContain("preferred-five");
    expect(result.notRecommended.find((item) => item.externalId === "required-five")?.experienceAssessment)
      .toMatchObject({ requiredYears: 5, candidateYears: 1, status: "insufficient" });
    expect(result.primary.find((item) => item.externalId === "preferred-five")?.experienceAssessment)
      .toMatchObject({ preferredYears: 5, requiredYears: null });
  });

  it("separates entry-level conflicts from unknown years and ambiguous requirements", () => {
    const noYearsInput = { ...input, resume: "Python React SQL Docker", resumeSkills: ["python", "react", "sql", "docker"] };
    const result = applySearchRankingPolicy([
      listing({ externalId: "unknown-years", description: `${requirements}\nMinimum 5 years of professional experience.` }),
      listing({ externalId: "ambiguous-years", description: `${requirements}\nExperience: 5 years of engineering experience.` }),
    ], noYearsInput);
    expect(result.reviewRequired.map((item) => item.externalId)).toContain("unknown-years");
    expect(result.reviewRequired.find((item) => item.externalId === "unknown-years")?.experienceAssessment.status).toBe("candidate_years_unknown");
    expect(result.reviewRequired.find((item) => item.externalId === "unknown-years")?.uncertainties.join(" ")).toContain("does not explicitly establish a comparable duration");
    expect(result.reviewRequired.map((item) => item.externalId)).toContain("ambiguous-years");
  });

  it("does not treat employer-specific numeric levels as universal seniority", () => {
    const result = applySearchRankingPolicy([
      listing({ title: "Software Engineer, Level 4" }),
      listing({ externalId: "engineer-ii", title: "Software Engineer II" }),
      listing({ externalId: "engineer-one-described", title: "Software Engineer I", description: `${requirements} Entry-level; independent projects are accepted.` }),
    ], input);
    expect(result.excludedSeniority).toEqual([]);
    expect(result.reviewRequired.map((item) => item.externalId)).toEqual(expect.arrayContaining(["synthetic-1", "engineer-ii"]));
    expect(result.reviewRequired.every((item) => item.uncertainties.some((reason) => reason.includes("employer-specific numerical level")))).toBe(true);
    expect(result.recommended.map((item) => item.externalId)).toContain("engineer-one-described");
    expect(result.recommended.find((item) => item.externalId === "engineer-one-described")?.reasons.join(" "))
      .toContain("description explicitly identifies entry-level role scope");
  });

  it("removes skip results from primary recommendations while keeping them inspectable", () => {
    const result = applySearchRankingPolicy([
      listing({ externalId: "low-fit", title: "Unrelated Role", description: "Build things." }),
      listing({ externalId: "suitable" }),
    ], input);
    expect(result.primary.some((item) => item.recommendation === "skip")).toBe(false);
    expect(result.notRecommended.map((item) => item.externalId)).toContain("low-fit");
    expect(result.recommended.map((item) => item.externalId)).toContain("suitable");
  });

  it("uses title representation only within a three-point same-recommendation band", () => {
    const results = applySearchRankingPolicy([
      listing({ externalId: "swe-1", queryTitle: "Software Engineer" }),
      listing({ externalId: "swe-2", queryTitle: "Software Engineer" }),
      listing({ externalId: "swe-3", queryTitle: "Software Engineer" }),
      listing({ externalId: "python-1", title: "Python Developer", queryTitle: "Python Developer" }),
    ], input, { titleFairness: true });
    expect(results.primary[0].queryTitle).toBe("Software Engineer");
    expect(results.primary[1].queryTitle).toBe("Python Developer");
    expect(results.primary[0].recommendation).toBe(results.primary[1].recommendation);
  });

  it("uses the nearest verified duty station as a distance tie-break without treating unknown distance as verified", () => {
    const result = applySearchRankingPolicy([
      listing({ externalId: "far", locationDistanceStatus: "verified", nearestDutyStationMiles: 20 }),
      listing({ externalId: "near", locationDistanceStatus: "verified", nearestDutyStationMiles: 3 }),
      listing({ externalId: "unknown", locationDistanceStatus: "unknown" }),
    ], input, { titleFairness: false });
    expect(result.primary.map((item) => item.externalId)).toEqual(["near", "far", "unknown"]);
  });

  it("preserves the original match score and applies the provisional penalty to unresolved production experience", () => {
    const noDuration = { ...input, resume: "Python React SQL Docker", resumeSkills: ["python", "react", "sql", "docker"] };
    const result = applySearchRankingPolicy([
      listing({ externalId: "reddit-style", title: "Machine Learning Engineer", description: "Minimum qualifications: Python, React, SQL and Docker. Must have 3–5+ years of production machine learning experience." }),
    ], noDuration);
    const job = result.reviewRequired[0];
    expect(job.eligibilityAssessment.status).toBe("unknown");
    expect(job.recommendation).toBe("maybe");
    expect(job.originalFitScore).toBeGreaterThan(job.fitScore);
    expect(job.eligibilityPenalty).toBe(25);
    expect(job.eligibilityPenalties).toHaveLength(1);
    expect(job.fitScore).toBe(job.originalFitScore - 25);
  });

  it("penalizes unresolved doctoral enrollment, leaves confirmed incompatibility as Skip, and does not penalize preferred education", () => {
    const unknown = applySearchRankingPolicy([
      listing({ externalId: "phd-intern", title: "Machine Learning Intern", description: "Candidates must currently be enrolled in a doctoral program in economics or a related field. Required: Python, React, SQL, Docker." }),
    ], { ...input, resume: "Python React SQL Docker", resumeSkills: ["python", "react", "sql", "docker"] });
    expect(unknown.reviewRequired[0]).toMatchObject({ recommendation: "maybe", eligibilityAssessment: { status: "unknown" }, eligibilityPenalty: 25 });

    const profile = { education: [], employment: [], certifications: [], projects: [], technicalSkills: [], currentEnrollment: { status: "contradicted", degreeLevel: "unknown", fieldOfStudy: "" }, recentGraduate: { status: "unknown", degreeLevel: "unknown", fieldOfStudy: "", graduationDate: "" }, professionalExperience: { status: "unknown", years: null }, federalEligibility: {}, educationHistoryComplete: false } as never;
    const conflict = applySearchRankingPolicy([
      listing({ externalId: "confirmed-not-enrolled", description: "Must currently be enrolled in a doctoral program. Required: Python, React, SQL, Docker." }),
    ], { ...input, profile });
    expect(conflict.notRecommended[0].recommendation).toBe("skip");
    expect(conflict.notRecommended[0].eligibilityAssessment.status).toBe("incompatible");
    expect(conflict.notRecommended[0].eligibilityPenalty).toBe(0);

    const preferred = applySearchRankingPolicy([
      listing({ externalId: "preferred-phd", description: "Preferred: PhD in machine learning. Required: Python, React, SQL, Docker." }),
    ], input);
    expect(preferred.primary[0].eligibilityPenalty).toBe(0);
    expect(preferred.primary[0].originalFitScore).toBe(preferred.primary[0].fitScore);
  });

  it("deduplicates repeated unresolved requirements and caps independent uncertainty penalties at 45", () => {
    const noDuration = { ...input, resume: "Python React SQL Docker", resumeSkills: ["python", "react", "sql", "docker"] };
    const repeatedExperience = applySearchRankingPolicy([
      listing({ externalId: "duplicate", description: "Minimum qualifications: 3 years of professional experience. Required: Python, React, SQL, Docker.\nExperience requirements: 3–5+ years of professional experience." }),
    ], noDuration);
    expect(repeatedExperience.reviewRequired[0].eligibilityPenalties).toHaveLength(1);
    expect(repeatedExperience.reviewRequired[0].eligibilityPenalty).toBe(25);

    const multiple = applySearchRankingPolicy([
      listing({ externalId: "multi", title: "ML Intern", description: "A PhD is required. Must currently be enrolled in a doctoral program. At least 2 years of professional experience is required. Required: Python, React, SQL, Docker." }),
    ], noDuration);
    expect(multiple.reviewRequired[0].eligibilityPenalties.reduce((sum, item) => sum + item.points, 0)).toBe(45);
    expect(multiple.reviewRequired[0].eligibilityPenalty).toBe(45);
    expect(multiple.reviewRequired[0].fitScore).toBeGreaterThanOrEqual(0);
  });

  it("ranks otherwise similarly relevant, eligible roles above review-required roles by adjusted score", () => {
    const noDuration = { ...input, resume: "Python React SQL Docker", resumeSkills: ["python", "react", "sql", "docker"] };
    const result = applySearchRankingPolicy([
      listing({ externalId: "unknown", description: "Must currently be enrolled in a doctoral program. Required: Python, React, SQL, Docker." }),
      listing({ externalId: "eligible", description: "Required: Python, React, SQL and Docker." }),
    ], noDuration, { titleFairness: false });
    expect(result.primary.map((item) => item.externalId)).toEqual(["eligible", "unknown"]);
  });
});
