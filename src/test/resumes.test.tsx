import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import ResumesPage from "@/features/agent/resumes";
import { readResumeProposalCache, writeResumeProposalCache } from "@/features/agent/resume-proposal-cache";

const mocks = vi.hoisted(() => ({
  extractResumeText: vi.fn(),
  upload: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  refresh: vi.fn(),
  resumes: [] as Array<Record<string, unknown>>,
  remove: vi.fn(),
  list: vi.fn(),
  download: vi.fn(),
  signedUrl: vi.fn(),
}));

vi.mock("@/lib/resume-extraction", () => ({
  extractResumeText: mocks.extractResumeText,
  MAX_RESUME_FILE_SIZE: 8 * 1024 * 1024,
  MAX_RESUME_TEXT_LENGTH: 20_000,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: { from: () => ({ upload: mocks.upload, remove: mocks.remove, list: mocks.list, download: mocks.download, createSignedUrl: mocks.signedUrl }) },
    rpc: mocks.rpc,
    from: vi.fn(),
  },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/features/agent/data", () => ({
  messageFor: (_error: unknown, fallback: string) => fallback,
  useAccount: () => ({ id: "owner-id", email: "owner@example.test" }),
  useRefreshWorkspace: () => mocks.refresh,
  useResumes: () => ({ data: mocks.resumes.filter((resume) => !resume.archived_at && !resume.deletion_pending_at), isPending: false, error: null }),
  useAllResumes: () => ({ data: mocks.resumes, isPending: false, error: null }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.upload.mockResolvedValue({ error: null });
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  mocks.refresh.mockResolvedValue(undefined);
  mocks.resumes = [];
  mocks.remove.mockResolvedValue({ error: null });
  mocks.list.mockResolvedValue({ data: [{ name: "original.pdf" }, { name: "second.pdf" }], error: null });
  mocks.download.mockResolvedValue({ data: new Blob(["document"]), error: null });
  mocks.signedUrl.mockResolvedValue({ data: { signedUrl: "https://private.example.test/signed" }, error: null });
});

function renderPage() {
  return render(<MemoryRouter><ResumesPage /></MemoryRouter>);
}

function openUploadForm() {
  fireEvent.click(screen.getByRole("button", { name: "Upload résumé" }));
}

const savedResume = (overrides: Record<string, unknown> = {}) => ({
  id: "resume-v1", user_id: "owner-id", series_id: "family-1", version: 1,
  label: "Software Engineer", category: "Software Engineer", resume_text: "Synthetic original text",
  object_path: "owner-id/original.pdf", original_filename: "original.pdf", created_at: "2026-12-01T00:00:00Z",
  is_default: false, archived_at: null, deletion_pending_at: null, ...overrides,
});

it("shows latest active family versions first and keeps upload collapsed until requested", () => {
  mocks.resumes = [
    savedResume({ id: "resume-v1", version: 1, created_at: "2026-12-01T00:00:00Z" }),
    savedResume({ id: "resume-v2", version: 2, label: "Software Engineer", resume_text: "New version", created_at: "2026-12-10T00:00:00Z", is_default: true }),
    savedResume({ id: "archived-v1", series_id: "archived-family", label: "Old résumé", archived_at: "2026-12-11T00:00:00Z" }),
  ];
  renderPage();

  expect(screen.getByText(/Latest active version 2/)).toBeInTheDocument();
  expect(screen.getByText(/Archived · unavailable for new searches and applications/)).toBeInTheDocument();
  expect(screen.queryByLabelText("Original file (optional)")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Upload résumé" }));
  expect(screen.getByLabelText("Original file (optional)")).toBeInTheDocument();
});

it("previews private originals through a short-lived signed URL and offers download", async () => {
  mocks.resumes = [savedResume()];
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "Preview résumé" }));
  expect(await screen.findByTitle("Preview Software Engineer")).toHaveAttribute("src", "https://private.example.test/signed");
  expect(mocks.signedUrl).toHaveBeenCalledWith("owner-id/original.pdf", 300);
  fireEvent.click(screen.getByRole("button", { name: "Download original" }));
  await waitFor(() => expect(mocks.download).toHaveBeenCalledWith("owner-id/original.pdf"));
});

