import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import ApplicationsPage from "@/features/agent/applications";

const { invoke, rpc, from, openPrint } = vi.hoisted(() => ({
  invoke: vi.fn(), rpc: vi.fn(), from: vi.fn(), openPrint: vi.fn(() => true),
}));

vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke }, from, rpc } }));
vi.mock("@/lib/cover-letter-print", () => ({ openCoverLetterPrintView: openPrint }));

const original = {
  id: "resume-id", label: "Original résumé", version: 1, category: "Engineering",
  resume_text: "Original résumé text", is_default: true,
};
const application = {
  id: "application-id", revision: 4, status: "approved", draft_version: 2,
  resume_id: original.id, approved_resume_id: original.id, approved_at: "2026-12-26T12:00:00Z",
  approved_draft_version: 2, draft_resume: "Saved résumé draft", draft_cover_letter: "Saved letter",
  jobs: { id: "job-id", source: "Adzuna", title: "Engineer", company: "Example Labs" },
};

vi.mock("@/features/agent/data", async (load) => ({
  ...await load<typeof import("@/features/agent/data")>(),
  useAccount: () => ({ id: "owner-id" }),
  useApplications: () => ({ data: [application] }),
  useAllResumes: () => ({ data: [original] }),
  useRefreshWorkspace: () => vi.fn(),
  useResumes: () => ({ data: [original] }),
}));

it("prompts before redrafting and keeps existing materials and approval until the applicant saves changes", async () => {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    neq: vi.fn(() => query),
    order: vi.fn(() => query),
    then: (resolve: (result: { data: unknown[]; error: null }) => void) => resolve({ data: [], error: null }),
  };
  from.mockReturnValue(query);
  invoke.mockResolvedValueOnce({
    data: null,
    error: { context: Response.json({ code: "applicant_name_required" }, { status: 409 }) },
  }).mockResolvedValueOnce({
    data: { resume: "New résumé draft", cover_letter: "Sincerely,\nप्रज्ञा शर्मा" },
    error: null,
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><ApplicationsPage /></MemoryRouter>
    </QueryClientProvider>,
  );

  const generate = screen.getByRole("button", { name: "Generate draft from selected original" });
  fireEvent.click(generate);
  expect(await screen.findByRole("link", { name: "Update your profile" })).toHaveAttribute("href", "/profile");
  expect(invoke).toHaveBeenCalledWith("tailor-application", { body: { resumeId: original.id, job: application.jobs } });
  expect(screen.getByRole("textbox", { name: "Draft résumé" })).toHaveValue(application.draft_resume);
  expect(screen.getByRole("textbox", { name: "Draft cover letter" })).toHaveValue(application.draft_cover_letter);
  expect(screen.getByText(original.resume_text)).toBeInTheDocument();
  expect(screen.getByText(/Approved draft v2/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();

  const print = screen.getByRole("button", { name: "Print cover letter" });
  fireEvent.click(print);
  expect(openPrint).toHaveBeenLastCalledWith(application.draft_cover_letter);
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
  expect(rpc).not.toHaveBeenCalled();

  fireEvent.click(generate);
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Draft cover letter" })).toHaveValue("Sincerely,\nप्रज्ञा शर्मा"));
  fireEvent.click(print);
  expect(openPrint).toHaveBeenLastCalledWith("Sincerely,\nप्रज्ञा शर्मा");
  expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Record submission" })).toBeDisabled();
  expect(rpc).not.toHaveBeenCalled();
});
