import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MatchingEvidenceSummary } from "@/components/MatchingEvidenceSummary";
import { buildMatchingPresentation } from "@/lib/matching-presentation";

describe("matching evidence presentation", () => {
  it("puts unresolved requirements before evidence, gaps, preferences, résumé, and compensation", () => {
    render(<MatchingEvidenceSummary input={{
      recommendation: "maybe", fitScore: 58, eligibilityStatus: "unknown", unresolved: ["Three years of production experience"],
      strongestEvidence: [{ qualification: "API development", evidence: "Built an authenticated service", source: "resume" }],
      gaps: ["No confirmed production tenure"], preferredQualifications: ["Kubernetes"],
      recommendedResumeLabel: "Backend résumé v3", selectedResumeLabel: "Backend résumé v3", resumeReason: "Direct API implementation evidence.",
      compensationSummary: "USD 90,000–110,000 · annual · provider structured",
    }} />);
    expect(screen.getByText("Overall fit · 58/100")).toBeInTheDocument();
    expect(screen.getByText("Review", { selector: "span" })).toBeInTheDocument();
    const section = screen.getByRole("region", { name: "Matching explanation" });
    const headings = within(section).getAllByRole("heading").map((heading) => heading.textContent);
    expect(headings).toEqual([
      "Overall fit · 58/100", "Unverified mandatory qualifications", "Strongest demonstrated qualifications",
      "Important gaps or mismatches", "Preferred qualifications from the listing", "Résumé selection", "Compensation",
    ]);
    expect(screen.getByText(/selected résumé/)).toBeInTheDocument();
    expect(screen.getByText(/Missing evidence does not prove a qualification is absent/)).toBeInTheDocument();
  });

  it("distinguishes a confirmed incompatibility from a low-relevance Skip", () => {
    const conflict = buildMatchingPresentation({ recommendation: "maybe", eligibilityStatus: "incompatible", conflicts: ["Required degree is absent"] });
    const lowRelevance = buildMatchingPresentation({ recommendation: "skip", eligibilityStatus: "eligible" });
    expect(conflict.recommendation).toBe("skip");
    expect(conflict.decisionKind).toBe("skip-confirmed-conflict");
    expect(conflict.explanation).toContain("confirmed mandatory incompatibility");
    expect(lowRelevance.decisionKind).toBe("skip-low-relevance");
    expect(lowRelevance.explanation).toContain("not a confirmed eligibility conflict");
  });

  it("presents a legacy Apply label as Review when stored eligibility is unresolved", () => {
    const presentation = buildMatchingPresentation({ recommendation: "apply", eligibilityStatus: "unknown", unresolved: ["Current doctoral enrollment"] });
    expect(presentation.recommendation).toBe("maybe");
    expect(presentation.decisionKind).toBe("review-unresolved");
    expect(presentation.explanation).toContain("Verify: Current doctoral enrollment");
  });

  it("renders historical expired or redacted evidence without reconstructing old matching details", () => {
    render(<MatchingEvidenceSummary input={{
      recommendation: "apply", fitScore: 91, evidenceUnavailable: true,
      strongestEvidence: [{ qualification: "Python", evidence: "PRIVATE OLD EXCERPT", source: "resume" }],
      matchingReasons: ["Old provider-derived qualification statement"], compensationSummary: "USD 120,000",
    }} />);
    expect(screen.getByText("Historical matching record")).toBeInTheDocument();
    expect(screen.getByText(/listing expired, closed, or was redacted/)).toBeInTheDocument();
    expect(screen.queryByText("PRIVATE OLD EXCERPT")).not.toBeInTheDocument();
    expect(screen.queryByText("Overall fit · 91/100")).not.toBeInTheDocument();
    expect(screen.queryByText("Apply")).not.toBeInTheDocument();
  });

  it("does not fabricate score components or qualifications for legacy records", () => {
    render(<MatchingEvidenceSummary input={{ recommendation: "maybe", eligibilityStatus: undefined }} />);
    expect(screen.getByText("Some listing or candidate evidence is incomplete. Review the available details before deciding whether to proceed.")).toBeInTheDocument();
    expect(screen.queryByText(/Strongest demonstrated qualifications/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Mandatory eligibility/)).not.toBeInTheDocument();
  });
});
