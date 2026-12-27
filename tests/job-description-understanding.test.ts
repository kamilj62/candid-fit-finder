// @vitest-environment node

import { describe, expect, it } from "vitest";
import { analyzeJobDescription, analyzeWorkplace, extractExperienceRequirements, extractExplicitExperienceYears, extractQualifications, extractSkills } from "../supabase/functions/search-jobs/fit";
import { applySearchRankingPolicy, type SearchPolicyListing } from "../supabase/functions/search-jobs/policy";
import { htmlToPlainText } from "../supabase/functions/search-jobs/providers/jobicy";

const candidate = {
  resume: "Python, React, JavaScript, SQL. Built independent AI projects and applications with APIs, automated tests, evaluation, and cloud deployment. One year of professional software engineering experience.",
  resumeSkills: extractSkills("Python, React, JavaScript, SQL. Built independent AI projects and applications with APIs, automated tests, evaluation, and cloud deployment."),
  targets: ["Software Engineer", "Machine Learning Engineer", "Python Developer"],
  seniority: "entry" as const,
  nearby: true,
  searchMode: "remote" as const,
};

function listing(externalId: string, description: string, workplace: SearchPolicyListing["workplace"] = "remote"): SearchPolicyListing {
  return { externalId, title: "Software Engineer", description, descriptionIncomplete: false, workplace, queryTitle: "Software Engineer" };
}

