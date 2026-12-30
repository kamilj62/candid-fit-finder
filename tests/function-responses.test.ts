// @vitest-environment node

import { describe, expect, it } from "vitest";
import { isJobSearchResponse } from "../src/lib/function-responses";

const legacyJob = {
  title: "Software Engineer",
  company: "Synthetic Company",
  location: "Remote",
  fitScore: 62,
  reasons: ["Title aligns with your target roles"],
  gaps: [],
  recommendation: "maybe",
};

describe("search response compatibility and evidence provenance", () => {
  it("continues to accept legacy saved assessment responses", () => {
    expect(isJobSearchResponse({ jobs: [legacyJob] })).toBe(true);
  });

  it("accepts optional candidate evidence and separate extraction completeness fields", () => {
    expect(isJobSearchResponse({ jobs: [{
      ...legacyJob,
      candidateSkillEvidence: [{ skill: "python", evidence: "Python projects", status: "supported" }],
      candidateCapabilityEvidence: [{ id: "project_development", label: "software project development", evidence: "Built a software service" }],
      qualificationEvidenceAssessments: [{ section: "required", qualification: "python", status: "matched", candidateEvidence: ["Python projects"] }],
      candidateEvidenceCompleteness: {
        status: "assessed", sourceCharacters: 350, recognizedSkillCount: 1, recognizedCapabilityCount: 1,
        requiredWithoutEvidenceCount: 0, confirmedSkillGapCount: 0,
      },
      requirementExtractionCompleteness: {
        status: "complete", mandatorySignals: 1, unresolvedSignals: 0, descriptionComplete: true, unresolvedMandatoryStatements: 0,
      },
      workplaceAssessment: { conflict: false, descriptionWorkplace: "remote", remoteEligibility: "confirmed", nearbyEligibility: "unknown" },
    }] })).toBe(true);
  });

  it("accepts optional degree eligibility reasons while remaining compatible with legacy checks", () => {
    const legacyCheck = { kind: "degree", status: "unknown", requirement: "Bachelor's degree in a related field", evidence: [] };
    const currentCheck = { ...legacyCheck, reasonCode: "ambiguous_related_discipline", explanation: "The open related-field condition requires review." };
    expect(isJobSearchResponse({ jobs: [{ ...legacyJob, eligibilityAssessment: { status: "unknown", checks: [legacyCheck], conflicts: [], unresolved: [legacyCheck.requirement] } }] })).toBe(true);
    expect(isJobSearchResponse({ jobs: [{ ...legacyJob, eligibilityAssessment: { status: "unknown", checks: [currentCheck], conflicts: [], unresolved: [currentCheck.requirement] } }] })).toBe(true);
  });

  it("rejects malformed optional evidence fields instead of rendering unvalidated values", () => {
    expect(isJobSearchResponse({ jobs: [{ ...legacyJob, candidateSkillEvidence: "private text" }] })).toBe(false);
    expect(isJobSearchResponse({ jobs: [{ ...legacyJob, candidateEvidenceCompleteness: { status: "assessed" } }] })).toBe(false);
  });

  it("accepts bounded compensation details and rejects malformed or oversized detail arrays", () => {
    const details = { version: 1, disclosure: "disclosed", conflict: false, notes: [], items: [
      { minimum: 90_000, maximum: 120_000, currency: "USD", period: "annual", type: "base", source: "description" },
    ] };
    expect(isJobSearchResponse({ jobs: [{ ...legacyJob, compensationDetails: details }] })).toBe(true);
    expect(isJobSearchResponse({ jobs: [{ ...legacyJob, compensationDetails: { ...details, items: Array(21).fill(details.items[0]) } }] })).toBe(false);
    expect(isJobSearchResponse({ jobs: [{ ...legacyJob, compensationDetails: { ...details, items: [{ ...details.items[0], currency: "UNKNOWN" }] } }] })).toBe(false);
  });
});
