import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import JobCard, { type Job } from "@/components/JobCard";
import type { Tables } from "@/integrations/supabase/types";
import { extractSkills, scoreFit, type ScoreBreakdown } from "../../supabase/functions/search-jobs/fit";

const job: Job = {
  title: "Example Software Engineer",
  company: "Example Company",
  location: "Los Angeles, CA",
  fitScore: 76,
  reasons: ["Python aligns"],
  gaps: [],
  recommendation: "apply",
  eligibilityAssessment: { status: "not_required", checks: [], conflicts: [], unresolved: [] },
};

describe("JobCard recommendation labels", () => {
  it("shows the sanitized eligibility explanation in expanded details", () => {
    render(<JobCard job={{ ...job, eligibilityAssessment: { status: "unknown", checks: [{ kind: "degree", status: "unknown",
      requirement: "Bachelor's degree in Engineering or a related discipline", evidence: [], reasonCode: "ambiguous_related_discipline",
      explanation: "The open related-discipline wording needs review." }], conflicts: [], unresolved: ["Degree" ] } }} rank={1} />);
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByText("The open related-discipline wording needs review.")).toBeInTheDocument();
  });

  it("uses the apply-first label and estimated fit wording", () => {
    render(<JobCard job={job} rank={1} />);
    expect(screen.getByText("Apply")).toBeInTheDocument();
    expect(screen.getByText("Estimated fit · Good Fit")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Estimated fit 76 out of 100/ })).toBeInTheDocument();
  });

  it("labels incomplete and low-score recommendations distinctly", () => {
    const { rerender } = render(<JobCard job={{ ...job, fitScore: 57, recommendation: "maybe" }} rank={1} />);
    expect(screen.getAllByText("Review").length).toBeGreaterThan(0);

    rerender(<JobCard job={{ ...job, fitScore: 18, recommendation: "skip" }} rank={1} />);
    expect(screen.getAllByText("Skip").length).toBeGreaterThan(0);
  });

  it("shows a compact expandable score explanation with cap, source evidence, and recommendation", () => {
    const resume = "Python; evaluated machine learning models using held-out data and reported AUC.";
    const scoringBreakdown = scoreFit({
      title: "Machine Learning Engineer",
      description: "Minimum requirements: Python, API development, and machine learning model evaluation.",
      resume, resumeSkills: extractSkills(resume), targets: ["Machine Learning Engineer"], seniority: "entry",
      workplace: "remote", nearby: false,
    }).scoringBreakdown;
    render(<JobCard job={{ ...job, fitScore: 55, recommendation: "maybe", scoringBreakdown }} rank={1} />);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    fireEvent.click(screen.getByText("How this score was calculated"));

    expect(screen.getByText(/Raw overall matching points/)).toBeInTheDocument();
    expect(screen.getByText(/Cap · 55\/100/)).toBeInTheDocument();
    expect(screen.getByText("Final adjusted score · 55/100 · Review")).toBeInTheDocument();
    expect(screen.getAllByText(/evaluated machine learning models using held-out data/).length).toBeGreaterThan(0);
    expect(screen.getByText(/heuristic, not a hiring probability/)).toBeInTheDocument();
  });

  it("does not invent score components for legacy saved results", () => {
    render(<JobCard job={job} rank={1} />);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByText(/Detailed score components were not stored for this saved result/)).toBeInTheDocument();
  });

  it("ignores malformed and oversized legacy breakdowns and bounds résumé comparison records", () => {
    const valid = scoreFit({ title: "Software Engineer", description: "Build product features.", resume: "Python", resumeSkills: ["python"], targets: ["Software Engineer"], seniority: null, workplace: "unknown", nearby: false }).scoringBreakdown;
    const strongestEvidence: ScoreBreakdown["evidence"]["strongest"][number] = { qualification: "Python", source: "resume", evidence: "Implemented a Python service", specificity: "exact" };
    const oversized = { ...valid, evidence: { ...valid.evidence, strongest: Array.from({ length: 9 }, () => strongestEvidence) } };
    render(<JobCard job={{ ...job, resumeSelectionMode: "automatic", resumeId: "resume-0", recommendedResumeId: "resume-0", scoringBreakdown: oversized, resumeScores: Array.from({ length: 8 }, (_, index) => ({
      resumeId: `resume-${index}`, resumeLabel: `Test résumé ${index}`, resumeCategory: "General", isDefault: index === 0,
      fitScore: 50, originalFitScore: 50, eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "maybe",
      reasons: [], gaps: [], uncertainties: [], scoringBreakdown: { ...valid, rawScore: 9999 },
    })) }} rank={1} />);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByText(/Detailed score components were not stored for this saved result/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Compare résumé scores"));
    expect(screen.queryAllByText("Score details")).toHaveLength(0);
    expect(screen.getByText(/Test résumé 4/)).toBeInTheDocument();
    expect(screen.queryByText(/Test résumé 5/)).not.toBeInTheDocument();
  });

  it("treats malformed persisted eligibility details as unassessed instead of rendering unbounded data", () => {
    const malformed = { status: "eligible", checks: "not-an-array", conflicts: [], unresolved: [] };
    render(<JobCard job={{ ...job, eligibilityAssessment: malformed as unknown as Job["eligibilityAssessment"] }} rank={1} />);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByText(/Mandatory eligibility was not recorded for this saved result/)).toBeInTheDocument();
  });

  it("accepts a valid breakdown with the no-requirement fallback", () => {
    const scoringBreakdown = scoreFit({ title: "Software Engineer", description: "Build product features.", resume: "Python", resumeSkills: ["python"], targets: ["Software Engineer"], seniority: null, workplace: "unknown", nearby: false }).scoringBreakdown;
    expect(scoringBreakdown.components.mandatoryCoverage.maximum).toBe(14);
    render(<JobCard job={{ ...job, recommendation: scoringBreakdown.recommendation, scoringBreakdown }} rank={1} />);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    fireEvent.click(screen.getByText("How this score was calculated"));
    expect(screen.getByText(/Final adjusted score/)).toBeInTheDocument();
  });

  it("does not offer draft preparation or résumé overrides for a Skip result", () => {
    render(<JobCard job={{ ...job, id: "skip-job", recommendation: "skip", resumeSelectionMode: "automatic",
      resumeId: "resume-ml", recommendedResumeId: "resume-ml", resumeScores: [
        { resumeId: "resume-ml", resumeLabel: "AI ML · v1", resumeCategory: "AI/ML", fitScore: 90, originalFitScore: 90,
          eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "skip", reasons: [], gaps: [], uncertainties: [] },
        { resumeId: "resume-swe", resumeLabel: "Software · v1", resumeCategory: "Software", fitScore: 88, originalFitScore: 88,
          eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "skip", reasons: [], gaps: [], uncertainties: [] },
      ] }} rank={1} resume="Python React" resumeOptions={[
        { id: "resume-ml", label: "AI ML", category: "AI/ML", version: 1, resume_text: "Python", is_default: true, archived_at: null, deletion_pending_at: null },
        { id: "resume-swe", label: "Software", category: "Software", version: 1, resume_text: "React", is_default: false, archived_at: null, deletion_pending_at: null },
      ] as Tables<"resumes">[]} onResumeSelection={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByText(/Draft preparation is unavailable for a Skip recommendation/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Use this résumé for application preparation/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Restore recommended résumé/ })).not.toBeInTheDocument();
  });

  it("shows per-résumé comparisons and persists an explicit preparation override", async () => {
    const onResumeSelection = vi.fn().mockResolvedValue(undefined);
    render(<JobCard job={{ ...job, id: "job-match", resumeSelectionMode: "automatic", resumeId: "resume-ml",
      recommendedResumeId: "resume-ml", resumeScores: [
        { resumeId: "resume-ml", resumeLabel: "AI ML · v1", resumeCategory: "AI/ML", isDefault: false, fitScore: 88, originalFitScore: 88, eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "apply", reasons: ["PyTorch matches"], gaps: [], uncertainties: [] },
        { resumeId: "resume-swe", resumeLabel: "Software · v2", resumeCategory: "Software", isDefault: true, fitScore: 70, originalFitScore: 70, eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "maybe", reasons: ["Python matches"], gaps: ["PyTorch not found"], uncertainties: [] },
      ] }} rank={1} resumeOptions={[{ id: "resume-ml", label: "AI ML", category: "AI/ML", version: 1, resume_text: "Python PyTorch", is_default: false, archived_at: null, deletion_pending_at: null }, { id: "resume-swe", label: "Software", category: "Software", version: 2, resume_text: "Python React", is_default: true, archived_at: null, deletion_pending_at: null }] as Tables<"resumes">[]} onResumeSelection={onResumeSelection} />);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    fireEvent.click(screen.getByText("Compare résumé scores"));
    fireEvent.click(screen.getByRole("button", { name: "Use this résumé for application preparation" }));
    await vi.waitFor(() => expect(onResumeSelection).toHaveBeenCalledWith(expect.objectContaining({ id: "job-match" }), "resume-swe"));
    expect(screen.getByText(/Existing approved materials are unchanged/)).toBeInTheDocument();
  });

  it("shows the recommended résumé on the collapsed card and distinguishes a preparation override", () => {
    render(<JobCard job={{ ...job, resumeSelectionMode: "automatic", recommendedResumeId: "resume-recommended", resumeOverrideId: "resume-selected",
      resumeId: "resume-selected", resumeScores: [
        { resumeId: "resume-recommended", resumeLabel: "AI/ML · v2 · AI/ML Engineer", resumeCategory: "AI/ML Engineer", fitScore: 86, originalFitScore: 86, eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "apply", reasons: [], gaps: [], uncertainties: [] },
      ] }} rank={1} resumeOptions={[{ id: "resume-selected", label: "Software", category: "Software Engineer", version: 1, resume_text: "Private résumé", is_default: true, archived_at: null, deletion_pending_at: null }] as Tables<"resumes">[]} />);
    expect(screen.getByText("AI/ML · v2 · AI/ML Engineer")).toBeInTheDocument();
    expect(document.body.textContent).toContain("Selected for preparation · Software");
    expect(screen.getByText("Software")).toBeInTheDocument();
  });

  it("sorts résumé comparisons by adjusted fit, puts the recommendation first on ties, and marks the selected version", () => {
    render(<JobCard job={{ ...job, id: "job-match", resumeSelectionMode: "automatic", recommendedResumeId: "resume-recommended", resumeOverrideId: "resume-tied",
      resumeId: "resume-tied", resumeScores: [
        { resumeId: "resume-tied", resumeLabel: "Tied default", resumeCategory: "Software", isDefault: true, fitScore: 80, originalFitScore: 80, eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "apply", reasons: [], gaps: [], uncertainties: [] },
        { resumeId: "resume-low", resumeLabel: "Lower score", resumeCategory: "Other", fitScore: 65, originalFitScore: 65, eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "maybe", reasons: [], gaps: [], uncertainties: [] },
        { resumeId: "resume-recommended", resumeLabel: "Recommended résumé", resumeCategory: "AI/ML", fitScore: 80, originalFitScore: 90, eligibilityPenalty: 10, eligibilityPenalties: [{ requirement: "Eligibility", points: 10 }], recommendation: "maybe", reasons: [], gaps: [], uncertainties: [] },
      ] }} rank={1} onResumeSelection={vi.fn()} resumeOptions={[
        { id: "resume-tied", label: "Tied default", category: "Software", version: 1, resume_text: "Private", is_default: true, archived_at: null, deletion_pending_at: null },
        { id: "resume-low", label: "Lower score", category: "Other", version: 1, resume_text: "Private", is_default: false, archived_at: null, deletion_pending_at: null },
        { id: "resume-recommended", label: "Recommended", category: "AI/ML", version: 1, resume_text: "Private", is_default: false, archived_at: null, deletion_pending_at: null },
      ] as Tables<"resumes">[]} />);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    const selectionPanel = screen.getByLabelText("Résumé selection for this job");
    const matchingQualifications = screen.getByText("Matching qualifications");
    expect(selectionPanel.compareDocumentPosition(matchingQualifications) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByText("Compare résumé scores"));
    const orderedLabels = [
      within(selectionPanel).getAllByText("Recommended résumé").at(-1)!,
      within(selectionPanel).getAllByText("Tied default").at(-1)!,
      within(selectionPanel).getByText("Lower score"),
    ];
    expect(orderedLabels[0].compareDocumentPosition(orderedLabels[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(orderedLabels[1].compareDocumentPosition(orderedLabels[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const selectedStatus = screen.getByRole("status");
    expect(selectedStatus).toHaveTextContent("Selected for preparation");
    const selectedCard = selectedStatus.closest(".rounded-lg");
    expect(selectedCard).not.toBeNull();
    expect(within(selectedCard as HTMLElement).queryByRole("button", { name: "Use this résumé for application preparation" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore recommended résumé" })).toBeInTheDocument();
    expect(screen.getAllByText(/heuristic, not a hiring probability/)).toHaveLength(1);
  });

  it("keeps the comparison open and explains when a résumé override could not be saved", async () => {
    const onResumeSelection = vi.fn().mockRejectedValue(new Error("temporary save failure"));
    render(<JobCard job={{ ...job, id: "job-match", resumeSelectionMode: "automatic", resumeId: "resume-ml",
      recommendedResumeId: "resume-ml", resumeScores: [
        { resumeId: "resume-ml", resumeLabel: "AI ML · v1", resumeCategory: "AI/ML", fitScore: 88, originalFitScore: 88, eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "apply", reasons: ["PyTorch matches"], gaps: [], uncertainties: [] },
        { resumeId: "resume-swe", resumeLabel: "Software · v2", resumeCategory: "Software", fitScore: 70, originalFitScore: 70, eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "maybe", reasons: ["Python matches"], gaps: ["PyTorch not found"], uncertainties: [] },
      ] }} rank={1} resumeOptions={[{ id: "resume-ml", label: "AI ML", category: "AI/ML", version: 1, resume_text: "Python PyTorch", is_default: false, archived_at: null, deletion_pending_at: null }, { id: "resume-swe", label: "Software", category: "Software", version: 2, resume_text: "Python React", is_default: true, archived_at: null, deletion_pending_at: null }] as Tables<"resumes">[]} onResumeSelection={onResumeSelection} />);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    fireEvent.click(screen.getByText("Compare résumé scores"));
    fireEvent.click(screen.getByRole("button", { name: "Use this résumé for application preparation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The résumé choice could not be saved");
  });

  it("allows an explicit override to an active résumé outside the five-version comparison set", async () => {
    const onResumeSelection = vi.fn().mockResolvedValue(undefined);
    render(<JobCard job={{ ...job, id: "job-match", resumeSelectionMode: "automatic", resumeId: "resume-ml",
      recommendedResumeId: "resume-ml", resumeScores: [
        { resumeId: "resume-ml", resumeLabel: "AI ML · v1", resumeCategory: "AI/ML", fitScore: 88, originalFitScore: 88,
          eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "apply", reasons: [], gaps: [], uncertainties: [] },
        { resumeId: "resume-swe", resumeLabel: "Software · v2", resumeCategory: "Software", fitScore: 70, originalFitScore: 70,
          eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "maybe", reasons: [], gaps: [], uncertainties: [] },
      ] }} rank={1} resumeOptions={[
        { id: "resume-ml", label: "AI ML", category: "AI/ML", version: 1, resume_text: "Python", is_default: false, archived_at: null, deletion_pending_at: null },
        { id: "resume-swe", label: "Software", category: "Software", version: 2, resume_text: "React", is_default: true, archived_at: null, deletion_pending_at: null },
        { id: "resume-third", label: "Research", category: "AI/ML", version: 1, resume_text: "Model evaluation", is_default: false, archived_at: null, deletion_pending_at: null },
      ] as Tables<"resumes">[]} onResumeSelection={onResumeSelection} />);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    fireEvent.click(screen.getByText("Compare résumé scores"));
    fireEvent.change(screen.getByRole("combobox", { name: "Choose any active résumé for preparation" }), { target: { value: "resume-third" } });
    await vi.waitFor(() => expect(onResumeSelection).toHaveBeenCalledWith(expect.objectContaining({ id: "job-match" }), "resume-third"));
  });

  it("shows the adjusted score for unresolved eligibility and reserves the original score and penalty details for expansion", () => {
    render(<JobCard job={{ ...job, fitScore: 66, originalFitScore: 91, eligibilityPenalty: 25,
      eligibilityPenalties: [{ requirement: "3–5+ years production experience", points: 25 }],
      recommendation: "maybe", eligibilityAssessment: { status: "unknown", checks: [{ kind: "professional_experience", status: "unknown", requirement: "3–5+ years production experience", evidence: [] }], conflicts: [], unresolved: ["3–5+ years production experience"] } }} rank={1} />);
    expect(screen.getByText("Estimated fit · Review required")).toBeInTheDocument();
    expect(screen.queryByText("Estimated fit · Strong Fit")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByText("Eligibility-adjusted overall fit · 66/100")).toBeInTheDocument();
    expect(screen.getByText("Original matching score · 91/100")).toBeInTheDocument();
    expect(screen.getByText("−25 points · 3–5+ years production experience is unconfirmed")).toBeInTheDocument();
  });

  it("does not label a legacy saved score eligibility-adjusted without a stored assessment", () => {
    render(<JobCard job={{ ...job, eligibilityAssessment: undefined, fitScore: 88, originalFitScore: 88 }} rank={1} />);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByText("Stored matching score · 88/100")).toBeInTheDocument();
    expect(screen.getByText("Mandatory eligibility was not recorded for this saved result; this score is not represented as eligibility-adjusted.")).toBeInTheDocument();
    expect(screen.queryByText("Eligibility-adjusted overall fit · 88/100")).not.toBeInTheDocument();
  });

  it("shows Himalayas attribution and keeps the provider applicationLink byte-for-byte", () => {
    const applicationLink = "https://jobs.example.test/role?source=himalayas&token=%2f";
    const sourceLink = "https://himalayas.app/companies/example/jobs/role";
    render(<JobCard job={{ ...job, source: "Himalayas", sourceAttribution: "Himalayas", sourceUrl: sourceLink, applicationUrl: applicationLink, expiresAt: "2099-01-01T00:00:00Z" }} rank={1} />);
    expect(screen.getByRole("link", { name: "Source · Himalayas" })).toHaveAttribute("href", sourceLink);
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByRole("link", { name: "Apply via Himalayas" })).toHaveAttribute("href", applicationLink);
  });

  it("identifies the nearest USAJOBS duty station, preserves other stations, and keeps pay periods separate", () => {
    render(<JobCard job={{ ...job,
      source: "USAJOBS", sourceAttribution: "USAJOBS", sourceUrl: "https://www.usajobs.gov/job/123",
      applicationUrl: "https://apply.example.test/job/123", locationDistanceStatus: "verified",
      nearestDutyStation: "Los Angeles, CA", nearestDutyStationMiles: 8.4,
      dutyStations: [{ name: "Los Angeles, CA" }, { name: "Washington, DC" }],
      salaryRanges: [
        { minimum: 80000, maximum: 110000, currency: "USD", period: "Per Year" },
        { minimum: 50, maximum: 70, currency: "USD", period: "Per Hour" },
      ],
      providerMetadata: { provider: "usajobs", remoteStateRestrictions: ["California", "Oregon"] },
    }} rank={1} />);
    expect(screen.getByText(/Nearest verified duty station · Los Angeles, CA · 8.4 mi straight-line distance · not a commute estimate/)).toBeInTheDocument();
    expect(screen.getByText("$80,000 - $110,000 · Per Year; $50 - $70 · Per Hour")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByText(/All announced duty stations/)).toBeInTheDocument();
    expect(screen.getByText("Los Angeles, CA; Washington, DC")).toBeInTheDocument();
    expect(screen.getByText("Candidate Fit Finder is not affiliated with or endorsed by OPM.")).toBeInTheDocument();
    expect(screen.getByText("Remote work restricted to · California, Oregon")).toBeInTheDocument();
  });

  it("shows description provenance, avoids assuming USD, and compares preferences without affecting fit", () => {
    render(<JobCard job={{ ...job, salaryMin: null, salaryMax: null, recommendation: "maybe", fitScore: 62,
      compensationDetails: { version: 1, extractionRevision: 2, disclosure: "disclosed", conflict: false, notes: [], items: [
        { minimum: 70_000, maximum: 90_000, currency: null, period: "annual", type: "base", source: "description" },
      ] } }} rank={1} compensationPreference={{ minimum: 80_000, maximum: 120_000, currency: "USD" }} />);
    expect(screen.getByText(/70,000–90,000 · currency not specified · per year · extracted from description/)).toBeInTheDocument();
    expect(screen.getByText(/Compensation · cannot compare reliably/)).toBeInTheDocument();
    expect(screen.getByText("Review")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    fireEvent.click(screen.getByText("Additional score, résumé, and listing details"));
    expect(screen.getByRole("region", { name: "Compensation details" })).toBeInTheDocument();
  });

  it("does not render malformed compensation metadata as a salary claim", () => {
    render(<JobCard job={{ ...job, providerMetadata: { compensationDetails: { version: 1, disclosure: "disclosed", conflict: false, items: Array(100).fill({}) } } }} rank={1} />);
    expect(screen.getAllByText(/Compensation unavailable/).length).toBeGreaterThan(0);
  });

  it("rechecks a saved ShopBack listing and keeps its Jobicy attribution", () => {
    render(<JobCard job={{ ...job, title: "Software Engineer Intern", company: "ShopBack", source: "Jobicy", sourceAttribution: "Jobicy",
      sourceUrl: "https://jobicy.com/jobs/synthetic-shopback-listing",
      description: "ShopBack powers over US$5.5 billion in annual sales. The internship requires 6 months.",
      providerMetadata: { compensationDetails: { version: 1, disclosure: "disclosed", conflict: false, items: [
        { minimum: 5.5, maximum: 5.5, currency: "USD", period: "annual", type: "other", source: "description" },
      ] } } }} rank={1} />);
    expect(screen.getAllByText(/Compensation unavailable/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/\$6[–-]\$6|\$5\.5/)).not.toBeInTheDocument();
    expect(screen.getByText("Source · Jobicy")).toBeInTheDocument();
  });

  it("hides expired Himalayas listing evidence and preparation details", () => {
    render(<JobCard job={{ ...job, title: "Expired synthetic role", company: "Synthetic employer", source: "Himalayas", sourceAttribution: "Himalayas",
      providerMetadata: { provider: "himalayas", provider_redacted_at: "2026-01-01T00:00:00Z", compensationDetails: { version: 1, disclosure: "disclosed", conflict: false, notes: [], items: [] } },
      description: "PRIVATE OLD LISTING EXCERPT", reasons: ["PRIVATE MATCHING EXCERPT"], scoringBreakdown: undefined }} rank={1} />);
    expect(screen.getByText("Listing expired or closed")).toBeInTheDocument();
    expect(screen.queryByText("Expired synthetic role")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Listing expired or closed/ }));
    expect(screen.getByText("Historical matching record")).toBeInTheDocument();
    expect(screen.queryByText("PRIVATE OLD LISTING EXCERPT")).not.toBeInTheDocument();
    expect(screen.queryByText("PRIVATE MATCHING EXCERPT")).not.toBeInTheDocument();
    expect(screen.queryByText("Compensation details")).not.toBeInTheDocument();
    expect(screen.getByText(/application preparation are unavailable/)).toBeInTheDocument();
  });

  it("keeps the displayed decision and application-preparation prompt consistent with mandatory eligibility", () => {
    const assessment: NonNullable<Job["eligibilityAssessment"]> = {
      status: "unknown", conflicts: [], unresolved: ["Current doctoral enrollment"],
      checks: [{ kind: "doctoral_enrollment", status: "unknown", requirement: "Current doctoral enrollment", evidence: [], reasonCode: "missing_candidate_evidence" }],
    };
    const { rerender } = render(<JobCard job={{ ...job, recommendation: "apply", fitScore: 88, eligibilityAssessment: assessment }} rank={1} resume="Synthetic résumé content" />);
    expect(screen.getByText("Review")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByText(/Manual draft preparation only · verify the unresolved listing and candidate evidence first/)).toBeInTheDocument();
    expect(screen.queryByText(/automatically prepare/i)).not.toBeInTheDocument();

    rerender(<JobCard job={{ ...job, recommendation: "apply", fitScore: 88, eligibilityAssessment: { ...assessment, status: "incompatible", unresolved: [], conflicts: ["Required degree is absent"], checks: [{ ...assessment.checks[0], status: "incompatible" }] } }} rank={1} resume="Synthetic résumé content" />);
    expect(screen.getAllByText("Skip").length).toBeGreaterThan(0);
    expect(screen.getByRole("img", { name: /Estimated fit 88 out of 100/ }).querySelector("[data-fit-progress]")).toHaveAttribute("stroke", "#be123c");
    expect(screen.getByText(/Draft preparation is unavailable for a Skip recommendation/)).toBeInTheDocument();
    expect(screen.queryByText(/Manual draft preparation only/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Choose any active résumé for preparation")).not.toBeInTheDocument();
  });
});
