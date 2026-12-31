import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { InvitationAcceptancePage, PasswordRecoveryPage, PasswordResetRequestPage } from "@/features/agent/password-recovery";

const auth = vi.hoisted(() => ({
  resetPasswordForEmail: vi.fn(),
  updateUser: vi.fn(),
  verifyOtp: vi.fn(),
  hasPasswordRecoverySession: vi.fn(),
  waitForPasswordRecoverySession: vi.fn(),
  clearPasswordRecoverySession: vi.fn(),
  hasInvitationSession: vi.fn(),
  waitForInvitationSession: vi.fn(),
  markInvitationSession: vi.fn(),
  clearInvitationSession: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { resetPasswordForEmail: auth.resetPasswordForEmail, updateUser: auth.updateUser, verifyOtp: auth.verifyOtp } },
  hasPasswordRecoverySession: auth.hasPasswordRecoverySession,
  waitForPasswordRecoverySession: auth.waitForPasswordRecoverySession,
  clearPasswordRecoverySession: auth.clearPasswordRecoverySession,
  hasInvitationSession: auth.hasInvitationSession,
  waitForInvitationSession: auth.waitForInvitationSession,
  markInvitationSession: auth.markInvitationSession,
  clearInvitationSession: auth.clearInvitationSession,
}));

function renderRecovery(path: string, page: "request" | "update" | "invite") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/forgot-password" element={<PasswordResetRequestPage />} />
        <Route path="/reset-password" element={page === "update" ? <PasswordRecoveryPage /> : <PasswordResetRequestPage />} />
        <Route path="/accept-invitation" element={page === "invite" ? <InvitationAcceptancePage /> : <h1>Unexpected route</h1>} />
        <Route path="/" element={<h1>Sign in</h1>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  auth.hasPasswordRecoverySession.mockResolvedValue(true);
  auth.waitForPasswordRecoverySession.mockResolvedValue(true);
  auth.hasInvitationSession.mockResolvedValue(false);
  auth.waitForInvitationSession.mockResolvedValue(false);
  window.history.replaceState({}, "", "/");
});

it("requests a reset with the local callback and shows a generic confirmation", async () => {
  auth.resetPasswordForEmail.mockResolvedValue({ error: null });
  renderRecovery("/forgot-password", "request");
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "someone@example.test" } });
  fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

  expect(await screen.findByRole("status")).toHaveTextContent("If an account matches this email");
  expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("someone@example.test", {
    redirectTo: `${window.location.origin}/reset-password`,
  });
});

it("shows an account-neutral error when the reset request fails", async () => {
  auth.resetPasswordForEmail.mockRejectedValue(new Error("user not found"));
  renderRecovery("/forgot-password", "request");
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "someone@example.test" } });
  fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("We couldn’t process that request right now");
  expect(screen.queryByText(/user not found/i)).not.toBeInTheDocument();
});

it("rejects a password mismatch without calling Supabase", async () => {
  renderRecovery("/reset-password", "update");
  expect(await screen.findByRole("heading", { name: "Choose a new password" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: "secure-password-1" } });
  fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "secure-password-2" } });
  fireEvent.click(screen.getByRole("button", { name: "Update password" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("The passwords don’t match");
  expect(auth.updateUser).not.toHaveBeenCalled();
});

it("updates only through a valid recovery session and clears the recovery marker", async () => {
  auth.updateUser.mockResolvedValue({ error: null });
  renderRecovery("/reset-password", "update");
  expect(await screen.findByRole("heading", { name: "Choose a new password" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: "secure-password-1" } });
  fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "secure-password-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Update password" }));

  expect(await screen.findByRole("heading", { name: "Password updated" })).toBeInTheDocument();
  expect(auth.updateUser).toHaveBeenCalledWith({ password: "secure-password-1" });
  expect(auth.clearPasswordRecoverySession).toHaveBeenCalledOnce();
  expect(auth.waitForPasswordRecoverySession).toHaveBeenCalledOnce();
  expect(auth.hasPasswordRecoverySession).toHaveBeenCalledOnce();
});

