import { describe, expect, it } from "vitest";
import { applyAutomaticResumeRanking } from "../supabase/functions/search-jobs/resume-selection.ts";
import { normalizeCandidateProfile } from "../supabase/functions/search-jobs/profile-evidence.ts";
import type { SearchPolicyListing } from "../supabase/functions/search-jobs/policy.ts";

const resumes = [
  { id: "software", label: "Software", category: "Software Engineer", version: 1, isDefault: true, resumeText: "Python React SQL software engineering API development." },
  { id: "ml", label: "AI ML", category: "AI/ML Engineer", version: 2, isDefault: false, resumeText: "Python PyTorch machine learning model evaluation and computer vision." },
];

const policyInput = (profile = normalizeCandidateProfile({})) => ({
  resume: resumes[0].resumeText,
  resumeSkills: ["Python"],
  profile,
  targets: ["Software Engineer"],
  seniority: "entry" as const,
  nearby: false,
  searchMode: "remote" as const,
});

const listing = (externalId: string, description: string): SearchPolicyListing => ({
  externalId,
  title: "Software Engineer Intern",
  description,
  descriptionIncomplete: false,
  workplace: "remote",
});

describe("production multi-résumé selection", () => {
  it("selects one original version per listing and stores every independent comparison", () => {
    const result = applyAutomaticResumeRanking([
      listing("software-role", "Required: React and SQL. Build web software and APIs."),
      listing("ml-role", "Required: PyTorch and machine learning model evaluation."),
    ], policyInput(), resumes);

    expect(result.primary).toHaveLength(2);
    expect(result.primary.find((job) => job.externalId === "software-role")?.resumeId).toBe("software");
    expect(result.primary.find((job) => job.externalId === "ml-role")?.resumeId).toBe("ml");
    expect(result.primary.every((job) => job.resumeScores.length === 2)).toBe(true);
  });

  it("does not let another résumé bypass a confirmed mandatory candidate eligibility conflict", () => {
    const confirmedNotEnrolled = normalizeCandidateProfile({
      eligibility: { current_enrollment: { status: "contradicted", degree_level: "doctoral" } },
    });
    const result = applyAutomaticResumeRanking([
      listing("doctoral-internship", "Applicants must currently be enrolled in a doctoral program. Required: Python."),
    ], policyInput(confirmedNotEnrolled), resumes);

    expect(result.primary).toHaveLength(0);
    expect(result.notRecommended).toHaveLength(1);
    expect(result.notRecommended[0].recommendation).toBe("skip");
    expect(result.notRecommended[0].resumeScores.every((score) => score.recommendation === "skip")).toBe(true);
    expect(result.notRecommended[0].eligibilityAssessment.status).toBe("incompatible");
  });

  it("uses identical candidate-level mandatory experience evidence across résumé comparisons", () => {
    const differentEvidence = [
      { ...resumes[0], resumeText: "Python, React and SQL software engineering." },
      { ...resumes[1], resumeText: "Python and PyTorch. Five years of professional software engineering experience." },
    ];
    const result = applyAutomaticResumeRanking([
      listing("experience-requirement", "Minimum Requirements: 2+ years of professional software engineering experience."),
    ], policyInput(), differentEvidence);
    const scores = result.reviewRequired[0].resumeScores;

    expect(scores).toHaveLength(2);
    expect(scores.map((score) => score.eligibilityAssessment.status)).toEqual(["unknown", "unknown"]);
    expect(scores.map((score) => score.eligibilityPenalty)).toEqual([25, 25]);
  });

  it("bounds comparisons at five and chooses the default résumé when outcomes and scores tie", () => {
    const ties = Array.from({ length: 7 }, (_, index) => ({
      id: `resume-${index}`, label: `Version ${index}`, category: "Software Engineer", version: index + 1,
      isDefault: index === 5, resumeText: resumes[0].resumeText,
    }));
    const result = applyAutomaticResumeRanking([listing("tie", "Required: Python, React, and SQL.")], policyInput(), ties);
    expect(result.primary[0].resumeId).toBe("resume-5");
    expect(result.primary[0].resumeScores).toHaveLength(5);
    expect(result.primary[0].resumeSelectionReason).toContain("default résumé was used as the final fallback");
  });

  it("uses uncapped required evidence to resolve identical 55-point cap results", () => {
    const candidates = [
      { ...resumes[0], resumeText: "Python; designed, built and tested REST API services using FastAPI." },
      { ...resumes[1], resumeText: "Python; evaluated machine learning models using held-out data and reported AUC." },
    ];
    const result = applyAutomaticResumeRanking([
      { ...listing("capped-evidence", "Minimum requirements: Python, API development, and machine learning model evaluation."), title: "Machine Learning Engineer" },
    ], { ...policyInput(), targets: ["Machine Learning Engineer"] }, candidates).primary[0];
    const software = result.resumeScores.find((score) => score.resumeId === "software")!;
    const ml = result.resumeScores.find((score) => score.resumeId === "ml")!;

    expect([software.fitScore, ml.fitScore]).toEqual([55, 55]);
    expect(software.scoringBreakdown.rawScore).toBe(57);
    expect(ml.scoringBreakdown.rawScore).toBe(71);
    expect(result.recommendedResumeId).toBe("ml");
    expect(result.recommendation).toBe("maybe");
    expect(result.resumeSelectionReason).toContain("stronger coverage");
    expect(result.scoringBreakdown.finalAdjustedScore).toBe(55);
  });

  it("keeps unknown mandatory eligibility in Review and applies its existing penalty for every version", () => {
    const result = applyAutomaticResumeRanking([
      listing("unknown-degree", "Applicants must have a bachelor's degree in a quantitative discipline. Required: Python."),
    ], policyInput(), resumes).reviewRequired[0];

    expect(result.recommendation).toBe("maybe");
    expect(result.resumeScores.map((score) => score.scoringBreakdown.recommendation)).toEqual(["maybe", "maybe"]);
    expect(result.resumeScores.every((score) => score.eligibilityPenalty === 25)).toBe(true);
    expect(result.scoringBreakdown.eligibilityPenalty).toBe(25);
    expect(result.scoringBreakdown.finalAdjustedScore).toBe(result.fitScore);
    expect(result.scoringBreakdown.recommendationReasons.join(" ")).toContain("Mandatory eligibility is unresolved");
  });

  it("does not describe a single résumé as winning a tie", () => {
    const result = applyAutomaticResumeRanking([listing("single", "Required: Python.")], policyInput(), [resumes[0]]).primary[0];
    expect(result.resumeSelectionReason).toBe("Only one active résumé version was available for comparison.");
  });
});
