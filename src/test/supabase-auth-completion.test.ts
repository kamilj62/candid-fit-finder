import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const authClient = vi.hoisted(() => ({
  listeners: [] as Array<(event: AuthChangeEvent, session: Session | null) => void>,
  currentSession: null as Session | null,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      onAuthStateChange: (listener: (event: AuthChangeEvent, session: Session | null) => void) => {
        authClient.listeners.push(listener);
        return { data: { subscription: { unsubscribe: () => {
          authClient.listeners = authClient.listeners.filter((registered) => registered !== listener);
        } } } };
      },
      getSession: async () => ({ data: { session: authClient.currentSession }, error: null }),
    },
  }),
}));

const session: Session = {
  access_token: "synthetic-access-token",
  refresh_token: "synthetic-refresh-token",
  token_type: "bearer",
  expires_in: 3600,
  user: {
    id: "00000000-0000-4000-8000-000000000019",
    email: "invited@example.test",
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: "2026-01-01T00:00:00Z",
  },
};

async function loadAuthCompletion() {
  vi.resetModules();
  vi.stubEnv("VITE_SUPABASE_URL", "https://synthetic.supabase.test");
  vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "synthetic-public-key");
  return await import("@/integrations/supabase/client");
}

beforeEach(() => {
  authClient.listeners = [];
  authClient.currentSession = null;
  sessionStorage.clear();
  window.history.replaceState({}, "", "/");
});

afterEach(() => vi.unstubAllEnvs());

it("marks only a verified invite callback session and removes callback credentials from history", async () => {
  window.history.replaceState({}, "", "/#access_token=synthetic-access-token&refresh_token=synthetic-refresh-token&type=invite");
  authClient.currentSession = session;
  const auth = await loadAuthCompletion();
  expect(authClient.listeners.length).toBeGreaterThan(0);
  authClient.listeners.forEach((listener) => listener("SIGNED_IN", session));

  expect(auth.hasPendingInvitationForUser(session.user.id)).toBe(true);
  expect(await auth.hasInvitationSession()).toBe(true);
  expect(await auth.hasPasswordRecoverySession()).toBe(false);
  expect(window.location.hash).toBe("");
  expect(sessionStorage.getItem("cff.auth-completion")).toContain("invite");
  expect(sessionStorage.getItem("cff.auth-completion")).not.toContain("synthetic-access-token");
});

it("does not turn an ordinary login into an invitation completion", async () => {
  authClient.currentSession = session;
  const auth = await loadAuthCompletion();
  authClient.listeners.forEach((listener) => listener("SIGNED_IN", session));

  expect(auth.hasPendingInvitationForUser(session.user.id)).toBe(false);
  expect(await auth.hasInvitationSession()).toBe(false);
});

it("keeps password recovery separate from invitations and binds both markers to the current user", async () => {
  authClient.currentSession = session;
  const auth = await loadAuthCompletion();
  authClient.listeners.forEach((listener) => listener("PASSWORD_RECOVERY", session));

  expect(await auth.hasPasswordRecoverySession()).toBe(true);
  expect(await auth.hasInvitationSession()).toBe(false);
  expect(auth.hasPendingInvitationForUser("00000000-0000-4000-8000-000000000020")).toBe(false);

  authClient.listeners.forEach((listener) => listener("SIGNED_OUT", null));
  expect(await auth.hasPasswordRecoverySession()).toBe(false);
});

it("waits for the one-time invitation callback session without accepting a stale login", async () => {
  window.history.replaceState({}, "", "/accept-invitation#access_token=synthetic-access-token&refresh_token=synthetic-refresh-token&type=invite");
  const auth = await loadAuthCompletion();
  const result = auth.waitForInvitationSession(1_000);
  authClient.currentSession = session;
  authClient.listeners.forEach((listener) => listener("SIGNED_IN", session));

  expect(await result).toBe(true);
  expect(await auth.hasInvitationSession()).toBe(true);
});