it("keeps the loading state until a delayed recovery callback is validated", async () => {
  let resolveRecovery!: (valid: boolean) => void;
  auth.waitForPasswordRecoverySession.mockReturnValue(new Promise<boolean>((resolve) => {
    resolveRecovery = resolve;
  }));
  renderRecovery("/reset-password", "update");

  expect(screen.getByRole("status")).toHaveTextContent("Checking your secure reset link");
  expect(screen.queryByRole("heading", { name: "Reset link unavailable" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();

  resolveRecovery(true);
  expect(await screen.findByRole("heading", { name: "Choose a new password" })).toBeInTheDocument();
});

it("keeps invalid, expired, and previously used links out of the password form", async () => {
  auth.hasPasswordRecoverySession.mockResolvedValue(false);
  auth.waitForPasswordRecoverySession.mockResolvedValue(false);
  renderRecovery("/reset-password", "update");

  expect(await screen.findByRole("heading", { name: "Reset link unavailable" })).toBeInTheDocument();
  expect(screen.getByText(/invalid, expired, or has already been used/i)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /request a new reset link/i })).toBeInTheDocument();
  expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
  expect(auth.updateUser).not.toHaveBeenCalled();
});

it("identifies an expired Supabase recovery callback without exposing raw callback errors", async () => {
  window.history.replaceState({}, "", "/reset-password?error_code=otp_expired&error_description=private-detail");
  auth.hasPasswordRecoverySession.mockResolvedValue(false);
  auth.waitForPasswordRecoverySession.mockResolvedValue(false);
  renderRecovery("/reset-password", "update");

  expect(await screen.findByText(/This password reset link has expired/i)).toBeInTheDocument();
  expect(screen.queryByText(/private-detail/i)).not.toBeInTheDocument();
});

it("exchanges an invite token hash, establishes the invited account password, and clears only the invite marker", async () => {
  window.history.replaceState({}, "", "/accept-invitation?token_hash=synthetic-invite-token&type=invite");
  auth.verifyOtp.mockResolvedValue({ data: { session: { user: { id: "invited-user" } }, user: { id: "invited-user" } }, error: null });
  auth.hasInvitationSession.mockResolvedValue(true);
  auth.updateUser.mockResolvedValue({ error: null });
  renderRecovery("/accept-invitation?token_hash=synthetic-invite-token&type=invite", "invite");

  expect(await screen.findByRole("heading", { name: "Set your password" })).toBeInTheDocument();
  expect(auth.verifyOtp).toHaveBeenCalledWith({ token_hash: "synthetic-invite-token", type: "invite" });
  fireEvent.change(screen.getByLabelText("Create password"), { target: { value: "private-password-1" } });
  fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "private-password-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));

  expect(await screen.findByRole("heading", { name: "Invitation accepted" })).toBeInTheDocument();
  expect(auth.updateUser).toHaveBeenCalledWith({ password: "private-password-1" });
  expect(auth.markInvitationSession).toHaveBeenCalledWith("invited-user");
  expect(auth.clearInvitationSession).toHaveBeenCalledOnce();
  expect(auth.clearPasswordRecoverySession).not.toHaveBeenCalled();
});

it("rejects a normal authenticated session without an invitation marker", async () => {
  auth.hasInvitationSession.mockResolvedValue(false);
  renderRecovery("/accept-invitation", "invite");

  expect(await screen.findByRole("heading", { name: "Invitation unavailable" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Create password")).not.toBeInTheDocument();
  expect(auth.updateUser).not.toHaveBeenCalled();
});

it("does not let an invitation marker authorize password recovery", async () => {
  auth.hasInvitationSession.mockResolvedValue(true);
  auth.hasPasswordRecoverySession.mockResolvedValue(false);
  auth.waitForPasswordRecoverySession.mockResolvedValue(false);
  renderRecovery("/reset-password", "update");

  expect(await screen.findByRole("heading", { name: "Reset link unavailable" })).toBeInTheDocument();
  expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
  expect(auth.updateUser).not.toHaveBeenCalled();
});

it("rejects malformed invitation type and does not exchange its token", async () => {
  window.history.replaceState({}, "", "/accept-invitation?token_hash=synthetic-reset-token&type=recovery");
  renderRecovery("/accept-invitation?token_hash=synthetic-reset-token&type=recovery", "invite");

  expect(await screen.findByRole("heading", { name: "Invitation unavailable" })).toBeInTheDocument();
  expect(auth.verifyOtp).not.toHaveBeenCalled();
  expect(auth.updateUser).not.toHaveBeenCalled();
});

it("handles expired, invalid, reused and error-bearing invitation links without exposing callback details", async () => {
  window.history.replaceState({}, "", "/accept-invitation?error=access_denied&error_code=otp_expired&error_description=secret-error");
  renderRecovery("/accept-invitation?error=access_denied&error_code=otp_expired&error_description=secret-error", "invite");

  expect(await screen.findByRole("heading", { name: "Invitation unavailable" })).toBeInTheDocument();
  expect(screen.getByText(/invitation has expired/i)).toBeInTheDocument();
  expect(screen.queryByText(/secret-error/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Create password")).not.toBeInTheDocument();
  expect(auth.verifyOtp).not.toHaveBeenCalled();
  expect(auth.updateUser).not.toHaveBeenCalled();
});

it("treats a reused invitation token as unavailable and never submits a password update", async () => {
  window.history.replaceState({}, "", "/accept-invitation?error=access_denied&error_code=otp_expired&error_description=already-used");
  auth.hasInvitationSession.mockResolvedValue(false);
  renderRecovery("/accept-invitation?error=access_denied&error_code=otp_expired&error_description=already-used", "invite");

  expect(await screen.findByRole("heading", { name: "Invitation unavailable" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /return to sign in/i })).toBeInTheDocument();
  expect(screen.queryByLabelText("Create password")).not.toBeInTheDocument();
  expect(screen.queryByText(/already-used/i)).not.toBeInTheDocument();
  expect(auth.updateUser).not.toHaveBeenCalled();
});

it("requires password confirmation and a still-valid invitation session", async () => {
  auth.hasInvitationSession.mockResolvedValue(true);
  auth.waitForInvitationSession.mockResolvedValue(true);
  renderRecovery("/accept-invitation", "invite");
  expect(await screen.findByRole("heading", { name: "Set your password" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Create password"), { target: { value: "private-password-1" } });
  fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "different-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("passwords don’t match");
  expect(auth.updateUser).not.toHaveBeenCalled();

  auth.hasInvitationSession.mockResolvedValueOnce(false);
  fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "private-password-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));
  expect(await screen.findByText(/invitation link is invalid/i)).toBeInTheDocument();
  expect(auth.updateUser).not.toHaveBeenCalled();
});
