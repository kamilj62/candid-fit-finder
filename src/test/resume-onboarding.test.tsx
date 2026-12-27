import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import ResumeOnboardingPage from "@/features/agent/resume-onboarding";
import ProfilePage from "@/features/agent/profile";

const state = vi.hoisted(() => ({
  profile: null as Record<string, unknown> | null,
  profileError: null as Error | null,
  resumes: [] as Array<Record<string, unknown>>,
  resumeLookup: null as Record<string, unknown> | null,
  profileWrite: vi.fn(), upload: vi.fn(), createResume: vi.fn(), invoke: vi.fn(), localParse: vi.fn(), download: vi.fn(), refresh: vi.fn(),
  extractionFailure: false,
  extracted: "Taylor Example\nEmail: taylor@example.test\nUniversity of Michigan — BS Zoology\nIndependent project: Vision Lab with Python and FastAPI.",
}));

const proposal = {
  fullName: "Taylor Example", contactEmail: "taylor@example.test", phone: null,
  portfolioUrl: null, githubUrl: null, linkedinUrl: null,
  education: [{ institution: "University of Michigan", program: "BS Zoology", start: null, end: null, evidence: "University of Michigan — BS Zoology" }],
  employment: [], certifications: [],
  projects: [{ name: "Vision Lab", description: "Independent project: Vision Lab with Python and FastAPI.", technologies: ["Python", "FastAPI"], url: null, kind: "independent", evidence: "Independent project: Vision Lab with Python and FastAPI." }],
  technicalSkills: [{ name: "Python", evidence: "Independent project: Vision Lab with Python and FastAPI." }],
  suggestedJobTitles: ["Junior Python Developer"], experienceLevel: null, experienceLevelEvidence: null,
};

vi.mock("@/lib/resume-extraction", () => ({
  extractResumeText: vi.fn(async () => {
    if (state.extractionFailure) throw new Error("No selectable text was found.");
    return { text: state.extracted };
  }),
  ResumeExtractionError: class ResumeExtractionError extends Error { code = "unsupported"; },
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { access_token: "synthetic-user-token" } }, error: null }) },
    functions: { invoke: state.invoke },
    storage: { from: () => ({ upload: state.upload, download: state.download }) },
    rpc: state.createResume,
    from: (table: string) => ({
      select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table === "candidate_profiles" ? state.profile : table === "resumes" ? state.resumeLookup : null, error: null }) }), maybeSingle: async () => ({ data: table === "candidate_profiles" ? state.profile : table === "resumes" ? state.resumeLookup : null, error: null }) }) }),
      upsert: state.profileWrite,
    }),
  },
}));
vi.mock("@/features/agent/data", () => ({
  invokeMessage: async (_error: unknown, fallback: string) => fallback,
  messageFor: (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback,
  useAccount: () => ({ id: "owner-id", email: "account@example.test" }),
  useProfile: () => ({ data: state.profile, isPending: false, error: state.profileError }),
  useResumes: () => ({ data: state.resumes, isPending: false, error: null }),
  useRefreshWorkspace: () => state.refresh,
}));

beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal("fetch", state.localParse);
  state.profile = null;
  state.profileError = null;
  state.resumes = [];
  state.resumeLookup = null;
  state.extractionFailure = false;
  state.extracted = "Taylor Example\nEmail: taylor@example.test\nUniversity of Michigan — BS Zoology\nIndependent project: Vision Lab with Python and FastAPI.";
  state.profileWrite.mockReset().mockImplementation(async (payload: Record<string, unknown>) => {
    state.profile = payload;
    return { error: null };
  });
  state.upload.mockReset().mockResolvedValue({ error: null });
  state.createResume.mockReset().mockResolvedValue({ data: { id: "resume-new" }, error: null });
  state.invoke.mockReset().mockResolvedValue({ data: { proposal }, error: null });
  state.localParse.mockReset().mockResolvedValue(new Response(JSON.stringify({ proposal }), { status: 200 }));
  state.download.mockReset();
  state.refresh.mockReset().mockResolvedValue(undefined);
});

function renderOnboarding() {
  return render(<MemoryRouter><ResumeOnboardingPage /></MemoryRouter>);
}

