import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import ResumesPage from "@/features/agent/resumes";

const mocks = vi.hoisted(() => ({
  extractResumeText: vi.fn(),
  upload: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/lib/resume-extraction", () => ({
  extractResumeText: mocks.extractResumeText,
  MAX_RESUME_FILE_SIZE: 8 * 1024 * 1024,
  MAX_RESUME_TEXT_LENGTH: 20_000,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: { from: () => ({ upload: mocks.upload }) },
    rpc: mocks.rpc,
    from: vi.fn(),
  },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/features/agent/data", () => ({
  messageFor: (_error: unknown, fallback: string) => fallback,
  useAccount: () => ({ id: "owner-id", email: "owner@example.test" }),
  useRefreshWorkspace: () => vi.fn(),
  useResumes: () => ({ data: [], isPending: false, error: null }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.upload.mockResolvedValue({ error: null });
  mocks.rpc.mockResolvedValue({ data: null, error: null });
});

function renderPage() {
  return render(<MemoryRouter><ResumesPage /></MemoryRouter>);
}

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
  fireEvent.click(screen.getByRole("button", { name: "Save original version" }));

  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("create_resume_version", expect.objectContaining({
    p_resume_text: "Reviewed Python experience",
    p_original_filename: "resume.pdf",
  })));
  expect(mocks.upload).toHaveBeenCalledWith(expect.stringMatching(/^owner-id\//), file, expect.objectContaining({ upsert: false }));
});

it("saves a successful extraction without opening or editing searchable text", async () => {
  mocks.extractResumeText.mockResolvedValue({ text: "Verified résumé experience" });
  renderPage();
  const file = selectFile("resume.docx");
  expect(await screen.findByText(/Résumé text extracted successfully/)).toBeInTheDocument();
  expect(screen.queryByLabelText("Searchable text")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "AI Engineer résumé" } });
  fireEvent.change(screen.getByLabelText("Category"), { target: { value: "AI/ML Engineer" } });
  fireEvent.click(screen.getByRole("button", { name: "Save original version" }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("create_resume_version", expect.objectContaining({ p_resume_text: "Verified résumé experience" })));
  expect(mocks.upload).toHaveBeenCalledWith(expect.stringMatching(/^owner-id\//), file, expect.objectContaining({ upsert: false }));
});

it("keeps failed extraction visible and blocks save until the user enters searchable text", async () => {
  mocks.extractResumeText.mockRejectedValue(new Error("No selectable text was found; this PDF may be scanned."));
  renderPage();
  const file = selectFile("scan.pdf");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Scanned résumé" } });
  fireEvent.change(screen.getByLabelText("Category"), { target: { value: "AI/ML Engineer" } });

  expect(await screen.findByRole("alert")).toHaveTextContent("original file is still selected");
  expect(screen.getByRole("button", { name: "View or edit extracted text" })).toHaveAttribute("aria-expanded", "true");
  const saveButton = screen.getByRole("button", { name: "Save original version" });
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
  const file = selectFile("mixed.pdf");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Mixed résumé" } });
  fireEvent.change(screen.getByLabelText("Category"), { target: { value: "Software Engineer" } });

  expect(await screen.findByRole("alert")).toHaveTextContent("PDF page 2");
  const saveButton = screen.getByRole("button", { name: "Save original version" });
  expect(saveButton).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /compared the extracted text/ }));
  expect(saveButton).toBeEnabled();
  fireEvent.click(saveButton);
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("create_resume_version", expect.objectContaining({ p_resume_text: "Extracted page text" })));
  expect(mocks.upload).toHaveBeenCalledWith(expect.stringMatching(/^owner-id\//), file, expect.objectContaining({ upsert: false }));
});
