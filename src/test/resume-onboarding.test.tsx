import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import ResumeOnboardingPage from "@/features/agent/resume-onboarding";

const state = vi.hoisted(() => ({
  profile: null as Record<string, unknown> | null,
  profileError: null as Error | null,
  resumes: [] as Array<Record<string, unknown>>,
  resumeLookup: null as Record<string, unknown> | null,
  profileWrite: vi.fn(), upload: vi.fn(), createResume: vi.fn(), invoke: vi.fn(), download: vi.fn(), refresh: vi.fn(),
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
  state.profile = null;
  state.profileError = null;
  state.resumes = [];
  state.resumeLookup = null;
  state.extractionFailure = false;
  state.extracted = "Taylor Example\nEmail: taylor@example.test\nUniversity of Michigan — BS Zoology\nIndependent project: Vision Lab with Python and FastAPI.";
  state.profileWrite.mockReset().mockResolvedValue({ error: null });
  state.upload.mockReset().mockResolvedValue({ error: null });
  state.createResume.mockReset().mockResolvedValue({ data: { id: "resume-new" }, error: null });
  state.invoke.mockReset().mockResolvedValue({ data: { proposal }, error: null });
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

it("preserves existing confirmed fields and exposes duplicate history as a separate optional item", async () => {
  state.profile = {
    user_id: "owner-id", updated_at: "2026-12-01T00:00:00Z", full_name: "Confirmed Name", contact_email: "confirmed@example.test",
    phone: "", portfolio_url: "", github_url: "", linkedin_url: "", preferred_location: "Los Angeles", preferred_titles: [],
    technical_skills: [], experience_level: null, search_mode: "both", education: [{ institution: "University of Michigan", program: "BS Zoology", verified: true }],
    employment: [], certifications: [], projects: [{ name: "Vision Lab", description: "Older confirmed project", technologies: ["Python"], verified: true }], minimum_salary: null, maximum_salary: null, salary_currency: "USD", work_authorization: "", max_commute_minutes: null,
  };
  await prepareUploadedProposal();
  expect(screen.getByLabelText("Full name")).toHaveValue("Confirmed Name");
  expect(screen.getByRole("button", { name: /Use résumé value: Taylor Example/ })).toBeInTheDocument();
  expect(screen.getAllByText(/similar item already exists/)).toHaveLength(2);
  expect(screen.getAllByRole("checkbox", { name: "Include this item" })[0]).not.toBeChecked();

  fireEvent.click(screen.getByRole("checkbox", { name: /I reviewed these details/ }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and save profile" }));
  await waitFor(() => expect(state.profileWrite).toHaveBeenCalled());
  const saved = state.profileWrite.mock.calls[0]?.[0] as Record<string, unknown>;
  expect(saved.full_name).toBe("Confirmed Name");
  expect(saved.contact_email).toBe("confirmed@example.test");
  expect(saved.education).toEqual(state.profile?.education);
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
