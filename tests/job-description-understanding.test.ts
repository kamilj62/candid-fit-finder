// @vitest-environment node

import { describe, expect, it } from "vitest";
import { analyzeJobDescription, analyzeWorkplace, extractEngineeringCapabilities, extractExperienceRequirements, extractExplicitExperienceYears, extractQualifications, extractSkills } from "../supabase/functions/search-jobs/fit";
import { applySearchRankingPolicy, type SearchPolicyListing } from "../supabase/functions/search-jobs/policy";
import { htmlToPlainText } from "../supabase/functions/search-jobs/providers/jobicy";

const candidate = {
  resume: "Python, React, JavaScript, SQL. Built independent AI projects and applications with APIs, automated tests, evaluation, and cloud deployment. Published versioned REST endpoints with request validation. One year of professional software engineering experience.",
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
      generalStatements: expect.arrayContaining(["We build tools."]),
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
    expect(result.notRecommended[0].uncertainties.join(" ")).toContain("Provider workplace metadata conflicts");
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
    const result = applySearchRankingPolicy([listing("synthetic-intern", "Essentials to Succeed:\nProgramming fundamentals, independent projects, applied AI, API development and testing.\nBonus Points:\nAgent development and evaluation.\nTechnologies You'll Touch:\nTypeScript, Node.js, Postgres, Kafka, Kubernetes, GitLab, Datadog, Claude Code and MCP.")], candidate);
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
    expect(result.notRecommended[0].uncertainties.join(" ")).toContain("not treated as remote-eligible");
  });

  it("does not treat hybrid cloud technology as a workplace statement", () => {
    expect(analyzeWorkplace("Experience with hybrid cloud deployment is helpful.", "remote")).toMatchObject({ conflict: false, descriptionWorkplace: "unknown" });
  });

  it("classifies inline and standalone experience requirement headings without converting unknown duration into insufficiency", () => {
    const phrases = [
      "Experience Requirements: Five (5) years of experience in the position offered or a related occupation.",
      "Must Have Experience With The Following:\nFive (5) years of experience in the position offered or a related occupation.",
      "Required Professional Experience:\n5 to 7+ years of software engineering experience.",
    ];
    const results = phrases.map(extractExperienceRequirements);
    expect(results[0]).toMatchObject({ requiredYears: 5, ambiguousYears: null });
    expect(results[1]).toMatchObject({ requiredYears: 5, ambiguousYears: null });
    expect(results[2].records).toEqual([expect.objectContaining({ years: 5, maximumYears: 7, plus: true, section: "required", scope: "professional" })]);

    const noKnownYears = { ...candidate, resume: "React, Vue, Python, and projects.", resumeSkills: ["react", "vue", "python"] };
    const policy = applySearchRankingPolicy([listing("phase-a-tubi-years", phrases[1], "remote")], { ...noKnownYears, searchMode: "remote" });
    expect(policy.reviewRequired[0]).toMatchObject({
      recommendation: "maybe",
      experienceAssessment: { requiredYears: 5, candidateYears: null, status: "candidate_years_unknown" },
    });
    expect(policy.reviewRequired[0].uncertainties.join(" ")).toContain("does not explicitly establish a comparable duration");
  });

  it("removes remote credit for conflicting workplace metadata and only counts independently verified nearby eligibility", () => {
    const role = "Remote role. Hybrid work is permitted pursuant to company policy. Required: Python.";
    const remoteOnly = applySearchRankingPolicy([listing("phase-a-remote-conflict", role, "remote")], { ...candidate, searchMode: "remote" });
    const remoteResult = remoteOnly.notRecommended[0];
    expect(remoteResult.recommendation).toBe("skip");
    expect(remoteResult.reasons).not.toContain("Listing indicates remote work");
    expect(remoteResult.uncertainties.filter((item) => item.includes("workplace metadata conflicts"))).toHaveLength(1);
    expect(remoteResult.workplaceAssessment.remoteEligibility).toBe("unverified");

    const nearby = applySearchRankingPolicy([{ ...listing("phase-a-nearby-conflict", role, "remote"), locationDistanceStatus: "verified" }], { ...candidate, searchMode: "both", nearby: true });
    const nearbyResult = nearby.reviewRequired[0] ?? nearby.notRecommended[0];
    expect(nearbyResult.workplaceAssessment.nearbyEligibility).toBe("verified");
    expect(nearbyResult.reasons).toContain("Listing matches the requested nearby area");
    expect(nearbyResult.reasons).not.toContain("Listing indicates remote work");

    const unknownDistance = applySearchRankingPolicy([listing("phase-a-unknown-conflict", role, "remote")], { ...candidate, searchMode: "both", nearby: true });
    const unknownResult = unknownDistance.reviewRequired[0] ?? unknownDistance.notRecommended[0];
    expect(unknownResult.workplaceAssessment.nearbyEligibility).toBe("unknown");
    expect(unknownResult.reasons).not.toContain("Listing matches the requested nearby area");
  });

  it("keeps illustrative examples and encountered technologies out of mandatory and generic match credit", () => {
    const description = "Essentials to Succeed:\nApplied AI experience using illustrative technologies such as LLMs and APIs.\nBonus Points:\nExperience developing agent workflows and model evaluations.\nTechnologies You'll Touch:\nReact, Kubernetes, Kafka.";
    const qualifications = extractQualifications(description);
    const capabilities = extractEngineeringCapabilities("Built a small AI tool with React and Ollama.", description);
    expect(qualifications.requiredGroups.flat()).not.toContain("llm");
    expect(qualifications.ambiguousGroups.flat()).not.toContain("llm");
    expect(qualifications.illustrativeStatements).toHaveLength(1);
    expect(capabilities.required.map((item) => item.id)).not.toContain("api_development");
    expect(capabilities.required.map((item) => item.id)).not.toContain("applied_ai");
    expect(capabilities.bonus.map((item) => item.id)).toEqual(expect.arrayContaining(["agent_development", "evaluation"]));
    expect(capabilities.required.map((item) => item.id)).not.toContain("agent_development");

    const fit = applySearchRankingPolicy([listing("phase-a-context-only", "Technologies You'll Touch:\nReact and Kubernetes.")], {
      ...candidate,
      resume: "React and Kubernetes experience.",
      resumeSkills: ["react", "kubernetes"],
    });
    const assessed = fit.reviewRequired[0] ?? fit.notRecommended[0];
    expect(assessed.technologyContext).toEqual(expect.arrayContaining(["react", "kubernetes"]));
    expect(assessed.reasons.some((reason) => reason.includes("Résumé mentions"))).toBe(false);

    const bonusCandidate = "Built an agent workflow and ran model evaluations.";
    const bonusFit = applySearchRankingPolicy([listing("phase-a-real-bonus", "Bonus Points:\nExperience with agent workflows and model evaluations.")], {
      ...candidate,
      resume: bonusCandidate,
      resumeSkills: [],
    });
    const bonusResult = bonusFit.reviewRequired[0] ?? bonusFit.primary[0] ?? bonusFit.notRecommended[0];
    expect(bonusResult.bonusCapabilityMatches).toEqual(expect.arrayContaining(["agent development and orchestration", "model or software evaluation"]));
    expect(bonusResult.capabilityEvidenceMissing).not.toContain("agent development and orchestration");
  });

  it("returns private source excerpts and separates candidate evidence from listing extraction completeness", () => {
    const resume = "Skills: Gemini, Ollama, Llama, LangChain.\nProjects:\n• Orchard Planner — Built a FastAPI service and deployed an AI application to AWS.\n• Academic Vision Lab — Developed a computer vision model for a class.";
    const description = "Minimum Qualifications:\nPython and API development required.\nPreferred Qualifications:\nReact.";
    const result = applySearchRankingPolicy([listing("phase-a-evidence", description)], {
      ...candidate,
      resume,
      resumeSkills: extractSkills(resume),
    });
    const assessed = result.reviewRequired[0] ?? result.notRecommended[0];
    expect(assessed.candidateSkillEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ skill: "gemini", evidence: expect.stringContaining("Gemini"), status: "supported" }),
      expect.objectContaining({ skill: "ollama", evidence: expect.stringContaining("Ollama"), status: "supported" }),
      expect.objectContaining({ skill: "llama", evidence: expect.stringContaining("Llama"), status: "supported" }),
    ]));
    expect(assessed.candidateCapabilityEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "api_development", evidence: expect.stringContaining("FastAPI") }),
      expect.objectContaining({ id: "project_development", evidence: expect.stringContaining("Built a FastAPI service") }),
      expect.objectContaining({ id: "deployment", evidence: expect.stringContaining("deployed") }),
    ]));
    expect(assessed.candidateCapabilityEvidence.map((item) => item.id)).not.toContain("independent_projects");
    expect(assessed).toMatchObject({
      requirementExtractionCompleteness: { status: "complete", descriptionComplete: true },
      candidateEvidenceCompleteness: { status: "assessed" },
    });
    expect(assessed.candidateEvidenceCompleteness.recognizedSkillCount).toBeGreaterThanOrEqual(4);
    expect(assessed.qualificationEvidenceAssessments).toEqual(expect.arrayContaining([
      expect.objectContaining({ qualification: "python", section: "required", status: "missing_evidence", candidateEvidence: [] }),
    ]));
    expect(assessed.gaps).not.toContain("Required skills are not evidenced in the résumé: python");
    expect(assessed.uncertainties.join(" ")).toContain("Required skills are not evidenced in the résumé: python");

    const excerpt = applySearchRankingPolicy([{ ...listing("phase-a-incomplete-listing", "Required: Python.", "remote"), descriptionIncomplete: true }], {
      ...candidate,
      resume,
      resumeSkills: extractSkills(resume),
    });
    const excerptResult = excerpt.reviewRequired[0] ?? excerpt.notRecommended[0];
    expect(excerptResult.requirementExtractionCompleteness).toMatchObject({ status: "partial", descriptionComplete: false });
    expect(excerptResult.candidateEvidenceCompleteness.status).toBe("assessed");
  });

  it("does not call a clearly extracted mandatory technology list unresolved during completeness analysis", () => {
    const result = applySearchRankingPolicy([listing("phase-a-complete-required-list", "Minimum Qualifications:\nPython and React.")], candidate);
    const assessed = result.primary[0];
    expect(assessed.requirementExtractionCompleteness).toMatchObject({
      status: "complete",
      mandatorySignals: 1,
      unresolvedMandatoryStatements: 0,
      unresolvedSignals: 0,
    });
  });

  it("keeps explicit skill negatives as confirmed gaps and ordinary omissions as missing evidence", () => {
    const resume = "No experience with Kubernetes. Projects.";
    const result = applySearchRankingPolicy([listing("phase-a-explicit-gap", "Minimum Qualifications:\nKubernetes and Python.")], {
      ...candidate,
      resume,
      resumeSkills: extractSkills(resume),
    });
    const assessed = result.reviewRequired[0] ?? result.notRecommended[0];
    expect(assessed.qualificationEvidenceAssessments).toEqual(expect.arrayContaining([
      expect.objectContaining({ qualification: "kubernetes", status: "confirmed_gap" }),
      expect.objectContaining({ qualification: "python", status: "missing_evidence" }),
    ]));
    expect(assessed.gaps.join(" ")).toContain("kubernetes");
    expect(assessed.uncertainties.join(" ")).toContain("python");
  });

  it("holdout: keeps a paraphrased Modern Treasury role in review when the candidate duration is unknown", () => {
    const description = "Minimum experience: At least two years working as a professional software engineer.\nPreferred background: Ruby on Rails, React, PostgreSQL, and financial software.\nCandidates may work remotely from California.";
    const noKnownYears = { ...candidate, resume: "Python, React, and portfolio projects.", resumeSkills: ["python", "react"] };
    const result = applySearchRankingPolicy([listing("holdout-treasury-plain", description)], noKnownYears);
    expect(result.reviewRequired[0].experienceAssessment).toMatchObject({ requiredYears: 2, candidateYears: null, status: "candidate_years_unknown" });
    expect(result.reviewRequired[0].preferredSkills).toEqual(expect.arrayContaining(["react", "postgres"]));
  });

  it("holdout: recognizes a paraphrased ShopBack-style bonus section without promoting bonus capabilities to required", () => {
    const description = "What helps you succeed:\nProgramming fundamentals and applied AI projects are required.\nExtra credit:\nAgentic workflows, model evals, product usage, and shipping to cloud.\nYour stack:\nTypeScript, Node.js, Postgres, Kafka, Kubernetes.";
    const capabilities = extractEngineeringCapabilities("Built a multi-agent workflow and deployed a project application to AWS.", description);
    expect(capabilities.required.map((item) => item.id)).toContain("applied_ai");
    expect(capabilities.required.map((item) => item.id)).not.toContain("agent_development");
    expect(capabilities.bonus.map((item) => item.id)).toEqual(expect.arrayContaining(["agent_development", "evaluation", "deployment"]));
    expect(extractQualifications(description).technologyContextGroups.flat()).toContain("kubernetes");
  });

  it("holdout: recognizes a paraphrased Reddit-style alternative language list and preferred ML qualifications", () => {
    const description = "Required background:\nThree to five years of production machine learning work. Professional experience with Python, Java, Go, or a comparable language. Framework examples include PyTorch and TensorFlow.\nNice to have:\nRanking systems, distributed computing, LLMs, retrieval augmented generation, agents, and graduate study.";
    const qualifications = extractQualifications(description);
    expect(extractExperienceRequirements(description).records[0]).toMatchObject({ years: 3, maximumYears: 5, section: "required", scope: "production" });
    expect(qualifications.requiredGroups).toContainEqual(["python", "java", "go"]);
    expect(qualifications.requiredGroups.flat()).not.toContain("pytorch");
    expect(qualifications.requiredGroups.flat()).not.toContain("tensorflow");
    expect(qualifications.preferredGroups.flat()).toEqual(expect.arrayContaining(["llm", "rag"]));
  });

  it("holdout: accepts evidenced API implementations and rejects bare framework mentions", () => {
    expect(extractEngineeringCapabilities("FastAPI, Flask, and Django REST Framework.", "").candidate.map((item) => item.id)).not.toContain("api_development");
    expect(extractEngineeringCapabilities("Not yet developed a multi-agent workflow or built a FastAPI service. No independent projects.", "").candidate.map((item) => item.id)).not.toEqual(expect.arrayContaining(["api_development", "agent_development", "independent_projects"]));
    const evidence = extractEngineeringCapabilities("Built a FastAPI service and implemented Django REST Framework endpoints.", "").candidateEvidence;
    expect(evidence.filter((item) => item.id === "api_development").map((item) => item.evidence).join(" ")).toContain("FastAPI");
  });

  it("holdout: does not infer independent projects or real users from academic or deployed-project evidence", () => {
    const academic = "Academic Projects:\nDeveloped a computer vision model for a course.\nProjects:\nDeployed a planning application to a cloud host.";
    const capabilities = extractEngineeringCapabilities(academic, "");
    expect(capabilities.candidate.map((item) => item.id)).toContain("project_development");
    expect(capabilities.candidate.map((item) => item.id)).not.toContain("independent_projects");
    expect(capabilities.candidate.map((item) => item.id)).not.toContain("real_user_delivery");
  });
});