it("creates updated versions from the selected active version and can rename the family or change its default", async () => {
  mocks.resumes = [
    savedResume({ id: "resume-v1", version: 1, is_default: true }),
    savedResume({ id: "resume-v2", version: 2, label: "Software Engineer", is_default: false }),
  ];
  mocks.extractResumeText.mockResolvedValue({ text: "New immutable source text" });
  renderPage();

  fireEvent.click(screen.getByRole("button", { name: "Rename / category" }));
  fireEvent.change(screen.getByLabelText("Résumé name"), { target: { value: "Backend Engineer" } });
  fireEvent.change(screen.getByLabelText("Category"), { target: { value: "Software Engineer" } });
  fireEvent.click(screen.getByRole("button", { name: "Save details" }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("update_resume_family_metadata", {
    p_resume_id: "resume-v2", p_label: "Backend Engineer", p_category: "Software Engineer",
  }));

  fireEvent.click(screen.getByText("View version history"));
  fireEvent.click(screen.getAllByRole("button", { name: "Set as default" })[0]!);
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("set_default_resume", { p_resume_id: "resume-v2" }));

  fireEvent.click(screen.getByRole("button", { name: "Upload updated version" }));
  fireEvent.change(screen.getByLabelText("Original file (optional)"), { target: { files: [new File(["new"], "v3.txt", { type: "text/plain" })] } });
  await screen.findByText(/Résumé text extracted successfully/);
  fireEvent.click(screen.getByRole("button", { name: "Save new immutable version" }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("create_resume_version", expect.objectContaining({
    p_previous_id: "resume-v2", p_resume_text: "New immutable source text",
  })));
});

it("archives referenced families instead of deleting historical application material", async () => {
  mocks.resumes = [savedResume()];
  mocks.rpc.mockResolvedValue({ data: { action: "archived", reference_count: 1 }, error: null });
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "Delete résumé" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));

  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("begin_resume_family_delete", { p_resume_id: "resume-v1" }));
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Résumé archived instead of deleted" }));
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalledWith("finalize_resume_family_delete", expect.anything());
  expect(mocks.refresh).toHaveBeenCalled();
});

it("removes private files before finalizing permanent deletion of unreferenced versions", async () => {
  const cachedProposal = {
    ownerId: "owner-id", source: "Synthetic cached proposal source", provider: "ollama",
    parserRevision: "test-v1", parserConfigRevision: "test-config", result: { proposal: { projects: [] } },
  };
  await writeResumeProposalCache(cachedProposal);
  mocks.resumes = [savedResume(), savedResume({ id: "resume-v2", version: 2, object_path: "owner-id/second.pdf", original_filename: "second.pdf" })];
  mocks.rpc.mockImplementation(async (name: string) => name === "begin_resume_family_delete"
    ? { data: { action: "delete", files: [{ object_path: "owner-id/original.pdf" }, { object_path: "owner-id/second.pdf" }] }, error: null }
    : { data: true, error: null });
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "Delete résumé" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));

  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("finalize_resume_family_delete", { p_resume_id: "resume-v2" }));
  expect(mocks.remove).toHaveBeenCalledWith(["owner-id/original.pdf", "owner-id/second.pdf"]);
  expect(mocks.remove.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[1]!);
  expect(await readResumeProposalCache(cachedProposal)).toBeNull();
});

