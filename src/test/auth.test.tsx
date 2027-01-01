import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AuthGate from "@/features/agent/auth";
import { useAccount } from "@/features/agent/data";

const sdk = vi.hoisted(() => ({
  existingSession: null as Session | null,
  listener: null as ((event: AuthChangeEvent, session: Session | null) => void) | null,
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
  hasPendingInvitationForUser: vi.fn(),
  hasInvitationErrorCallback: vi.fn(),
  signOut: vi.fn(),
  unsubscribe: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      onAuthStateChange: (listener: typeof sdk.listener) => {
        sdk.listener = listener;
        listener?.("INITIAL_SESSION", sdk.existingSession);
        return { data: { subscription: { unsubscribe: sdk.unsubscribe } } };
      },
      signInWithPassword: sdk.signInWithPassword,
      signUp: sdk.signUp,
      getSession: vi.fn(),
      signOut: sdk.signOut,
    },
  },
  hasPendingInvitationForUser: sdk.hasPendingInvitationForUser,
  hasInvitationErrorCallback: sdk.hasInvitationErrorCallback,
}));

const session: Session = {
  access_token: "fixture-token", refresh_token: "fixture-refresh", token_type: "bearer", expires_in: 3600,
  user: {
    id: "00000000-0000-4000-8000-000000000001", email: "user@example.test", aud: "authenticated",
    app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z",
  },
};

function ResumesRoute() {
  const user = useAccount();
  return <h1>Private résumé owner {user.id}</h1>;
}

