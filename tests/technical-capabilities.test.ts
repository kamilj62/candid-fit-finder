import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractEngineeringCapabilities, extractQualifications, extractSkills, scoreFit } from "../supabase/functions/search-jobs/fit";
import { capabilityFromProfileLabel, capabilitySupports } from "../supabase/functions/search-jobs/capability-ontology";
import { emptyCandidateProfile, extractProfileEvidence } from "../supabase/functions/search-jobs/profile-evidence";

type CapabilityCase = {
  id: string;
  capability: string;
  candidateText: string;
  jobText: string;
  expectedSupported: boolean;
  expectedJobSection: "required" | "preferred" | "bonus" | "none";
};
function fixture(path: string) {
  return JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8")).cases as CapabilityCase[];
}
function findCapabilityCase(item: CapabilityCase) {
  const result = extractEngineeringCapabilities(item.candidateText, item.jobText);
  const alias = item.capability === "automated_testing" ? "testing" : item.capability;
  const supported = result.candidateEvidence.some((evidence) => evidence.id === alias);
  const section = result.required.some((evidence) => evidence.id === alias) ? "required"
    : result.preferred.some((evidence) => evidence.id === alias) ? "preferred"
    : result.bonus.some((evidence) => evidence.id === alias) ? "bonus" : "none";
  return { result, supported, section };
}