it("does not finalize deletion when the Storage API rejects the owner’s file removal", async () => {
  mocks.resumes = [savedResume()];
  mocks.rpc.mockImplementation(async (name: string) => name === "begin_resume_family_delete"
    ? { data: { action: "delete", files: [{ object_path: "owner-id/original.pdf" }] }, error: null }
    : { data: true, error: null });
  mocks.remove.mockResolvedValue({ error: new Error("Storage API rejected deletion") });
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "Delete résumé" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));

  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not finish résumé deletion" })));
  expect(mocks.remove).toHaveBeenCalledWith(["owner-id/original.pdf"]);
  expect(mocks.rpc).not.toHaveBeenCalledWith("finalize_resume_family_delete", expect.anything());
  expect(mocks.refresh).toHaveBeenCalled();
});

it("safely retries an interrupted partial Storage deletion by listing only files that remain", async () => {
  mocks.resumes = [savedResume()];
  let fileStillExists = true;
  let removeAttempts = 0;
  mocks.list.mockImplementation(async (_folder: string, options: { search?: string }) => ({
    data: fileStillExists && options.search === "original.pdf" ? [{ name: "original.pdf" }] : [], error: null,
  }));
  mocks.remove.mockImplementation(async () => {
    removeAttempts += 1;
    fileStillExists = false;
    return removeAttempts === 1 ? { error: new Error("storage request interrupted after deletion") } : { error: null };
  });
  mocks.rpc.mockImplementation(async (name: string) => name === "begin_resume_family_delete"
    ? { data: { action: "delete", files: [{ object_path: "owner-id/original.pdf" }] }, error: null }
    : { data: true, error: null });
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "Delete résumé" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not finish résumé deletion" })));
  expect(mocks.rpc).not.toHaveBeenCalledWith("finalize_resume_family_delete", expect.anything());

  fireEvent.click(screen.getByRole("button", { name: "Delete résumé" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("finalize_resume_family_delete", { p_resume_id: "resume-v1" }));
  expect(mocks.remove).toHaveBeenCalledTimes(1);
  expect(mocks.list).toHaveBeenCalledTimes(2);
});

it("keeps archived families available for safe deletion retry while hiding them from active actions", () => {
  mocks.resumes = [savedResume({ archived_at: "2026-12-11T00:00:00Z", deletion_pending_at: "2026-12-12T00:00:00Z" })];
  renderPage();
  expect(screen.queryByRole("button", { name: "Upload updated version" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Set as default" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Delete résumé" })).toBeInTheDocument();
});

function selectFile(name: string, text = "original document") {
  const file = new File([text], name, { type: "application/octet-stream" });
  fireEvent.change(screen.getByLabelText("Original file (optional)"), { target: { files: [file] } });
  return file;
}

it("populates editable searchable text, shows progress, and preserves the original uploaded file", async () => {
  let finishExtraction: ((result: { text: string }) => void) | undefined;
  mocks.extractResumeText.mockImplementation((_file: File, report: (progress: { message: string; current?: number; total?: number }) => void) => {
    report({ message: "Extracting PDF text · page 1 of 3", current: 1, total: 3 });
    return new Promise<{ text: string }>((resolve) => { finishExtraction = resolve; });
  });
  renderPage();
  openUploadForm();
  const file = selectFile("resume.pdf");

  expect(screen.getByRole("status")).toHaveTextContent("page 1 of 3");
  expect(screen.getByLabelText("PDF text extraction progress")).toHaveAttribute("max", "3");
  await act(async () => { finishExtraction?.({ text: "Verified Python experience" }); });
  expect(await screen.findByText(/Résumé text extracted successfully/)).toBeInTheDocument();
  expect(screen.queryByLabelText("Searchable text")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "View or edit extracted text" }));
  const textField = screen.getByLabelText("Searchable text");
  expect(textField).toHaveValue("Verified Python experience");
  fireEvent.change(textField, { target: { value: "Reviewed Python experience" } });
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Software résumé" } });
  fireEvent.change(screen.getByLabelText("Category"), { target: { value: "Software Engineer" } });
  fireEvent.click(screen.getByRole("button", { name: "Save original résumé" }));

  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("create_resume_version", expect.objectContaining({
    p_resume_text: "Reviewed Python experience",
    p_original_filename: "resume.pdf",
  })));
  expect(mocks.upload).toHaveBeenCalledWith(expect.stringMatching(/^owner-id\//), file, expect.objectContaining({ upsert: false }));
});

it("saves a successful extraction without opening or editing searchable text", async () => {
  mocks.extractResumeText.mockResolvedValue({ text: "Verified résumé experience" });
  renderPage();
  openUploadForm();
  const file = selectFile("resume.docx");
  expect(await screen.findByText(/Résumé text extracted successfully/)).toBeInTheDocument();
  expect(screen.queryByLabelText("Searchable text")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "AI Engineer résumé" } });
  fireEvent.change(screen.getByLabelText("Category"), { target: { value: "AI/ML Engineer" } });
  fireEvent.click(screen.getByRole("button", { name: "Save original résumé" }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("create_resume_version", expect.objectContaining({ p_resume_text: "Verified résumé experience" })));
  expect(mocks.upload).toHaveBeenCalledWith(expect.stringMatching(/^owner-id\//), file, expect.objectContaining({ upsert: false }));
});

it("keeps failed extraction visible and blocks save until the user enters searchable text", async () => {
  mocks.extractResumeText.mockRejectedValue(new Error("No selectable text was found; this PDF may be scanned."));
  renderPage();
  openUploadForm();
  const file = selectFile("scan.pdf");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Scanned résumé" } });
  fireEvent.change(screen.getByLabelText("Category"), { target: { value: "AI/ML Engineer" } });

  expect(await screen.findByRole("alert")).toHaveTextContent("original file is still selected");
  expect(screen.getByRole("button", { name: "View or edit extracted text" })).toHaveAttribute("aria-expanded", "true");
  const saveButton = screen.getByRole("button", { name: "Save original résumé" });
  expect(saveButton).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Searchable text"), { target: { value: "Manually verified text" } });
  expect(saveButton).toBeEnabled();
  fireEvent.click(saveButton);

  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("create_resume_version", expect.objectContaining({
    p_resume_text: "Manually verified text",
    p_original_filename: "scan.pdf",
  })));
  expect(mocks.upload).toHaveBeenCalledWith(expect.stringMatching(/^owner-id\//), file, expect.objectContaining({ upsert: false }));
});

it("ignores an older extraction result if the user selects another file", async () => {
  const pending: Array<(text: string) => void> = [];
  mocks.extractResumeText.mockImplementation(() => new Promise<{ text: string }>((resolve) => pending.push((text) => resolve({ text }))));
  renderPage();
  openUploadForm();
  selectFile("first.docx");
  selectFile("second.txt");
  pending[1]?.("Second file text");
  await screen.findByText(/Résumé text extracted successfully/);
  expect(screen.queryByLabelText("Searchable text")).not.toBeInTheDocument();
  pending[0]?.("Stale first file text");
  fireEvent.click(screen.getByRole("button", { name: "View or edit extracted text" }));
  expect(screen.getByLabelText("Searchable text")).toHaveValue("Second file text");
});

it("requires acknowledgment before saving a partial extraction", async () => {
  mocks.extractResumeText.mockResolvedValue({
    text: "Extracted page text",
    warning: "No selectable text was found on PDF page 2.",
  });
  renderPage();
  openUploadForm();
  const file = selectFile("mixed.pdf");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Mixed résumé" } });
  fireEvent.change(screen.getByLabelText("Category"), { target: { value: "Software Engineer" } });

  expect(await screen.findByRole("alert")).toHaveTextContent("PDF page 2");
  const saveButton = screen.getByRole("button", { name: "Save original résumé" });
  expect(saveButton).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /compared the extracted text/ }));
  expect(saveButton).toBeEnabled();
  fireEvent.click(saveButton);
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("create_resume_version", expect.objectContaining({ p_resume_text: "Extracted page text" })));
  expect(mocks.upload).toHaveBeenCalledWith(expect.stringMatching(/^owner-id\//), file, expect.objectContaining({ upsert: false }));
});
