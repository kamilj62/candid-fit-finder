import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { AgentHistory, AgentRunForm } from "@/features/agent/agent-dashboard";
import type { AgentResult } from "@/features/agent/data";
import type { Tables } from "@/integrations/supabase/types";

const { invoke, rpc, toast, openPrint } = vi.hoisted(() => ({
  invoke: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  openPrint: vi.fn(() => true),
}));

vi.mock("@/lib/cover-letter-print", () => ({ openCoverLetterPrintView: openPrint }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: { invoke },
    rpc,
  },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const resume = {
  id: "resume-id",
  user_id: "owner-id",
  series_id: "series-id",
  version: 1,
  label: "Engineering",
  category: "Software Engineer",
  resume_text: "Verified Python experience",
  object_path: null,
  original_filename: null,
  created_at: "2026-12-26T12:00:00Z",
  archived_at: null,
  deletion_pending_at: null,
  is_default: true,
} satisfies Tables<"resumes">;

const profile = {
  full_name: "Example Applicant",
  preferred_titles: ["AI Engineer"],
  preferred_location: "Los Angeles",
  search_mode: "both",
  experience_level: "mid",
} as Tables<"candidate_profiles">;

const result: AgentResult = {
  run_id: "run-id",
  user_id: "owner-id",
  resume_id: resume.id,
  status: "awaiting_approval",
  request: {},
  usage: {},
  events: [],
  created_at: "2026-12-26T12:00:00Z",
  jobs: [{
    user_id: "owner-id",
    run_id: "run-id",
    job_id: "job-id",
    resume_id: resume.id,
    recommended_resume_id: resume.id,
    resume_selection_mode: "manual",
    resume_scores: [],
    rank: 1,
    fit_score: 88,
    original_fit_score: 88,
    eligibility_penalty: 0,
    eligibility_penalties: [],
    eligibility_assessment: { status: "not_required", checks: [], conflicts: [], unresolved: [] },
    recommendation: "apply",
    reasons: ["Python aligns"],
    gaps: [],
    uncertainties: ["Remote schedule is not listed"],
    assessment: "The stored résumé supports the required experience.",
    verdict: "proceed",
    provider_listing_redacted_at: null,
    job_title_snapshot: null,
    company_snapshot: null,
    source_attribution_snapshot: null,
    application_url_snapshot: null,
    draft_resume: "Verified Python experience",
    draft_cover_letter: "Dear Hiring Team",
    created_at: "2026-12-26T12:00:00Z",
    listing: {
      id: "job-id",
      source: "Adzuna",
      external_id: "adzuna-1",
      title: "AI Engineer",
      company: "Example Co",
      location: "Los Angeles",
      description: "Python required",
      description_completeness: "excerpt",
      provider_metadata: {},
      source_attribution: "Adzuna",
      application_url: "https://example.test/job",
      source_url: "https://example.test/job",
      salary_currency: null,
      salary_period: null,
      provider_expires_at: null,
      provider_availability_checked_at: null,
      provider_closed_at: null,
      provider_redacted_at: null,
      seniority: null,
      employment_type: null,
      geographic_eligibility: null,
      url: "https://example.test/job",
      workplace: "remote",
      posted_at: null,
      salary_min: null,
      salary_max: null,
      category: null,
      created_at: "2026-12-26T12:00:00Z",
      updated_at: "2026-12-26T12:00:00Z",
    },
  }],
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  invoke.mockResolvedValue({
    data: {
      state: { status: "completed" },
      quota: { perMinute: 1, remainingMinute: 0, perDay: 5, remainingDay: 3, observedAt: "2026-12-26T12:00:00Z" },
    },
    error: null,
  });
  rpc.mockImplementation((name: string) => ({
    single: async () => name === "create_application"
      ? { data: { id: "application-id", revision: 1 }, error: null }
      : { data: { id: "application-id" }, error: null },
  }));
});