describe("section-aware requirement understanding (synthetic development cases)", () => {
  it("preserves Jobicy headings, paragraphs, and list-item boundaries", () => {
    const text = htmlToPlainText("<h2>Minimum Requirements</h2><p>Must have Python.</p><ul><li>React</li><li>REST APIs</li></ul><h3>Preferred Qualifications</h3><p>Postgres.</p>");
    expect(text).toMatch(/Minimum Requirements\n+Must have Python\./);
    expect(text).toMatch(/• React\n+• REST APIs/);
    expect(text).toMatch(/Preferred Qualifications\n+Postgres\./);
  });

  it("classifies mandatory, preferred, bonus, responsibility, technology-context and general statements", () => {
    const analysis = analyzeJobDescription("Company Overview\nWe build tools.\nMinimum Requirements:\nPython required.\nPreferred Qualifications:\nReact desired.\nBonus Points:\nAgent evaluation.\nWhat You'll Do:\nShip product features.\nTechnologies You'll Touch:\nKafka and Kubernetes.");
    expect(analysis).toMatchObject({
      mandatoryStatements: ["Python required."],
      preferredStatements: ["React desired."],
      bonusStatements: ["Agent evaluation."],
      responsibilityStatements: ["Ship product features."],
      technologyContextStatements: ["Kafka and Kubernetes."],
      generalStatements: expect.arrayContaining(["Company Overview", "We build tools."]),
    });
  });

  it("recognizes written parenthetical years and separates required from preferred experience", () => {
    const result = extractExperienceRequirements("MINIMUM REQUIREMENTS\nFive (5) years of experience in the position offered or related occupation.\nPREFERRED QUALIFICATIONS\n2+ years of Ruby experience.\nBONUS POINTS\nThree years of independent project experience.");
    expect(result).toMatchObject({ requiredYears: 5, preferredYears: 2, bonusYears: 3 });
    expect(result.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ years: 5, maximumYears: null, plus: false, section: "required", scope: "professional" }),
      expect.objectContaining({ years: 2, maximumYears: null, plus: true, section: "preferred" }),
      expect.objectContaining({ years: 3, section: "bonus", scope: "independent_project" }),
    ]));
  });

  it("does not turn technology context or illustrative examples into mandatory qualifications", () => {
    const result = extractQualifications("Basic Qualifications:\nPython or Java. Frameworks such as PyTorch and TensorFlow are examples.\nTechnologies You'll Touch:\nTypeScript, Node.js, Postgres, Kafka, Kubernetes.");
    expect(result.requiredGroups).toEqual([["python", "java"]]);
    expect(result.requiredGroups.flat()).not.toContain("pytorch");
    expect(result.requiredGroups.flat()).not.toContain("tensorflow");
    expect(result.requiredGroups.flat()).not.toContain("kubernetes");
    expect(result.technologyContextGroups.flat()).toEqual(expect.arrayContaining(["typescript", "node.js", "postgres", "kubernetes"]));
  });

  it("keeps internship bonus technologies and requirements separate from technologies candidates will encounter", () => {
    const result = extractQualifications("Essentials to Succeed:\nProgramming fundamentals, independent projects, applied AI, APIs and testing.\nBonus Points:\nAgent evaluations and real users.\nTechnologies You'll Touch:\nTypeScript, Node.js, Postgres, Kafka, Kubernetes.");
    expect(result.mandatoryStatements.length).toBeGreaterThan(0);
    expect(result.bonusStatements).toEqual(["Agent evaluations and real users."]);
    expect(result.requiredGroups.flat()).not.toContain("kubernetes");
    expect(result.bonusGroups.flat()).not.toContain("kubernetes");
  });

  it("separates a five-year entry-level conflict and provider-versus-description workplace conflict", () => {
    const result = applySearchRankingPolicy([listing("synthetic-hybrid-five", "The role may be hybrid pursuant to company policy.\nMinimum Requirements:\nFive (5) years of experience in the position offered or a related occupation.\nMust have experience with React, Vue.js, JavaScript, HTML, CSS, REST APIs, Git, and scalable web applications.")], candidate);
    expect(result.notRecommended).toHaveLength(1);
    expect(result.notRecommended[0]).toMatchObject({ recommendation: "skip", experienceAssessment: { requiredYears: 5, status: "insufficient" }, workplaceAssessment: { conflict: true } });
    expect(result.notRecommended[0].gaps.join(" ")).toContain("the résumé explicitly states 1 years");
    expect(result.notRecommended[0].uncertainties.join(" ")).toContain("Provider remote metadata conflicts");
  });

  it("keeps two-year mandatory experience and preferred skills distinct when candidate duration is unknown", () => {
    const noKnownProfessionalDuration = { ...candidate, resume: "Python, React, SQL, and independent projects.", resumeSkills: ["python", "react", "sql"] };
    const result = applySearchRankingPolicy([listing("synthetic-two-year", "MINIMUM REQUIREMENTS:\n2+ years of professional software engineering experience.\nPREFERRED REQUIREMENTS:\nRuby on Rails, React, Postgres, and financial software experience. Remote candidates in California are eligible.")], noKnownProfessionalDuration);
    expect(result.reviewRequired).toHaveLength(1);
    expect(result.reviewRequired[0].experienceAssessment).toMatchObject({ requiredYears: 2, candidateYears: null, status: "candidate_years_unknown" });
    expect(result.reviewRequired[0].requiredSkills).toEqual([]);
    expect(result.reviewRequired[0].preferredSkills).toContain("react");
  });

  it("labels unmentioned mandatory qualifications as missing evidence, not confirmed candidate failures", () => {
    const result = applySearchRankingPolicy([listing("synthetic-unknown-skill", "Minimum Qualifications:\nAWS and Kubernetes experience required.")], candidate);
    const assessed = result.primary[0] ?? result.notRecommended[0];
    expect(assessed.gaps).toEqual([]);
    expect(assessed.uncertainties.join(" ")).toContain("Required skills are not evidenced in the résumé: aws, kubernetes");
  });

  it("treats role technologies as context and recognizes project, agent, evaluation, testing, deployment, and delivery evidence", () => {
    const result = applySearchRankingPolicy([listing("synthetic-intern", "Essentials to Succeed:\nProgramming fundamentals, independent projects, applied AI, APIs and testing.\nBonus Points:\nAgent development and evaluation.\nTechnologies You'll Touch:\nTypeScript, Node.js, Postgres, Kafka, Kubernetes, GitLab, Datadog, Claude Code and MCP.")], candidate);
    expect(result.primary).toHaveLength(1);
    expect(result.primary[0].technologyContext).toEqual(expect.arrayContaining(["typescript", "node.js", "postgres", "kubernetes"]));
    expect(result.primary[0].gaps.join(" ")).not.toContain("kubernetes");
    expect(result.primary[0].capabilityMatches).toEqual(expect.arrayContaining(["independent software projects", "applied AI or machine learning", "API development", "software testing"]));
  });

  it("parses a production ML range, alternatives, examples, and preferred qualifications without cumulative false gaps", () => {
    const result = extractExperienceRequirements("Basic Qualifications:\n3–5+ years of production machine learning experience.\nPreferred Qualifications:\nRecommendation systems, distributed systems, LLM techniques, RAG, agentic systems, and an advanced degree.");
    expect(result).toMatchObject({ requiredYears: 3, records: [expect.objectContaining({ years: 3, maximumYears: 5, plus: true, scope: "production", section: "required" })] });
    const qualifications = extractQualifications("Basic Qualifications:\n3–5+ years of production ML experience. Python, Java, Go, or a similar language. PyTorch and TensorFlow are example frameworks.\nPreferred Qualifications:\nRAG, agents, and distributed systems.");
    expect(qualifications.requiredGroups).toContainEqual(["python", "java", "go"]);
    expect(qualifications.requiredGroups.flat()).not.toContain("pytorch");
    expect(qualifications.requiredGroups.flat()).not.toContain("tensorflow");
    expect(qualifications.preferredGroups.flat()).toContain("rag");
  });
});

