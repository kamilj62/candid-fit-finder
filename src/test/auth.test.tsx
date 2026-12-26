import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import AuthGate from "@/features/agent/auth";
import { useAccount } from "@/features/agent/data";

const sdk = vi.hoisted(() => ({
  existingSession: null as Session | null,
  listener: null as ((event: AuthChangeEvent, session: Session | null) => void) | null,
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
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
      signOut: sdk.signOut,
    },
  },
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
  sdk.existingSession = null;
  sdk.listener = null;
});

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

it("prompts the user to confirm their email when signup does not yield a session", async () => {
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
  sdk.existingSession = session;
  workspace();

  expect(await screen.findByRole("heading", { name: "Private applications" })).toBeInTheDocument();
  const open = screen.getByRole("button", { name: "Open navigation" });
  expect(open).toHaveAttribute("aria-controls", "workspace-navigation");
  fireEvent.click(open);

  const navigation = screen.getByRole("dialog", { name: "Workspace navigation" });
  const close = screen.getByRole("button", { name: "Close navigation" });
  expect(navigation).toHaveAttribute("aria-modal", "true");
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

it("keeps useOutletContext connected while navigating between authenticated routes", async () => {
  sdk.existingSession = session;
  workspace();

  expect(await screen.findByRole("heading", { name: "Private applications" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "Résumés" }));
  expect(await screen.findByRole("heading", { name: `Private résumé owner ${session.user.id}` })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "Profile" }));
  expect(await screen.findByRole("heading", { name: "Private profile" })).toBeInTheDocument();
});