describe("evidence-based capability taxonomy", () => {
  const primary = fixture("../scripts/fixtures/technical-capability-benchmark.json");
  const regression = fixture("../scripts/fixtures/technical-capability-regressions.json");

  it("matches every expected capability and listing section in the frozen development/holdout corpus", () => {
    expect(primary).toHaveLength(124);
    for (const item of primary) {
      const actual = findCapabilityCase(item);
      expect(actual.supported, `${item.id}: candidate evidence`).toBe(item.expectedSupported);
      expect(actual.section, `${item.id}: listing requirement section`).toBe(item.expectedJobSection);
    }
  });

  it("passes supplemental controls for alternatives, negation, context, and long descriptions", () => {
    for (const item of regression) {
      const actual = findCapabilityCase(item);
      expect(actual.supported, `${item.id}: candidate evidence`).toBe(item.expectedSupported);
      expect(actual.section, `${item.id}: listing requirement section`).toBe(item.expectedJobSection);
    }
  });

  it("does not conflate coding assistant use, LLM API integration, model training, RAG, or deep learning", () => {
    const codingAgent = extractEngineeringCapabilities("Used Codex and Claude Code to autocomplete code and review diffs.", "");
    expect(codingAgent.candidateEvidence.map((item) => item.id)).not.toContain("agent_development");

    const modelMention = extractEngineeringCapabilities("Used Llama for a one-off answer; did not build an application or train a model.", "");
    expect(modelMention.candidateEvidence.map((item) => item.id)).not.toContain("applied_ai");
    expect(modelMention.candidateEvidence.map((item) => item.id)).not.toContain("model_training");

    const llmApi = extractEngineeringCapabilities("Integrated an LLM API into an application and validated structured responses.", "");
    expect(llmApi.candidateEvidence.map((item) => item.id)).toContain("llm_integration");
    expect(llmApi.candidateEvidence.map((item) => item.id)).toContain("api_integration");
    expect(llmApi.candidateEvidence.map((item) => item.id)).not.toContain("model_training");

    const classical = extractEngineeringCapabilities("Trained an XGBoost classifier and evaluated held-out predictions.", "");
    expect(classical.candidateEvidence.map((item) => item.id)).toContain("classical_ml_development");
    expect(classical.candidateEvidence.map((item) => item.id)).toContain("model_training");
    expect(classical.candidateEvidence.map((item) => item.id)).not.toContain("deep_learning_development");
    const trainingPeople = extractEngineeringCapabilities("Trained new staff to use XGBoost dashboards.", "");
    expect(trainingPeople.candidateEvidence.map((item) => item.id)).not.toContain("model_training");
    expect(trainingPeople.candidateEvidence.map((item) => item.id)).not.toContain("classical_ml_development");

    const vectorOnly = extractEngineeringCapabilities("Generated embeddings and queried a FAISS vector index for semantic neighbors.", "");
    expect(vectorOnly.candidateEvidence.map((item) => item.id)).toContain("embeddings_vector_search");
    expect(vectorOnly.candidateEvidence.map((item) => item.id)).not.toContain("rag");
  });

  it("separates calling an API from implementing API endpoints", () => {
    const consumed = extractEngineeringCapabilities("Built a web application that called a partner REST API.", "");
    expect(consumed.candidateEvidence.map((item) => item.id)).toContain("api_integration");
    expect(consumed.candidateEvidence.map((item) => item.id)).not.toContain("api_development");
    const built = extractEngineeringCapabilities("Published versioned REST endpoints with request validation.", "");
    expect(built.candidateEvidence.map((item) => item.id)).toContain("api_development");
  });

  it("requires candidate-attributed activity rather than noun-only descriptions of systems", () => {
    const notes = extractEngineeringCapabilities(
      "Course notes cover model evaluation and LLM integration. The agent dispatch workflow retries failed actions. A report lists an AUC score, but my role in its analysis is not stated.",
      "",
    );
    expect(notes.candidateEvidence.map((item) => item.id)).not.toContain("model_evaluation");
    expect(notes.candidateEvidence.map((item) => item.id)).not.toContain("llm_integration");
    expect(notes.candidateEvidence.map((item) => item.id)).not.toContain("agent_development");
  });

  it("recognizes RAG only when retrieval is connected to generation and does not confuse prototype deployment with production operations", () => {
    expect(extractEngineeringCapabilities("Built a retrieval pipeline that supplies selected passages as context to generated answers.", "").candidateEvidence.map((item) => item.id)).toContain("rag");
    expect(extractEngineeringCapabilities("Deployed a demo prototype to a cloud host for review.", "").candidateEvidence.map((item) => item.id)).not.toContain("production_operations");
  });

  it("recognizes demonstrated deployment of cloud workloads without treating monitoring alone as deployment", () => {
    const deployed = extractEngineeringCapabilities("Deployed and monitored cloud workloads and maintained service alerts.", "Cloud deployment is required.");
    expect(deployed.candidateEvidence.some((item) => item.id === "cloud_deployment")).toBe(true);

    const monitoringOnly = extractEngineeringCapabilities("Monitored cloud workloads and maintained service alerts.", "Cloud deployment is required.");
    expect(monitoringOnly.candidateEvidence.some((item) => item.id === "cloud_deployment")).toBe(false);
  });

  it("separates model evaluation from model development and ordinary endpoint testing", () => {
    const evaluationOnly = extractEngineeringCapabilities("Benchmarked XGBoost models on held-out predictions; model training was performed by another team.", "");
    expect(evaluationOnly.candidateEvidence.map((item) => item.id)).toContain("model_evaluation");
    expect(evaluationOnly.candidateEvidence.map((item) => item.id)).not.toContain("classical_ml_development");
    expect(extractEngineeringCapabilities("Tested model-serving endpoint latency and HTTP errors.", "").candidateEvidence.map((item) => item.id)).not.toContain("model_evaluation");
    expect(extractEngineeringCapabilities("Evaluated predictions from a pretrained neural network.", "").candidateEvidence.map((item) => item.id)).not.toContain("deep_learning_development");
  });

  it("keeps general agent orchestration separate from multi-agent orchestration in confirmed profile labels", () => {
    expect(capabilityFromProfileLabel("agent orchestration")).toBe("agent_development");
    expect(capabilityFromProfileLabel("multi-agent orchestration")).toBe("multi_agent_orchestration");
  });

  it("does not combine evidence from two résumé versions", () => {
    const softwareResume = "Software résumé: Built a React application and SQL persistence.";
    const aiResume = "AI résumé: Integrated an LLM API into an application and built an agent workflow.";
    const softwareResult = extractEngineeringCapabilities(softwareResume, "Minimum Qualifications:\nLLM integration is required.");
    const aiResult = extractEngineeringCapabilities(aiResume, "Minimum Qualifications:\nLLM integration is required.");
    expect(softwareResult.missingRequired).toHaveLength(1);
    expect(aiResult.missingRequired).toHaveLength(0);
    expect(softwareResult.candidateEvidence.some((item) => item.evidence.includes("AI résumé"))).toBe(false);
  });

  it("does not promote confirmed profile technology lists to implementation capabilities", () => {
    const profile = {
      ...emptyCandidateProfile(),
      employment: [{
        organization: "Synthetic employer", title: "Analyst", summary: "Prepared weekly reports.",
        technologies: ["FastAPI", "AWS", "Docker", "Pandas"], experienceType: "employee", start: "2024", end: "2025", confirmed: true,
      }],
      projects: [{
        name: "Synthetic class assignment", description: "Completed a guided exercise.",
        technologies: ["LangChain", "FAISS", "React"], capabilities: [], kind: "coursework" as const, confirmed: true,
      }],
    };
    const evidence = extractProfileEvidence(profile).capabilities;
    expect(evidence).toEqual([]);
  });

  it("uses only selected-résumé activity plus separately confirmed profile evidence", () => {
    const profile = {
      ...emptyCandidateProfile(),
      projects: [{
        name: "Synthetic confirmed project", description: "Implemented a bounded agent workflow and evaluated task success.",
        technologies: ["Python"], capabilities: [], kind: "independent" as const, confirmed: true,
      }],
    };
    const profileEvidence = extractProfileEvidence(profile);
    const selected = extractEngineeringCapabilities("Built a browser interface.", "Minimum Qualifications:\nAgent development is required.", profileEvidence.capabilities);
    const otherResume = extractEngineeringCapabilities("Built a browser interface.", "Minimum Qualifications:\nAgent development is required.");
    expect(selected.candidateEvidence).toContainEqual(expect.objectContaining({ id: "agent_development", source: "profile" }));
    expect(selected.missingRequired).toHaveLength(0);
    expect(otherResume.missingRequired).toHaveLength(1);
  });

  it("preserves mandatory OR alternatives, separate AND requirements, and unresolved mixed scope", () => {
    const alternative = extractEngineeringCapabilities("Built a REST API with validated endpoints.", "Minimum Qualifications:\nAPI integration or API development is required.");
    expect(alternative.requiredGroups).toHaveLength(1);
    expect(alternative.missingRequired).toHaveLength(0);

    const conjunction = extractEngineeringCapabilities("Built REST endpoints and wrote integration tests.", "Minimum Qualifications:\nAPI development and automated testing are required.");
    expect(conjunction.requiredGroups).toHaveLength(2);
    expect(conjunction.missingRequired).toHaveLength(0);

    const mixedScope = extractEngineeringCapabilities("Built a REST API and wrote tests.", "Minimum Qualifications:\nAPI development and testing or agent evaluation are required.");
    expect(mixedScope.requiredGroups).toHaveLength(1);
    expect(mixedScope.requiredGroups[0].unresolved).toBe(true);
    expect(mixedScope.missingRequired[0]?.label).toContain("Unresolved mandatory capability scope");

    const unclearAlternative = extractEngineeringCapabilities("Built an API.", "Minimum Qualifications:\nAPI development or equivalent technical experience is required.");
    expect(unclearAlternative.requiredGroups[0]?.unresolved).toBe(true);
    expect(unclearAlternative.missingRequired[0]?.label).toContain("unparsed equivalent pathway");
  });

  it("keeps unfamiliar mandatory technical architecture wording unresolved and prevents an automatic Apply", () => {
    const description = "Minimum Qualifications:\nPython is required. Experience designing resilient software architectures is required.";
    const capabilities = extractEngineeringCapabilities("Built a small application with Python.", description);
    expect(capabilities.unresolvedRequirements).toHaveLength(1);
    const result = scoreFit({
      title: "Software Engineer", description, resume: "Built a small application with Python.",
      resumeSkills: extractSkills("Built a small application with Python."), targets: ["Software Engineer"],
      seniority: "entry", workplace: "remote", nearby: false,
    });
    expect(result.uncertainties.join(" ")).toContain("could not be classified reliably");
    expect(result.recommendation).not.toBe("apply");
  });

  it("does not let a recognized tool hide a separate unclassified mandatory capability activity", () => {
    const description = "Minimum Qualifications:\nTensorFlow and experience optimizing model architecture for inference.";
    const capabilities = extractEngineeringCapabilities("TensorFlow and Python.", description);
    expect(capabilities.unresolvedRequirements).toHaveLength(1);
    const result = scoreFit({
      title: "Software Engineer", description, resume: "TensorFlow and Python.",
      resumeSkills: extractSkills("TensorFlow and Python."), targets: ["Software Engineer"],
      seniority: "entry", workplace: "remote", nearby: false,
    });
    expect(result.recommendation).not.toBe("apply");
  });

  it("does not count a parent and child capability twice in one mandatory assessment", () => {
    const result = extractEngineeringCapabilities("Trained and validated a classifier.", "Minimum Qualifications:\nApplied machine learning and model training are required.");
    expect(result.requiredGroups).toHaveLength(1);
    expect(result.requiredGroups[0].alternatives.map((item) => item.id)).toEqual(["model_training"]);
    expect(capabilitySupports("model_training", "applied_ai")).toBe(true);
    expect(capabilitySupports("applied_ai", "model_training")).toBe(false);

    const separateMandatoryArm = extractEngineeringCapabilities("Designed REST endpoints.", "Minimum Qualifications:\nApplied AI is required. Model training or API integration is also required.");
    expect(separateMandatoryArm.requiredGroups).toHaveLength(2);
    expect(separateMandatoryArm.missingRequired.map((item) => item.label)).toContain("applied AI or machine learning");
  });

  it("keeps preferred, bonus, responsibility, technology context, and negated statements out of mandatory requirements", () => {
    for (const description of [
      "Preferred Qualifications:\nAPI development is preferred.",
      "Bonus Points:\nAPI development is a bonus.",
      "Responsibilities:\nBuild APIs and write automated tests.",
      "Technology context:\nThe team uses React and Kubernetes.",
      "Minimum Qualifications:\nAPI development is not required.",
      "Minimum Qualifications:\nNo prior API development experience is required.",
    ]) {
      expect(extractEngineeringCapabilities("Built APIs and wrote tests.", description).required).toHaveLength(0);
    }
    expect(extractEngineeringCapabilities("Built APIs and wrote tests.", "Minimum Qualifications:\nRequired to have API development experience.").required.map((item) => item.id)).toContain("api_development");
    expect(extractEngineeringCapabilities("Built APIs and wrote tests.", "Minimum Qualifications:\nNot only API development but also testing is required.").requiredGroups).toHaveLength(2);
    const bonus = extractEngineeringCapabilities("Built an AI agent workflow and measured task success.", "Bonus Points:\nAI agent development and agent evaluation are a bonus.");
    expect(bonus.bonus.length).toBeGreaterThan(0);
    expect(bonus.required).toHaveLength(0);
  });

  it("keeps contrastive and mixed required/preferred capability clauses scoped", () => {
    const negativeFirst = extractEngineeringCapabilities(
      "Built a REST API.",
      "Minimum Qualifications: API development is not required, but automated testing is required.",
    );
    expect(negativeFirst.requiredGroups.map((group) => group.alternatives.map((item) => item.id))).toEqual([["testing"]]);

    const negativeSecond = extractEngineeringCapabilities(
      "Built a REST API.",
      "Minimum Qualifications: API development is required, but testing is not required.",
    );
    expect(negativeSecond.requiredGroups.map((group) => group.alternatives.map((item) => item.id))).toEqual([["api_development"]]);

    const mixed = extractEngineeringCapabilities(
      "Built an API and wrote test suites.",
      "Minimum Qualifications: API development is required and automated testing is preferred.",
    );
    expect(mixed.requiredGroups.map((group) => group.alternatives.map((item) => item.id))).toEqual([["api_development"]]);
    expect(mixed.preferredGroups.map((group) => group.alternatives.map((item) => item.id))).toEqual([["testing"]]);
  });

  it("keeps independently polarized requirements separate without splitting shared AND groups", () => {
    const scoped = extractEngineeringCapabilities(
      "Built a REST API and authored regression scenarios.",
      "Minimum Qualifications: API development is not required, and automated testing is required.",
    );
    expect(scoped.requiredGroups.map((group) => group.alternatives.map((item) => item.id))).toEqual([["testing"]]);

    const mixed = extractEngineeringCapabilities(
      "Built a REST API.",
      "Minimum Qualifications: API development is required and LLM integration is preferred.",
    );
    expect(mixed.requiredGroups.map((group) => group.alternatives.map((item) => item.id))).toEqual([["api_development"]]);

    const sharedAnd = extractEngineeringCapabilities(
      "Built REST endpoints and wrote regression scenarios.",
      "Minimum Qualifications: API development and automated testing are required.",
    );
    expect(sharedAnd.requiredGroups).toHaveLength(2);
    expect(sharedAnd.missingRequired).toHaveLength(0);
  });

  it("preserves distinct résumé and confirmed-profile provenance for one capability", () => {
    const result = extractEngineeringCapabilities(
      "Published versioned REST endpoints with request validation.",
      "Minimum Qualifications: API development is required.",
      [{ id: "api_development", label: "API development", evidence: "Confirmed profile project: built an API service.", source: "profile" }],
    );
    expect(result.candidateEvidence.filter((item) => item.id === "api_development").map((item) => item.source).sort())
      .toEqual(["profile", "resume"]);
  });

  it("keeps clear demonstrated controls eligible while unresolved capability requirements remain review-required", () => {
    const description = "Minimum Qualifications:\nPython, API development, and automated testing are required.\nWorkplace: fully remote.";
    const resume = "Built and published versioned REST endpoints. Wrote regression test cases for invalid input. Python.";
    const qualified = scoreFit({
      title: "Software Engineer", description, resume, resumeSkills: extractSkills(resume), targets: ["Software Engineer"],
      seniority: "mid", workplace: "remote", nearby: false,
    });
    expect(qualified.recommendation).toBe("apply");

    const unknownDescription = "Minimum Qualifications:\nMust develop a reliable software workflow with the organization’s internal orchestration model.";
    const unknown = scoreFit({
      title: "Software Engineer", description: unknownDescription, resume: "Built a small browser application.",
      resumeSkills: extractSkills("Built a small browser application."), targets: ["Software Engineer"],
      seniority: "mid", workplace: "remote", nearby: false,
    });
    expect(unknown.recommendation).not.toBe("apply");
    expect(unknown.uncertainties.join(" ")).toContain("could not be classified reliably");
  });
});
