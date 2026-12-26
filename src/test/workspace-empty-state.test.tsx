import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { Dashboard } from "@/features/agent/workspace-pages";

const data = vi.hoisted(() => ({
  profile: { data: null, isPending: false, error: null },
  resumes: { data: [], isPending: false, error: null },
  matches: { data: [], isPending: false, error: null },
  applications: { data: [], isPending: false, error: null },
  agentResults: { data: [], isPending: false, error: null },
}));

vi.mock("@/features/agent/data", () => ({
  useProfile: () => data.profile,
  useResumes: () => data.resumes,
  useMatches: () => data.matches,
  useApplications: () => data.applications,
  useAgentResults: () => data.agentResults,
  useRefreshWorkspace: () => vi.fn(),
  useAccount: () => ({ id: "new-account", email: "new@example.test" }),
  messageFor: (_error: unknown, fallback: string) => fallback,
  invokeMessage: async (_error: unknown, fallback: string) => fallback,
  resumeLabel: () => "Original résumé",
}));

beforeEach(() => {
  data.profile = { data: null, isPending: false, error: null };
  data.resumes = { data: [], isPending: false, error: null };
  data.matches = { data: [], isPending: false, error: null };
  data.applications = { data: [], isPending: false, error: null };
  data.agentResults = { data: [], isPending: false, error: null };
});

it("renders the authenticated overview for a new account without a profile or résumés", () => {
  render(<MemoryRouter><Dashboard /></MemoryRouter>);

  expect(screen.getByRole("heading", { name: "Your career overview" })).toBeInTheDocument();
  expect(screen.getByText("Your recommendations will appear here after your first job search.")).toBeInTheDocument();
  expect(screen.getByText("Résumé series").parentElement).toHaveTextContent("0");
  expect(screen.getByRole("link", { name: /Open AI Agent/ })).toBeInTheDocument();
});