it("starts a run with candidate profile preferences and a selected original résumé", async () => {
  render(<AgentRunForm userId="owner-id" profile={profile} resumes={[resume]} onComplete={vi.fn()} />);
  expect(screen.getByText(/Selected original: Engineering · v1 · Software Engineer/)).toBeInTheDocument();
  fireEvent.change(screen.getByRole("textbox", { name: "Add target job title" }), { target: { value: "Applied AI Engineer" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  fireEvent.click(screen.getByRole("button", { name: "Run agent" }));

  await waitFor(() => expect(invoke).toHaveBeenCalledWith("run-agent", {
    body: {
      resumeId: resume.id,
      resumeSelectionMode: "manual",
      targetTitles: ["AI Engineer", "Applied AI Engineer"],
      location: "Los Angeles",
      radiusMiles: 25,
      searchMode: "both",
      seniority: "mid",
    },
  }));
  expect(screen.getByRole("status")).toHaveTextContent("0 of 1 minute runs remaining; 3 of 5 daily runs remaining");
  expect(screen.getByText(/Per-run cap: 1 search, 20 jobs, 4 assessments, 3 drafts, 8 tool calls, and 90 seconds/)).toBeInTheDocument();
});

it.each([null, { ...profile, full_name: "applicant@example.test" }])("prompts before running the agent with a missing or invalid name", (candidateProfile) => {
  render(<MemoryRouter><AgentRunForm userId="owner-id" profile={candidateProfile} resumes={[resume]} onComplete={vi.fn()} /></MemoryRouter>);

  expect(screen.getByRole("link", { name: "Update your profile" })).toHaveAttribute("href", "/profile");
  expect(screen.getByRole("button", { name: "Run agent" })).toBeDisabled();
  expect(invoke).not.toHaveBeenCalled();
});

it("shows the profile prompt if the server rejects a stale agent profile", async () => {
  invoke.mockResolvedValueOnce({
    data: null,
    error: { context: Response.json({ code: "applicant_name_required" }, { status: 409 }) },
  });
  render(<MemoryRouter><AgentRunForm userId="owner-id" profile={profile} resumes={[resume]} onComplete={vi.fn()} /></MemoryRouter>);

  fireEvent.click(screen.getByRole("button", { name: "Run agent" }));
  expect(await screen.findByRole("link", { name: "Update your profile" })).toHaveAttribute("href", "/profile");
});

it("restores the authenticated user's agent search preferences after remount without storing résumé text", () => {
  const first = render(<AgentRunForm userId="owner-id" profile={profile} resumes={[resume]} onComplete={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Pasadena, CA" } });
  fireEvent.change(screen.getByRole("combobox", { name: /Nearby search radius/ }), { target: { value: "10" } });
  fireEvent.change(screen.getByLabelText("Seniority"), { target: { value: "entry" } });
  fireEvent.change(screen.getByLabelText("Résumé selection"), { target: { value: "automatic" } });
  fireEvent.change(screen.getByLabelText("Search area"), { target: { value: "remote" } });
  first.unmount();

  render(<AgentRunForm userId="owner-id" profile={profile} resumes={[resume]} onComplete={vi.fn()} />);
  expect(screen.getByLabelText("Location")).toHaveValue("Pasadena, CA");
  expect(screen.getByRole("combobox", { name: /Nearby search radius/ })).toHaveValue("10");
  expect(screen.getByLabelText("Seniority")).toHaveValue("entry");
  expect(screen.getByRole("combobox", { name: /Résumé selection/ })).toHaveValue("automatic");
  expect(screen.getByLabelText("Search area")).toHaveValue("remote");
  expect(localStorage.getItem("candid-fit-finder:search-preferences:v1:owner-id")).not.toContain(resume.resume_text);
});

it("shows historical per-job résumé comparisons and keeps the saved draft bound to its source version", async () => {
  const onResumeSelection = vi.fn().mockResolvedValue(undefined);
  const historical: AgentResult = {
    ...result,
    jobs: [{ ...result.jobs[0], currentResumeId: resume.id, currentResumeOverrideId: null, resume_scores: [
      { resumeId: resume.id, resumeLabel: "Engineering · v1", fitScore: 88, originalFitScore: 88, eligibilityPenalty: 0, recommendation: "apply" },
      { resumeId: "other-resume", resumeLabel: "AI/ML · v1", fitScore: 81, originalFitScore: 81, eligibilityPenalty: 0, recommendation: "maybe" },
    ] }],
  };
  render(<MemoryRouter><AgentHistory results={[historical]} applications={[]} resumeOptions={[resume, {
    ...resume, id: "other-resume", label: "AI/ML", category: "AI/ML Engineer", resume_text: "Synthetic machine learning résumé",
  }]} onResumeSelection={onResumeSelection} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(document.body.textContent).toContain("Recommended résumé · Engineering · v1");
  expect(document.body.textContent).toContain("Selected for preparation · Engineering · v1");
  fireEvent.click(screen.getByText(/Résumé comparison/));
  expect(screen.getByRole("status")).toHaveTextContent("Selected for preparation");
  fireEvent.click(screen.getByRole("button", { name: "Use for future preparation" }));
  await waitFor(() => expect(onResumeSelection).toHaveBeenCalledWith("job-id", "other-resume"));
  expect(screen.getByText(/Draft prepared with the résumé version selected for this job/)).toBeInTheDocument();
});

it("safely renders legacy or malformed per-résumé score JSON without inventing breakdowns", () => {
  const malformed: AgentResult = {
    ...result,
    jobs: [{ ...result.jobs[0], resume_scores: [
      { resumeId: resume.id, resumeLabel: "Engineering · v1", fitScore: 88, originalFitScore: 88, recommendation: "apply" },
      { resumeId: "bad", resumeLabel: "x".repeat(5000), fitScore: 900, scoringBreakdown: { rawScore: 999999 } },
    ] }],
  };
  render(<MemoryRouter><AgentHistory results={[malformed]} applications={[]} resumeOptions={[resume]} onResumeSelection={vi.fn()} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(screen.getByText(/Résumé comparison/)).toBeInTheDocument();
  expect(document.body.textContent).not.toContain("999999");
  expect(document.body.textContent).not.toContain("x".repeat(200));
});

it("uses the server retry-after value when the quota is reached", async () => {
  const response = new Response(JSON.stringify({
    error: "An agent run is already active or your account quota is reached. Try again later.",
    quota: { perMinute: 1, remainingMinute: 0, perDay: 5, remainingDay: 0, observedAt: "2026-12-26T12:00:00Z" },
  }), { status: 429, headers: { "Retry-After": "47", "Content-Type": "application/json" } });
  invoke.mockResolvedValue({ data: null, error: { context: response, message: "FunctionsHttpError" } });
  render(<AgentRunForm userId="owner-id" profile={profile} resumes={[resume]} onComplete={vi.fn()} />);

  fireEvent.click(screen.getByRole("button", { name: "Run agent" }));

  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
    description: expect.stringContaining("retry in 47 seconds"),
  })));
  expect(screen.getByRole("status")).toHaveTextContent("0 of 1 minute runs remaining; 0 of 5 daily runs remaining");
});

it("refreshes history after an ambiguous failed agent response", async () => {
  const onComplete = vi.fn().mockResolvedValue(undefined);
  invoke.mockResolvedValue({ data: null, error: new Error("Network interrupted") });
  render(<AgentRunForm userId="owner-id" profile={profile} resumes={[resume]} onComplete={onComplete} />);

  fireEvent.click(screen.getByRole("button", { name: "Run agent" }));

  await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({
    description: expect.stringMatching(/check Agent history for the completed result/i),
  }));
});

it("copies a suggested draft only after user action into a new preparing application", async () => {
  const onTransferred = vi.fn();
  render(<MemoryRouter><AgentHistory results={[result]} applications={[]} onTransferred={onTransferred} onRefresh={vi.fn()} /></MemoryRouter>);

  expect(screen.getByText("The stored résumé supports the required experience.")).toBeInTheDocument();
  expect(screen.getByText("Remote schedule is not listed")).toBeInTheDocument();
  expect(rpc).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText("Review drafts"));
  fireEvent.click(screen.getByRole("button", { name: "Copy draft to Applications" }));
  fireEvent.click(screen.getByRole("button", { name: "Copying…" }));
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
  expect(rpc).toHaveBeenNthCalledWith(1, "create_application", {
    p_job_id: "job-id",
    p_resume_id: resume.id,
  });
  expect(rpc).toHaveBeenNthCalledWith(2, "save_application_draft", {
    p_id: "application-id",
    p_revision: 1,
    p_resume_id: resume.id,
    p_draft_resume: "Verified Python experience",
    p_draft_cover_letter: "Dear Hiring Team",
  });
  expect(onTransferred).toHaveBeenCalledTimes(1);
});

it("prints the selected agent cover letter without transferring it", () => {
  const draft = "Dear Hiring Team,\n\nSincerely,\nمريم الحسيني";
  const onTransferred = vi.fn();
  const withLetter = { ...result, jobs: [{ ...result.jobs[0], draft_cover_letter: draft }] };
  render(<MemoryRouter><AgentHistory results={[withLetter]} applications={[]} onTransferred={onTransferred} onRefresh={vi.fn()} /></MemoryRouter>);

  fireEvent.click(screen.getByText("Review drafts"));
  fireEvent.click(screen.getByRole("button", { name: "Print cover letter" }));
  expect(openPrint).toHaveBeenCalledWith(draft);
  expect(rpc).not.toHaveBeenCalled();
  expect(onTransferred).not.toHaveBeenCalled();
});

it("labels legacy agent scores as stored when eligibility evidence was not persisted", () => {
  const legacy = { ...result, jobs: [{ ...result.jobs[0], eligibility_assessment: {} }] };
  render(<MemoryRouter><AgentHistory results={[legacy]} applications={[]} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(screen.getByText("Stored fit · eligibility not assessed · 88/100")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Score and eligibility details"));
  expect(screen.getByText("Mandatory eligibility · not assessed")).toBeInTheDocument();
  expect(screen.queryByText("Original matching score · 88/100")).not.toBeInTheDocument();
});

it("shows a stored Apply result as Skip when mandatory eligibility is incompatible", () => {
  const incompatible = {
    ...result,
    jobs: [{
      ...result.jobs[0],
      eligibility_assessment: {
        status: "incompatible", conflicts: ["Required degree is absent"], unresolved: [],
        checks: [{ kind: "degree", status: "incompatible", requirement: "Required degree", evidence: [], reasonCode: "confirmed_incompatibility" }],
      },
      resume_scores: [{ resumeId: resume.id, resumeLabel: "Synthetic résumé", resumeCategory: "Engineering", fitScore: 88,
        originalFitScore: 88, eligibilityPenalty: 0, eligibilityPenalties: [], recommendation: "apply", reasons: [], gaps: [], uncertainties: [] }],
    }],
  };
  render(<MemoryRouter><AgentHistory results={[incompatible]} applications={[]} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(screen.getByText(/Matching explanation · 88\/100 · Skip/)).toBeInTheDocument();
  fireEvent.click(screen.getByText("Score and eligibility details"));
  expect(screen.getByText("Recommendation · Skip")).toBeInTheDocument();
  expect(screen.queryByText("Recommendation · Apply")).not.toBeInTheDocument();
  expect(screen.queryByText(/automatically prepare/i)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Copy draft to Applications" })).toBeInTheDocument();
});

it("recomputes live Himalayas compensation from the current listing without persisting it in provider metadata", () => {
  const himalayasResult: AgentResult = {
    ...result,
    jobs: [{ ...result.jobs[0], listing: { ...result.jobs[0].listing!, source: "Himalayas", description: "Base salary is USD 105,000–125,000 annually.",
      salary_min: null, salary_max: null, salary_currency: null, salary_period: null, provider_expires_at: "2099-01-01T00:00:00Z", provider_metadata: {} } }],
  };
  render(<MemoryRouter><AgentHistory results={[himalayasResult]} applications={[]} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  fireEvent.click(screen.getByText(/Matching explanation · 88\/100 · Apply/));
  expect(screen.getByText(/\$105,000–\$125,000 · per year · extracted from description/)).toBeInTheDocument();
});

it("rechecks stale description pay in a saved Jobicy agent result", () => {
  const agentJob = result.jobs[0];
  const listing = { ...agentJob.listing!, title: "Software Engineer Intern", company: "ShopBack", source: "Jobicy",
    description: "ShopBack powers over US$5.5 billion in annual sales.",
    source_attribution: "Jobicy",
    provider_metadata: { compensationDetails: { version: 1, disclosure: "disclosed", conflict: false, items: [
      { minimum: 5.5, maximum: 5.5, currency: "USD", period: "annual", type: "other", source: "description" },
    ] } } };
  render(<MemoryRouter><AgentHistory results={[{ ...result, jobs: [{ ...agentJob, listing }] }]} applications={[]} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(screen.getByText("Compensation unavailable")).toBeInTheDocument();
  expect(screen.queryByText(/\$6[–-]\$6|\$5\.5/)).not.toBeInTheDocument();
  expect(screen.getByText("Source · Jobicy")).toBeInTheDocument();
});

it("hides listing-based matching details after a Himalayas listing is redacted", () => {
  const redactedResult: AgentResult = {
    ...result,
    jobs: [{ ...result.jobs[0], reasons: ["PRIVATE historical matching reason"], gaps: ["PRIVATE historical gap"], uncertainties: ["PRIVATE historical uncertainty"],
      listing: { ...result.jobs[0].listing!, source: "Himalayas", provider_redacted_at: "2026-01-01T00:00:00Z", provider_closed_at: null,
        provider_expires_at: "2026-12-01T00:00:00Z", description: "PRIVATE old provider description", provider_metadata: {} } }],
  };
  render(<MemoryRouter><AgentHistory results={[redactedResult]} applications={[]} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(screen.getByText("Historical matching explanation")).toBeInTheDocument();
  expect(screen.queryByText("PRIVATE historical matching reason")).not.toBeInTheDocument();
  expect(screen.queryByText("PRIVATE historical gap")).not.toBeInTheDocument();
  expect(screen.queryByText("PRIVATE old provider description")).not.toBeInTheDocument();
  expect(screen.queryByText("Overall fit · 88/100")).not.toBeInTheDocument();
});

it("renders job and AI generated text as text rather than executable markup", () => {
  const unsafeResult: AgentResult = {
    ...result,
    jobs: result.jobs.map((job) => ({
      ...job,
      listing: job.listing ? { ...job.listing, title: "<img src=x onerror=alert(1)>" } : null,
      assessment: "<script>window.compromised = true</script>",
      draft_cover_letter: "<svg onload=alert(2)>",
    })),
  };
  render(<MemoryRouter><AgentHistory results={[unsafeResult]} applications={[]} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);

  expect(screen.getByText("<img src=x onerror=alert(1)> · Example Co")).toBeInTheDocument();
  fireEvent.click(screen.getByText(/AI assessment/));
  expect(screen.getByText("<script>window.compromised = true</script>")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Review drafts"));
  expect(screen.getByText("<svg onload=alert(2)>")).toBeInTheDocument();
  expect(document.querySelector("script, img, svg[onload]")).toBeNull();
});

it("leaves an existing application and its materials untouched", () => {
  const existing = {
    id: "existing-id",
    job_id: "job-id",
    status: "approved",
    approved_at: "2026-12-26T12:00:00Z",
    approved_resume_id: resume.id,
    approved_draft_version: 1,
  } as Tables<"applications">;
  render(<MemoryRouter><AgentHistory results={[result]} applications={[existing]} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);

  expect(screen.getByRole("link", { name: "open existing application" })).toHaveAttribute("href", "/applications?id=existing-id");
  expect(screen.queryByRole("button", { name: "Copy draft to Applications" })).not.toBeInTheDocument();
  expect(rpc).not.toHaveBeenCalled();
});

it("shows empty, partial, completed, and failed historical states", () => {
  const { rerender } = render(<MemoryRouter><AgentHistory results={[]} applications={[]} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(screen.getByText("Your saved agent runs, assessments, and suggested drafts will appear here.")).toBeInTheDocument();

  const historical = [
    { ...result, status: "partial", run_id: "partial", jobs: [] },
    { ...result, status: "completed", run_id: "completed", jobs: [] },
    { ...result, status: "failed", run_id: "failed", jobs: [] },
  ];
  rerender(<MemoryRouter><AgentHistory results={historical} applications={[]} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(screen.getByText(/Partial results/)).toBeInTheDocument();
  expect(screen.getAllByText(/Completed/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/Failed/).length).toBeGreaterThan(0);
});

it("shows résumé comparisons without claiming a draft was created for a review-only result", () => {
  const withoutDraft = {
    ...result,
    jobs: [{
      ...result.jobs[0],
      draft_resume: null,
      draft_cover_letter: null,
      resume_id: "resume-1",
      resume_scores: [{ resumeId: "resume-1", resumeLabel: "Original v1", fitScore: 62, recommendation: "maybe" }],
    }],
  };
  render(<MemoryRouter><AgentHistory results={[withoutDraft]} applications={[]} onTransferred={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(screen.getByText("Résumé comparison")).toBeInTheDocument();
  expect(screen.getByText("No suggested application draft for this job.")).toBeInTheDocument();
  expect(screen.queryByText(/Draft prepared with the résumé/)).not.toBeInTheDocument();
  expect(screen.queryByText(/this saved draft/)).not.toBeInTheDocument();
});
