// @vitest-environment node

import { describe, expect, it } from "vitest";
import { extractExperienceRequirements, extractExplicitProfessionalYears, extractQualifications, extractSkills, hasUnmappedEmployerLevel, isSeniorityIncompatible, scoreFit, senioritySearchKeywords, titleSeniority, workplaceFor } from "../supabase/functions/search-jobs/fit";

describe("fit facts", () => {
  it("matches standalone skills without substring false positives", () => {
    expect(extractSkills("JavaScript, PostgreSQL, GitHub, goal-oriented, and strategic planning.")).toEqual(["javascript", "postgres"]);
    expect(extractSkills("React Native and Node.js")).toEqual(["react native", "node.js"]);
    expect(extractSkills("C++; C#; Node.js, REST APIs and LLMs")).toEqual(["c++", "c#", "node.js", "rest api", "llm"]);
  });

  it("keeps requirements separate from preferences and prioritizes a repeated requirement", () => {
    expect(extractQualifications("Requirements:\nPython and SQL\nPreferred:\nDocker and Python\nResponsibilities:\nUse React"))
      .toMatchObject({
        requiredGroups: [["python"], ["sql"]],
        preferredGroups: [["docker"]],
        ambiguousGroups: [],
      });
  });

  it("does not apply an inline qualification label to the next sentence", () => {
    expect(extractQualifications("Required: Python. We deploy with Kubernetes. Preferred: Docker. Our site uses React."))
      .toMatchObject({
        requiredGroups: [["python"]],
        preferredGroups: [["docker"]],
        ambiguousGroups: [],
      });
  });

  it("treats explicit OR alternatives as one satisfied requirement instead of cumulative gaps", () => {
    const qualification = extractQualifications("Required: Java or Python or C++ and SQL.");
    expect(qualification.requiredGroups).toEqual([["java", "python", "c++"], ["sql"]]);

    const result = scoreFit({
      title: "Junior Software Engineer", description: "Required: Java or Python or C++ and SQL.",
      resume: "Python and SQL", resumeSkills: ["python", "sql"], targets: ["Software Engineer"],
      seniority: "entry", workplace: "remote", nearby: false,
    });
    expect(result.gaps).toEqual([]);
    expect(result.requiredSkills).toEqual(["one of: java, python, c++", "sql"]);
  });

  it("tracks preferred and ambiguous mentions without turning them into required gaps", () => {
    const qualification = extractQualifications(
      "Required: Python. Preferred: Docker or Kubernetes. Experience with Terraform is helpful.",
    );
    expect(qualification.requiredGroups).toEqual([["python"]]);
    expect(qualification.preferredGroups).toEqual([["docker", "kubernetes"]]);
    expect(qualification.ambiguousGroups).toEqual([["terraform"]]);
    const result = scoreFit({
      title: "Software Engineer", description: "Required: Python. Preferred: Docker or Kubernetes. Experience with Terraform is helpful.",
      resume: "Python", resumeSkills: ["python"], targets: ["Software Engineer"],
      seniority: "entry", workplace: "remote", nearby: false,
    });
    expect(result.gaps).toEqual([]);
    expect(result.uncertainties).toContain("Requirement status is unclear for: terraform");
  });

  it("recognizes CI/CD requirements", () => {
    expect(extractSkills("CI/CD, CI & CD, CICD")).toEqual(["ci/cd"]);
    expect(extractQualifications("Must have CI/CD experience").requiredGroups).toEqual([["ci/cd"]]);
  });

  it("keeps generic titles eligible while downgrading explicit senior titles for an entry preference", () => {
    const score = (title: string) => scoreFit({
      title, description: "Python, React and SQL.", resume: "Python, React and SQL.",
      resumeSkills: ["python", "react", "sql"], targets: ["Software Engineer"],
      seniority: "entry", workplace: "remote", nearby: false,
    });
    expect(score("Software Engineer").recommendation).not.toBe("skip");
    expect(score("Staff Software Engineer").recommendation).toBe("skip");
    expect(score("Staff Software Engineer").fitScore).toBeLessThan(43);
  });

  it("recognizes explicit seniority markers without interpreting unrelated lead wording as a level", () => {
    for (const title of ["Senior Full Stack Java Developer", "Sr. Java / Python Developer", "Staff Software Engineer", "Principal Engineer", "Lead Java / Python Developer", "Engineering Team Lead"]) {
      expect(titleSeniority(title), title).toBe("senior");
      expect(isSeniorityIncompatible(title, "entry")).toBe(true);
      expect(isSeniorityIncompatible(title, "mid")).toBe(true);
    }
    expect(titleSeniority("Lead Generation Specialist")).toBeNull();
    expect(titleSeniority("Staffing Coordinator")).toBeNull();
    expect(titleSeniority("Software Engineer")).toBeNull();
    expect(titleSeniority("Associate Software Engineer")).toBe("entry");
    expect(titleSeniority("Graduate Software Engineer")).toBe("entry");
    expect(titleSeniority("New Grad Software Engineer")).toBe("entry");
    expect(titleSeniority("Entry-Level Software Engineer")).toBe("entry");
    expect(titleSeniority("Software Engineer I")).toBeNull();
    expect(hasUnmappedEmployerLevel("Software Engineer I")).toBe(true);
    expect(titleSeniority("Software Engineer II")).toBeNull();
    expect(titleSeniority("Software Engineer 4")).toBeNull();
    expect(hasUnmappedEmployerLevel("Software Engineer, Level 4")).toBe(true);
    expect(hasUnmappedEmployerLevel("Software Engineer III")).toBe(true);
    expect(isSeniorityIncompatible("Senior Software Engineer", "senior")).toBe(false);
  });

  it("provides bounded alternate retrieval terms for the selected experience level", () => {
    expect(senioritySearchKeywords("entry", "Software Engineer")).toBe("Software Engineer junior associate graduate intern entry-level entry");
    expect(senioritySearchKeywords("mid", "Software Engineer")).toBe("Software Engineer mid-level intermediate");
    expect(senioritySearchKeywords("senior", "Software Engineer")).toBe("Software Engineer senior staff principal lead");
    expect(senioritySearchKeywords(null, "Software Engineer")).toBeUndefined();
  });

  it("separates mandatory, preferred, and ambiguous minimum experience statements", () => {
    expect(extractExperienceRequirements(
      "Requirements:\nMinimum of five years of professional experience.\nPreferred: 3 years of relevant experience.",
    )).toMatchObject({ requiredYears: 5, preferredYears: 3, ambiguousYears: null });
    expect(extractExperienceRequirements("5 years of engineering experience."))
      .toMatchObject({ requiredYears: null, preferredYears: null, ambiguousYears: 5 });
    expect(extractExperienceRequirements("Required: 4 years of professional experience."))
      .toMatchObject({ requiredYears: 4, preferredYears: null, ambiguousYears: null });
    expect(extractExperienceRequirements("Minimum 5 years in production software roles required."))
      .toMatchObject({ requiredYears: 5, preferredYears: null, ambiguousYears: null });
    expect(extractExperienceRequirements("At least 4 years of experience required; 2 years preferred."))
      .toMatchObject({ requiredYears: 4, preferredYears: 2, ambiguousYears: null });
  });

  it("only treats explicit candidate engineering experience statements as known years", () => {
    expect(extractExplicitProfessionalYears("1 year of professional software engineering experience")).toBe(1);
    expect(extractExplicitProfessionalYears("Zero years of professional engineering experience")).toBe(0);
    expect(extractExplicitProfessionalYears("Laboratory assistant, 2019–2022. Salary: $5,000 per month.")).toBeNull();
  });

  it("does not recommend applying from an incomplete job-description excerpt", () => {
    const result = scoreFit({
      title: "Software Engineer", description: "Python, React and SQL.", resume: "Python, React and SQL.",
      resumeSkills: ["python", "react", "sql"], targets: ["Software Engineer"],
      seniority: "entry", workplace: "remote", nearby: false, descriptionIncomplete: true,
    });
    expect(result.recommendation).toBe("maybe");
    expect(result.fitScore).toBeLessThanOrEqual(72);
    expect(result.uncertainties).toContain("Adzuna returned a job-description excerpt; additional qualifications may not be shown");
  });

  it("avoids high fit scores when a generic listing omits requirements", () => {
    const result = scoreFit({
      title: "Software Engineer", description: "Build tools.", resume: "I am a software engineer.",
      resumeSkills: [], targets: ["Software Engineer"], seniority: null, workplace: "remote", nearby: false,
    });
    expect(result.fitScore).toBeLessThan(60);
    expect(result.reasons).not.toContain("Relevant engineering background");
    expect(result.uncertainties).toContain("Required technical skills could not be identified from the listing");
  });

  it("reports every existing score term and cap without changing the score arithmetic", () => {
    const result = scoreFit({
      title: "Machine Learning Engineer",
      description: "Minimum requirements: Python, API development, and machine learning model evaluation.",
      resume: "Python; evaluated machine learning models using held-out data and reported AUC.",
      resumeSkills: extractSkills("Python; evaluated machine learning models using held-out data and reported AUC."),
      targets: ["Machine Learning Engineer"], seniority: "entry", workplace: "remote", nearby: false,
    });
    const breakdown = result.scoringBreakdown;
    const componentSum = Object.values(breakdown.components).reduce((sum, component) => sum + component.points, 0);

    expect(breakdown.rawScore).toBe(componentSum);
    expect(breakdown.cappedScore).toBe(result.fitScore);
    expect(breakdown.scoreCap).toMatchObject({ value: 55, applied: true, pointsRemoved: breakdown.rawScore - 55 });
    expect(breakdown.components.mandatoryCoverage).toMatchObject({ matchedGroups: 3, totalGroups: 4 });
    expect(breakdown.evidence.strongest).toEqual(expect.arrayContaining([
      expect.objectContaining({ qualification: "machine learning model evaluation and validation", source: "resume" }),
    ]));
    expect(breakdown.finalAdjustedScore).toBe(result.fitScore);
    expect(breakdown.recommendation).toBe(result.recommendation);
  });

  it("identifies hybrid roles and explicit onsite restrictions separately from remote roles", () => {
    expect(workplaceFor("Software Engineer", "Austin", "Hybrid schedule with remote flexibility.")).toBe("hybrid");
    expect(workplaceFor("Software Engineer", "Austin", "Remote work is not available.")).toBe("onsite");
    expect(workplaceFor("Software Engineer", "Austin", "This is a remote role.")).toBe("remote");
  });
});