async function prepareUploadedProposal() {
  renderOnboarding();
  const file = new File(["source document"], "taylor.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText("Original résumé"), { target: { files: [file] } });
  expect(await screen.findByText(/Résumé text extracted successfully/)).toBeInTheDocument();
  expect(screen.queryByLabelText("Searchable résumé text")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "View or edit extracted text" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button", { name: "Extract profile details" })).toBeDisabled();
  expect(state.invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: /I consent to sending this résumé text to Anthropic/ }));
  fireEvent.click(screen.getByRole("button", { name: "Extract profile details" }));
  await screen.findByRole("heading", { name: "Contact details" });
  return file;
}

it("requires explicit confirmation, preserves the original, and keeps project work separate from employment", async () => {
  const file = await prepareUploadedProposal();
  expect(state.profileWrite).not.toHaveBeenCalled();
  const confirm = screen.getByRole("button", { name: "Confirm and save profile" });
  expect(confirm).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /I reviewed these details/ }));
  fireEvent.click(confirm);

  await waitFor(() => expect(state.profileWrite).toHaveBeenCalled());
  expect(state.upload).toHaveBeenCalledWith(expect.stringMatching(/^owner-id\//), file, expect.objectContaining({ upsert: false }));
  expect(state.createResume).toHaveBeenCalledWith("create_resume_version", expect.objectContaining({ p_resume_text: state.extracted, p_original_filename: "taylor.pdf" }));
  expect(state.profileWrite).toHaveBeenCalledWith(expect.objectContaining({
    full_name: "Taylor Example", contact_email: "taylor@example.test", employment: [],
    education: [expect.objectContaining({ institution: "University of Michigan", verified: false, source: "resume_import" })],
    projects: [expect.objectContaining({ name: "Vision Lab", kind: "independent", verified: false, source: "resume_import" })],
  }));
});