describe("section-aware requirement understanding (independent holdout cases)", () => {
  it("keeps academic, independent-project and professional experience scopes distinct", () => {
    const result = extractExperienceRequirements("Required Experience:\nOne year of academic research experience.\nPreferred:\nTwo years of independent project experience.\nMinimum Qualifications:\n3 years of commercial software engineering experience.");
    expect(result.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ years: 1, scope: "academic" }),
      expect.objectContaining({ years: 2, scope: "independent_project", section: "preferred" }),
      expect.objectContaining({ years: 3, scope: "professional", section: "required" }),
    ]));
  });

  it("does not count professional or project duration as production experience", () => {
    expect(extractExplicitExperienceYears("One year of professional software engineering experience. Four years of independent project experience.", "production")).toBeNull();
    const result = applySearchRankingPolicy([listing("holdout-production-scope", "Minimum Qualifications:\n3+ years of production machine learning experience.\nRequired: Python and React.")], {
      ...candidate,
      seniority: "mid",
      resume: "1 year of professional software engineering experience. Four years of independent project experience. Python and React.",
      resumeSkills: ["python", "react"],
    });
    expect(result.reviewRequired[0]).toMatchObject({ experienceAssessment: { requiredYears: 3, candidateYears: 1, candidateProductionYears: null, status: "candidate_years_unknown" } });
    expect(result.reviewRequired[0].gaps.join(" ")).not.toContain("production experience");
  });

  it("does not treat responsibility or bonus sections as mandatory skills", () => {
    const result = extractQualifications("What You'll Do:\nUse Python and build products.\nBonus Points:\nKubernetes.\nMinimum Qualifications:\nOne of Java or Python.");
    expect(result.requiredGroups).toEqual([["java", "python"]]);
    expect(result.bonusGroups).toEqual([["kubernetes"]]);
  });

  it("does not interpret provider hybrid and remote statements as confirmed remote eligibility", () => {
    const result = applySearchRankingPolicy([listing("holdout-workplace", "The position is office-based, with remote work permitted only by exception.")], candidate);
    expect(result.notRecommended[0].workplaceAssessment).toMatchObject({ conflict: true });
    expect(result.notRecommended[0].uncertainties.join(" ")).toContain("remote eligibility is unverified");
  });

  it("does not treat hybrid cloud technology as a workplace statement", () => {
    expect(analyzeWorkplace("Experience with hybrid cloud deployment is helpful.", "remote")).toMatchObject({ conflict: false, descriptionWorkplace: "unknown" });
  });
});
