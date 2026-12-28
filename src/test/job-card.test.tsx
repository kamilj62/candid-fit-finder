import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import JobCard, { type Job } from "@/components/JobCard";
import type { Tables } from "@/integrations/supabase/types";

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
  it("uses the apply-first label and estimated fit wording", () => {
    render(<JobCard job={job} rank={1} />);
    expect(screen.getByText("Apply first")).toBeInTheDocument();
    expect(screen.getByText("Estimated fit · Good Fit")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Estimated fit 76 out of 100/ })).toBeInTheDocument();
  });

  it("labels incomplete and low-score recommendations distinctly", () => {
    const { rerender } = render(<JobCard job={{ ...job, fitScore: 57, recommendation: "maybe" }} rank={1} />);
    expect(screen.getByText("Review fit")).toBeInTheDocument();

    rerender(<JobCard job={{ ...job, fitScore: 18, recommendation: "skip" }} rank={1} />);
    expect(screen.getByText("Not recommended")).toBeInTheDocument();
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
    render(<JobCard job={{ ...job, source: "Himalayas", sourceAttribution: "Himalayas", sourceUrl: sourceLink, applicationUrl: applicationLink }} rank={1} />);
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
    expect(screen.getByText("$80,000 - $110,000 / Per Year; $50 - $70 / Per Hour")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Example Software Engineer/ }));
    expect(screen.getByText(/All announced duty stations/)).toBeInTheDocument();
    expect(screen.getByText("Los Angeles, CA; Washington, DC")).toBeInTheDocument();
    expect(screen.getByText("Candidate Fit Finder is not affiliated with or endorsed by OPM.")).toBeInTheDocument();
    expect(screen.getByText("Remote work restricted to · California, Oregon")).toBeInTheDocument();
  });
});