it("saves only user-selected independent projects and renders the saved projects after profile reload", async () => {
  const diagnostic = vi.spyOn(console, "info").mockImplementation(() => undefined);
  const first = { name: "Vision Coach", description: "Independent project: Vision Coach built with Python and OpenCV.", technologies: ["Python", "OpenCV"], url: "https://example.test/vision", kind: "independent" as const, evidence: "Independent project: Vision Coach built with Python and OpenCV. https://example.test/vision" };
  const second = { name: "Career Helper", description: "Independent project: Career Helper developed with TypeScript and React.", technologies: ["TypeScript", "React"], url: "https://example.test/career", kind: "independent" as const, evidence: "Independent project: Career Helper developed with TypeScript and React. https://example.test/career" };
  const multiProjectProposal = { ...proposal, projects: [first, second] };
  state.extracted = `Taylor Example\ntaylor@example.test\nUniversity of Michigan — BS Zoology\nIndependent project: Vision Lab with Python and FastAPI.\n${first.evidence}\n${second.evidence}`;
  state.localParse.mockResolvedValue(new Response(JSON.stringify({ proposal: multiProjectProposal }), { status: 200 }));
  await prepareUploadedProposal();
  expect(JSON.stringify(diagnostic.mock.calls)).toContain("selectedProjects");
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain("Vision Coach");

  const suggestions = screen.getAllByRole("checkbox", { name: /^Add / });
  expect(suggestions).toHaveLength(3); // Education and two independent projects.
  fireEvent.click(suggestions[2]!);
  fireEvent.click(screen.getByRole("checkbox", { name: /I reviewed these details/ }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and save profile" }));

  await waitFor(() => expect(state.profileWrite).toHaveBeenCalled());
  expect(state.refresh).toHaveBeenCalled();
  const saved = state.profileWrite.mock.calls[0]?.[0] as Record<string, unknown>;
  expect(saved.employment).toEqual([]);
  expect(saved.projects).toEqual([expect.objectContaining({
    name: "Vision Coach", kind: "independent", technologies: ["Python", "OpenCV"], verified: false, source: "resume_import",
  })]);

  render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  expect(screen.getByLabelText("Name")).toHaveValue("Vision Coach");
  expect(screen.getByLabelText("Project type")).toHaveValue("independent");
  expect(screen.getByLabelText("Technologies")).toHaveValue("Python, OpenCV");
  expect(screen.queryByDisplayValue("Career Helper")).not.toBeInTheDocument();
  expect(JSON.stringify(diagnostic.mock.calls)).toContain('"projects":1');
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain("Career Helper");
  diagnostic.mockRestore();
});

it("lets users correct an experience category without losing its source fields or technologies", async () => {
  const evidence = "Volunteer Lab Assistant at Community Support Clinic, 2021–2022. Used Python for sample analysis.";
  state.extracted = `Taylor Example\ntaylor@example.test\nUniversity of Michigan — BS Zoology\nIndependent project: Vision Lab with Python and FastAPI.\n${evidence}`;
  const experienceProposal = {
    ...proposal,
    employment: [{ employer: "Community Support Clinic", title: "Lab Assistant", start: "2021", end: "2022", summary: "Used Python for sample analysis.", evidence, experienceType: "unknown" as const, technologies: ["Python"] }],
  };
  state.localParse.mockResolvedValue(new Response(JSON.stringify({ proposal: experienceProposal }), { status: 200 }));
  await prepareUploadedProposal();

  const category = screen.getByLabelText("Experience category");
  expect(category).toHaveValue("unknown");
  fireEvent.change(category, { target: { value: "volunteer" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I reviewed these details/ }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and save profile" }));

  await waitFor(() => expect(state.profileWrite).toHaveBeenCalled());
  const saved = state.profileWrite.mock.calls[0]?.[0] as Record<string, unknown>;
  expect(saved.employment).toEqual([expect.objectContaining({
    organization: "Community Support Clinic", title: "Lab Assistant", start: "2021", end: "2022",
    summary: "Used Python for sample analysis.", technologies: ["Python"], experience_type: "volunteer", evidence, verified: false,
  })]);

  render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  expect(screen.getByLabelText("Experience category")).toHaveValue("volunteer");
  expect(screen.getByLabelText("Source description")).toHaveValue("Used Python for sample analysis.");
  expect(screen.getAllByLabelText("Technologies")[0]).toHaveValue("Python");
  expect(screen.getAllByLabelText("Start")[1]).toHaveValue("2021");
  expect(screen.getAllByLabelText("End")[1]).toHaveValue("2022");
});

it("clearly flags rejected extraction fields and keeps a partial proposal behind explicit confirmation", async () => {
  state.localParse.mockResolvedValue(new Response(JSON.stringify({ proposal, incomplete: true, incompleteFields: ["projects[1]"] }), { status: 200 }));
  renderOnboarding();
  fireEvent.change(screen.getByLabelText("Original résumé"), { target: { files: [new File(["source"], "sample.txt", { type: "text/plain" })] } });
  await screen.findByText(/Résumé text extracted successfully/);
  fireEvent.click(screen.getByRole("checkbox", { name: /I consent to sending this résumé text/ }));
  fireEvent.click(screen.getByRole("button", { name: "Extract profile details" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Some suggestions \(1 field or record\) could not be validated and were discarded/);
  expect(state.profileWrite).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Confirm and save profile" })).toBeDisabled();
});

it("does not dispatch a duplicate profile extraction when the action is clicked repeatedly", async () => {
  let finishLocal: ((response: Response) => void) | undefined;
  let finishRemote: ((result: { data: { proposal: typeof proposal }; error: null }) => void) | undefined;
  state.localParse.mockImplementation(() => new Promise((resolve) => { finishLocal = resolve; }));
  state.invoke.mockImplementation(() => new Promise((resolve) => { finishRemote = resolve; }));
  renderOnboarding();
  fireEvent.change(screen.getByLabelText("Original résumé"), { target: { files: [new File(["source"], "sample.txt", { type: "text/plain" })] } });
  await screen.findByText(/Résumé text extracted successfully/);
  fireEvent.click(screen.getByRole("checkbox", { name: /I consent to sending this résumé text/ }));
  const extractButton = screen.getByRole("button", { name: "Extract profile details" });
  act(() => {
    extractButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    extractButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await waitFor(() => expect(state.localParse.mock.calls.length + state.invoke.mock.calls.length).toBe(1));
  if (state.localParse.mock.calls.length) finishLocal?.(new Response(JSON.stringify({ proposal }), { status: 200 }));
  else finishRemote?.({ data: { proposal }, error: null });
  await screen.findByRole("heading", { name: "Contact details" });
});

it("explains local inference timeouts and provider failures with retry guidance", async () => {
  for (const [status, expected] of [
    [504, /reached its time limit.*retry or continue manually/i],
    [502, /Ollama is unavailable.*make sure Ollama is running/i],
    [422, /could not be verified against the résumé.*continue manually/i],
  ] as const) {
    state.localParse.mockResolvedValueOnce(new Response(JSON.stringify({ error: "Synthetic provider diagnostic" }), { status }));
    const view = renderOnboarding();
    fireEvent.change(screen.getByLabelText("Original résumé"), { target: { files: [new File(["source"], "sample.txt", { type: "text/plain" })] } });
    await screen.findByText(/Résumé text extracted successfully/);
    fireEvent.click(screen.getByRole("checkbox", { name: /I consent to sending this résumé text/ }));
    fireEvent.click(screen.getByRole("button", { name: "Extract profile details" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(expected);
    view.unmount();
  }
});

it("preserves confirmed fields and lets the user skip possible duplicate résumé records", async () => {
  state.profile = {
    user_id: "owner-id", updated_at: "2026-12-01T00:00:00Z", full_name: "Confirmed Name", contact_email: "confirmed@example.test",
    phone: "", portfolio_url: "", github_url: "", linkedin_url: "", preferred_location: "Los Angeles", preferred_titles: [],
    technical_skills: [], experience_level: null, search_mode: "both", education: [{ institution: "University of Michigan", program: "BS Zoology", verified: true }],
    employment: [], certifications: [], projects: [{ name: "Vision Lab", description: "Older confirmed project", technologies: ["Python"], verified: true }], minimum_salary: null, maximum_salary: null, salary_currency: "USD", work_authorization: "", max_commute_minutes: null,
  };
  await prepareUploadedProposal();
  expect(screen.getByDisplayValue("Confirmed Name")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Use résumé value: Taylor Example/ })).toBeInTheDocument();
  expect(screen.getByText(/Your existing profile and job preferences stay in place by default/)).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: /Conflicts to review/ })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: /Already represented in your profile/ })).toBeInTheDocument();
  expect(screen.getByText(/keep existing information for 2 matched record/)).toBeInTheDocument();
  const projectSummary = screen.getAllByText(/Vision Lab/)[0]!;
  expect(projectSummary.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(projectSummary);
  expect(screen.getByRole("combobox", { name: "Import action for project-0" })).toHaveValue("skip");
  expect(screen.queryByRole("combobox", { name: "Import action for education-0" })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("checkbox", { name: /I reviewed these details/ }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and save profile" }));
  await waitFor(() => expect(state.profileWrite).toHaveBeenCalled());
  const saved = state.profileWrite.mock.calls[0]?.[0] as Record<string, unknown>;
  expect(saved.full_name).toBe("Confirmed Name");
  expect(saved.contact_email).toBe("confirmed@example.test");
  expect(saved.education).toHaveLength(1);
  expect(saved.education).toEqual([expect.objectContaining({ institution: "University of Michigan", verified: true })]);
  expect(saved.projects).toEqual(state.profile?.projects);
});

it("lets an existing user skip onboarding without saving or overwriting their profile", async () => {
  state.profile = { user_id: "owner-id", updated_at: "2026-12-01T00:00:00Z" };
  renderOnboarding();
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  expect(state.profileWrite).not.toHaveBeenCalled();
  expect(state.createResume).not.toHaveBeenCalled();
});

it("supports importing an existing immutable résumé category without uploading or creating another version", async () => {
  state.resumes = [{ id: "resume-ai-v2", label: "AI/ML Engineer", category: "AI/ML Engineer", version: 2, resume_text: state.extracted, object_path: "owner-id/private.pdf", original_filename: "private.pdf" }];
  renderOnboarding();
  fireEvent.change(screen.getByLabelText("Saved résumé"), { target: { value: "resume-ai-v2" } });
  expect(screen.queryByLabelText("Searchable résumé text")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: /I consent to sending this résumé text to Anthropic/ }));
  fireEvent.click(screen.getByRole("button", { name: "Extract profile details" }));
  await screen.findByRole("heading", { name: "Contact details" });
  fireEvent.click(screen.getByRole("checkbox", { name: /I reviewed these details/ }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and save profile" }));
  await waitFor(() => expect(state.profileWrite).toHaveBeenCalled());
  expect(state.upload).not.toHaveBeenCalled();
  expect(state.createResume).not.toHaveBeenCalled();
});

it("reuses cached suggestions but redetects duplicates against the latest profile", async () => {
  const resumeText = state.extracted;
  state.resumes = [{ id: "resume-cached", label: "AI/ML Engineer", category: "AI/ML Engineer", version: 2, resume_text: resumeText, object_path: null, original_filename: null }];
  const first = renderOnboarding();
  fireEvent.change(screen.getByLabelText("Saved résumé"), { target: { value: "resume-cached" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I consent to sending this résumé text/ }));
  fireEvent.click(screen.getByRole("button", { name: "Extract profile details" }));
  await screen.findByRole("heading", { name: "Résumé profile suggestions" });
  expect(state.localParse).toHaveBeenCalledTimes(1);
  first.unmount();

  state.profile = {
    user_id: "owner-id", updated_at: "2026-12-27T00:00:00Z", full_name: "Taylor Example", contact_email: "taylor@example.test",
    preferred_titles: [], technical_skills: [], education: [{ institution: "University of Michigan", program: "BS Zoology", verified: true }],
    employment: [], certifications: [], projects: [{ name: "Vision Lab", description: "Independent project: Vision Lab with Python and FastAPI.", technologies: ["Python", "FastAPI"], kind: "independent", verified: true }],
  };
  renderOnboarding();
  fireEvent.change(screen.getByLabelText("Saved résumé"), { target: { value: "resume-cached" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I consent to sending this résumé text/ }));
  fireEvent.click(screen.getByRole("button", { name: "Extract profile details" }));

  expect(await screen.findByText(/Reused validated suggestions.*Duplicate checks were refreshed/)).toBeInTheDocument();
  expect(state.localParse).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: /Already represented in your profile \(2\)/ })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: /New information/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Reanalyze résumé" }));
  await waitFor(() => expect(state.localParse).toHaveBeenCalledTimes(2));
});

it("requires renewed Anthropic consent after résumé text is edited", async () => {
  renderOnboarding();
  fireEvent.click(screen.getByRole("button", { name: "View or edit extracted text" }));
  fireEvent.change(screen.getByLabelText("Searchable résumé text"), { target: { value: state.extracted } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I consent to sending this résumé text to Anthropic/ }));
  expect(screen.getByRole("button", { name: "Extract profile details" })).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Searchable résumé text"), { target: { value: `${state.extracted}\nAdditional note` } });
  expect(screen.getByRole("checkbox", { name: /I consent to sending this résumé text to Anthropic/ })).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Extract profile details" })).toBeDisabled();
  expect(state.invoke).not.toHaveBeenCalled();
});

it("recovers an ambiguous résumé-version retry by finding the owner’s existing object path", async () => {
  state.resumeLookup = { id: "resume-already-created" };
  state.createResume.mockResolvedValue({ data: null, error: { code: "23505" } });
  const file = await prepareUploadedProposal();
  fireEvent.click(screen.getByRole("checkbox", { name: /I reviewed these details/ }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and save profile" }));
  await waitFor(() => expect(state.profileWrite).toHaveBeenCalled());
  expect(state.upload).toHaveBeenCalledWith(expect.stringMatching(/^owner-id\//), file, expect.objectContaining({ upsert: false }));
  expect(state.createResume).toHaveBeenCalledTimes(1);
});

it("allows manual correction after document extraction fails without saving empty searchable text", async () => {
  state.extractionFailure = true;
  renderOnboarding();
  fireEvent.change(screen.getByLabelText("Original résumé"), { target: { files: [new File(["scan"], "scan.pdf", { type: "application/pdf" })] } });
  expect(await screen.findByRole("alert")).toHaveTextContent("No selectable text was found");
  expect(screen.getByRole("button", { name: "View or edit extracted text" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: "Extract profile details" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Searchable résumé text"), { target: { value: state.extracted } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I consent to sending this résumé text to Anthropic/ }));
  fireEvent.click(screen.getByRole("button", { name: "Extract profile details" }));
  await screen.findByRole("heading", { name: "Contact details" });
  expect(state.profileWrite).not.toHaveBeenCalled();
});

it("blocks profile import when private profile loading fails instead of treating the account as new", () => {
  state.profileError = new Error("offline");
  renderOnboarding();
  expect(screen.getByRole("alert")).toHaveTextContent("Could not load these records");
  expect(screen.queryByLabelText("Original résumé")).not.toBeInTheDocument();
  expect(state.profileWrite).not.toHaveBeenCalled();
});
