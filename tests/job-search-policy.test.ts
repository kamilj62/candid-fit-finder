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
});