function workspace(cache = new QueryClient()) {
  return render(
    <QueryClientProvider client={cache}>
      <MemoryRouter initialEntries={["/applications"]}>
        <Routes>
          <Route path="/accept-invitation" element={<h1>Invitation setup</h1>} />
          <Route element={<AuthGate />}>
            <Route path="/applications" element={<h1>Private applications</h1>} />
            <Route path="/resumes" element={<ResumesRoute />} />
            <Route path="/profile" element={<h1>Private profile</h1>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("VITE_PRIVATE_BETA", "true");
  sdk.hasPendingInvitationForUser.mockReturnValue(false);
  sdk.hasInvitationErrorCallback.mockReturnValue(false);
  sdk.existingSession = null;
  sdk.listener = null;
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("protects a direct private route and opens it after a successful sign-in", async () => {
  sdk.signInWithPassword.mockImplementation(async () => {
    sdk.listener?.("SIGNED_IN", session);
    return { data: { session }, error: null };
  });
  workspace();

  expect(screen.queryByRole("heading", { name: "Private applications" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "user@example.test" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "fixture-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("heading", { name: "Private applications" })).toBeInTheDocument();
  expect(sdk.signInWithPassword).toHaveBeenCalledWith({ email: "user@example.test", password: "fixture-password" });
});

it("hides public registration and explains invitation-only access in private-beta mode", () => {
  workspace();
  expect(screen.getByRole("note")).toHaveTextContent("Private beta access is invitation only");
  expect(screen.queryByRole("button", { name: "Create an account" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
});

it("preserves public registration only when explicitly configured outside private beta", async () => {
  vi.stubEnv("VITE_PRIVATE_BETA", "false");
  sdk.signUp.mockResolvedValue({ data: { session: null }, error: null });
  workspace();

  fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "user@example.test" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "fixture-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Check your email");
  expect(screen.queryByRole("heading", { name: "Private applications" })).not.toBeInTheDocument();
  expect(sdk.signUp).toHaveBeenCalledWith(expect.objectContaining({
    email: "user@example.test", options: { emailRedirectTo: `${window.location.origin}/` },
  }));
});

it("offers password recovery and keeps it separate from public account creation", () => {
  vi.stubEnv("VITE_PRIVATE_BETA", "false");
  workspace();

  expect(screen.getByRole("link", { name: "Forgot password?" })).toHaveAttribute("href", "/forgot-password");
  fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
  expect(screen.queryByRole("link", { name: "Forgot password?" })).not.toBeInTheDocument();
});

it("redirects an authenticated invited user to password setup before private routes render", async () => {
  sdk.existingSession = session;
  sdk.hasPendingInvitationForUser.mockReturnValue(true);
  workspace();
  expect(await screen.findByRole("heading", { name: "Invitation setup" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Private applications" })).not.toBeInTheDocument();
});

it("routes invitation callback errors to the safe invitation message screen", async () => {
  sdk.hasInvitationErrorCallback.mockReturnValue(true);
  window.history.replaceState({}, "", "/applications?type=invite&error_code=otp_expired");
  workspace();
  expect(await screen.findByRole("heading", { name: "Invitation setup" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
});

it("restores a persisted session and removes private cache entries on sign-out", async () => {
  sdk.existingSession = session;
  sdk.signOut.mockImplementation(async () => {
    sdk.listener?.("SIGNED_OUT", null);
    return { error: null };
  });
  const cache = new QueryClient();
  const key = ["workspace", session.user.id, "applications"];
  const agentKey = ["workspace", session.user.id, "agent-results"];
  cache.setQueryData(key, ["private fixture"]);
  cache.setQueryData(agentKey, ["private agent result"]);
  workspace(cache);

  expect(await screen.findByRole("heading", { name: "Private applications" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
  expect(sdk.signOut).toHaveBeenCalledWith({ scope: "local" });
  expect(cache.getQueryData(key)).toBeUndefined();
  expect(cache.getQueryData(agentKey)).toBeUndefined();
});

it("opens accessible mobile navigation, traps keyboard focus, and closes with Escape", async () => {
  vi.stubGlobal("innerWidth", 320);
  sdk.existingSession = session;
  workspace();

  expect(await screen.findByRole("heading", { name: "Private applications" })).toBeInTheDocument();
  const open = screen.getByRole("button", { name: "Open navigation" });
  vi.spyOn(open, "getClientRects").mockReturnValue([new DOMRect(0, 0, 40, 40)] as unknown as DOMRectList);
  expect(document.getElementById("workspace-navigation")).toHaveAttribute("inert");
  expect(open).toHaveAttribute("aria-controls", "workspace-navigation");
  fireEvent.click(open);

  const navigation = screen.getByRole("dialog", { name: "Workspace navigation" });
  const close = screen.getByRole("button", { name: "Close navigation" });
  expect(navigation).toHaveAttribute("aria-modal", "true");
  expect(navigation).not.toHaveAttribute("inert");
  expect(screen.getByRole("main").parentElement).toHaveAttribute("inert");
  expect(close).toHaveFocus();
  expect(screen.getByRole("link", { name: "Profile" })).toBeInTheDocument();

  const first = screen.getAllByRole("link", { name: "Candidate Fit Finder overview" })[0];
  first.focus();
  fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
  expect(screen.getByRole("button", { name: "Sign out" })).toHaveFocus();
  fireEvent.keyDown(screen.getByRole("button", { name: "Sign out" }), { key: "Tab" });
  expect(first).toHaveFocus();

  close.focus();
  fireEvent.keyDown(close, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Workspace navigation" })).not.toBeInTheDocument();
  expect(open).toHaveFocus();

  fireEvent.click(open);
  fireEvent.click(screen.getByRole("link", { name: "Profile" }));
  expect(await screen.findByRole("heading", { name: "Private profile" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: "Workspace navigation" })).not.toBeInTheDocument();
});

it("unlocks the workspace when an open mobile drawer crosses the desktop breakpoint", async () => {
  vi.stubGlobal("innerWidth", 393);
  const media = new EventTarget() as MediaQueryList;
  vi.stubGlobal("matchMedia", vi.fn(() => media));
  sdk.existingSession = session;
  workspace();

  const open = await screen.findByRole("button", { name: "Open navigation" });
  fireEvent.click(open);
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(document.body.style.overflow).toBe("hidden");

  vi.stubGlobal("innerWidth", 768);
  act(() => media.dispatchEvent(new Event("change")));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByRole("main").parentElement).not.toHaveAttribute("inert");
  expect(document.body.style.overflow).toBe("");

  vi.stubGlobal("innerWidth", 393);
  act(() => media.dispatchEvent(new Event("change")));
  await waitFor(() => expect(document.getElementById("workspace-navigation")).toHaveAttribute("inert"));
  expect(open).toHaveAttribute("aria-expanded", "false");
});

it("keeps useOutletContext connected while navigating between authenticated routes", async () => {
  sdk.existingSession = session;
  workspace();

  expect(await screen.findByRole("heading", { name: "Private applications" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "Résumés" }));
  expect(await screen.findByRole("heading", { name: `Private résumé owner ${session.user.id}` })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "Profile" }));
  expect(await screen.findByRole("heading", { name: "Private profile" })).toBeInTheDocument();
});
