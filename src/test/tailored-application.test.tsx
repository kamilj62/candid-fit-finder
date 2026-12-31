import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { jsPDFOptions } from "jspdf";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import TailoredApplication from "@/components/TailoredApplication";
import type { Job } from "@/components/JobCard";

const { invoke, saveWord, savePdf, openPrint } = vi.hoisted(() => ({
  invoke: vi.fn(),
  saveWord: vi.fn<(blob: Blob, filename: string) => void>(),
  savePdf: vi.fn<(contents: ArrayBuffer, filename?: string) => void>(),
  openPrint: vi.fn(() => true),
}));

vi.mock("@/lib/cover-letter-print", () => ({ openCoverLetterPrintView: openPrint }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke } },
}));
vi.mock("file-saver", () => ({ default: saveWord }));
vi.mock("jspdf", async (importOriginal) => {
  const { default: JsPDF } = await importOriginal<typeof import("jspdf")>();
  return {
    default: function (options: jsPDFOptions) {
      const pdf = new JsPDF(options);
      return Object.assign(pdf, {
        save(filename?: string) {
          savePdf(pdf.output("arraybuffer"), filename);
          return pdf;
        },
      });
    },
  };
});

it("keeps résumé downloads and sends the selected cover letter to browser print", async () => {
  const job: Job = {
    title: "Backend Engineer",
    company: "Example Labs",
    location: "Remote",
    fitScore: 85,
    reasons: ["Python"],
    gaps: [],
    recommendation: "apply",
  };
  const resume = "Taylor Example\nBuilt Python services.";
  const letter = "Dear Example Labs Hiring Team,\n\nSincerely,\n林小梅";
  invoke.mockResolvedValueOnce({
    data: {
      resume: "# Taylor Example\nBuilt Python services.\n\n![Untrusted remote image](https://images.example.test/track.png)",
      cover_letter: letter,
    },
    error: null,
  });
  render(<TailoredApplication job={job} resume={resume} />);

  fireEvent.click(screen.getByRole("button", { name: "Tailor Resume & Cover Letter" }));
  expect(await screen.findByRole("heading", { name: "Taylor Example" })).toBeInTheDocument();
  expect(screen.queryByRole("img", { name: "Untrusted remote image" })).not.toBeInTheDocument();
  expect(screen.getByText(/Dear Example Labs Hiring Team,/)).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith("tailor-application", { body: { job, resume } });
  expect(saveWord).not.toHaveBeenCalled();
  expect(savePdf).not.toHaveBeenCalled();

  const resumeToolbar = screen.getByText("Tailored Resume").parentElement;
  const coverToolbar = screen.getByText("Cover Letter").parentElement;
  if (!resumeToolbar || !coverToolbar) throw new Error("Expected document export buttons");
  fireEvent.click(within(coverToolbar).getByRole("button", { name: "Print cover letter" }));
  expect(openPrint).toHaveBeenCalledWith(letter);
  expect(savePdf).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledTimes(1);
  fireEvent.click(within(resumeToolbar).getByRole("button", { name: "Word" }));
  fireEvent.click(within(resumeToolbar).getByRole("button", { name: "PDF" }));

  await waitFor(() => {
    expect(saveWord).toHaveBeenCalledWith(expect.any(Blob), "backend-engineer-resume.docx");
    expect(savePdf).toHaveBeenCalledWith(expect.any(ArrayBuffer), "backend-engineer-resume.pdf");
  }, { timeout: 5000 });
  const [wordBlob] = saveWord.mock.calls[0];
  const [pdfBuffer] = savePdf.mock.calls[0];
  expect(wordBlob.type).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  expect(wordBlob.size).toBeGreaterThan(0);
  expect(new TextDecoder().decode(pdfBuffer.slice(0, 5))).toBe("%PDF-");
});

it("explains deterministic assisted drafts without framing them as failed AI output", async () => {
  invoke.mockResolvedValueOnce({
    data: { resume: "Review your original experience.", cover_letter: "Dear Hiring Team,", generation_mode: "deterministic_assisted" },
    error: null,
  });
  render(<TailoredApplication job={{ title: "Coordinator", company: "Example", location: "Remote", fitScore: 70, reasons: [], gaps: [], recommendation: "maybe" }} resume="Taylor Example" />);
  fireEvent.click(screen.getByRole("button", { name: "Tailor Resume & Cover Letter" }));
  expect(await screen.findByRole("note")).toHaveTextContent("deterministic template");
  expect(screen.getByRole("note")).toHaveTextContent("does not add qualifications or accomplishments");
});

it("links to the candidate profile when manual drafting requires a name", async () => {
  invoke.mockResolvedValueOnce({
    data: null,
    error: { context: Response.json({ code: "applicant_name_required" }, { status: 409 }) },
  });
  const job: Job = { title: "Engineer", company: "Example", location: "Remote", fitScore: 70, reasons: [], gaps: [], recommendation: "maybe" };
  render(<MemoryRouter><TailoredApplication job={job} resume="Résumé heading" /></MemoryRouter>);

  fireEvent.click(screen.getByRole("button", { name: "Tailor Resume & Cover Letter" }));
  const prompt = await screen.findByRole("alert");
  expect(within(prompt).getByRole("link", { name: "Update your profile" })).toHaveAttribute("href", "/profile");
  expect(screen.queryByText("Cover Letter", { exact: true })).not.toBeInTheDocument();
});
