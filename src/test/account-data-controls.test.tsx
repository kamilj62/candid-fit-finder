import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, signInWithPassword, signOut, navigate } = vi.hoisted(() => ({
  invoke: vi.fn(),
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: { invoke },
    auth: { signInWithPassword, signOut },
  },
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }));

import { AccountDataControls } from "@/features/agent/account-data-controls";

beforeEach(() => {
  invoke.mockReset();
  signInWithPassword.mockReset().mockResolvedValue({ error: null });
  signOut.mockReset().mockResolvedValue({ error: null });
  navigate.mockReset();
  localStorage.clear();
  sessionStorage.clear();
});

describe("account data controls", () => {
  it("requires both the current password and exact DELETE confirmation", () => {
    render(<AccountDataControls email="tester@example.test" userId="synthetic-user" />);
    expect(screen.getByText(/Backups may retain data/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Permanently delete account" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Current password/), { target: { value: "synthetic-password" } });
    expect(screen.getByRole("button", { name: "Permanently delete account" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Type DELETE/), { target: { value: "DELETE" } });
    expect(screen.getByRole("button", { name: "Permanently delete account" })).toBeEnabled();
  });

  it("performs recent password verification before server deletion and clears current-device caches only after confirmation", async () => {
    localStorage.setItem("candid-fit-finder:search-preferences:v1:synthetic-user", "{}");
    sessionStorage.setItem("cff:resume-proposal:v1:synthetic-user:synthetic", "{}");
    invoke.mockResolvedValue({ data: { status: "deleted" }, error: null });
    render(<AccountDataControls email="tester@example.test" userId="synthetic-user" />);
    fireEvent.change(screen.getByLabelText(/Current password/), { target: { value: "synthetic-password" } });
    fireEvent.change(screen.getByLabelText(/Type DELETE/), { target: { value: "DELETE" } });
    fireEvent.click(screen.getByRole("button", { name: "Permanently delete account" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/", expect.objectContaining({ replace: true })));
    expect(signInWithPassword).toHaveBeenCalledWith({ email: "tester@example.test", password: "synthetic-password" });
    expect(invoke).toHaveBeenCalledWith("delete-account", { body: { confirmation: "DELETE" } });
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(localStorage.getItem("candid-fit-finder:search-preferences:v1:synthetic-user")).toBeNull();
    expect([...Array(sessionStorage.length)].map((_, index) => sessionStorage.key(index)))
      .not.toContain("cff:resume-proposal:v1:synthetic-user:synthetic");
  });

  it("keeps the account signed in and explains pending deletion while an agent run drains", async () => {
    invoke.mockResolvedValue({ data: { status: "pending", message: "An active agent run is finishing." }, error: null });
    render(<AccountDataControls email="tester@example.test" userId="synthetic-user" />);
    fireEvent.change(screen.getByLabelText(/Current password/), { target: { value: "synthetic-password" } });
    fireEvent.change(screen.getByLabelText(/Type DELETE/), { target: { value: "DELETE" } });
    fireEvent.click(screen.getByRole("button", { name: "Permanently delete account" }));
    expect(await screen.findByRole("status")).toHaveTextContent("An active agent run is finishing");
    expect(signOut).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
