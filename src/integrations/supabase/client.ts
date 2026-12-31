import { createClient } from '@supabase/supabase-js';
import type { Database } from './types';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error("Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY before starting the app.");
}

type AuthCompletionFlow = 'invite' | 'recovery';
type AuthCompletionMarker = { flow: AuthCompletionFlow; userId: string };
const authCompletionKey = 'cff.auth-completion';

function isInvitationCallbackUrl(): boolean {
  if (typeof window === 'undefined') return false;
  const query = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const queryTokenHash = query.get('type') === 'invite' && Boolean(query.get('token_hash'));
  const fragmentSession = fragment.get('type') === 'invite' && Boolean(fragment.get('access_token')) && Boolean(fragment.get('refresh_token'));
  return queryTokenHash || fragmentSession;
}

function isPasswordRecoveryCallbackUrl(): boolean {
  if (typeof window === 'undefined') return false;
  const query = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const hasRecoverySession = (params: URLSearchParams) =>
    params.get('type') === 'recovery' && Boolean(params.get('access_token')) && Boolean(params.get('refresh_token'));
  return hasRecoverySession(query) || hasRecoverySession(fragment);
}

// Capture the invite callback before Supabase consumes and removes its URL tokens.
let invitationCallbackPending = isInvitationCallbackUrl();
// Supabase clears implicit-grant tokens before notifying listeners. Keep only
// a tab-local boolean so the recovery page can wait for that specific event.
let passwordRecoveryCallbackPending = isPasswordRecoveryCallbackUrl();

function writeAuthCompletion(flow: AuthCompletionFlow, userId: string): void {
  try {
    sessionStorage.setItem(authCompletionKey, JSON.stringify({ flow, userId } satisfies AuthCompletionMarker));
  } catch {
    // Completion fails closed if tab-scoped storage is unavailable.
  }
}

function readAuthCompletion(): AuthCompletionMarker | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(authCompletionKey) ?? 'null');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const marker = value as Partial<AuthCompletionMarker>;
    if ((marker.flow !== 'invite' && marker.flow !== 'recovery') || typeof marker.userId !== 'string') return null;
    return { flow: marker.flow, userId: marker.userId };
  } catch {
    return null;
  }
}

export function hasPendingInvitationForUser(userId: string): boolean {
  const marker = readAuthCompletion();
  return marker?.flow === 'invite' && marker.userId === userId;
}

export function hasInvitationErrorCallback(): boolean {
  if (typeof window === 'undefined') return false;
  const query = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  return (query.get('type') === 'invite' || fragment.get('type') === 'invite') &&
    Boolean(query.get('error_code') || query.get('error_description') || fragment.get('error_code') || fragment.get('error_description'));
}

export function markInvitationSession(userId: string): void {
  writeAuthCompletion('invite', userId);
}

export async function hasInvitationSession(): Promise<boolean> {
  const marker = readAuthCompletion();
  if (marker?.flow !== 'invite') return false;
  try {
    const { data, error } = await supabase.auth.getSession();
    return !error && data.session?.user.id === marker.userId;
  } catch {
    return false;
  }
}

export async function waitForInvitationSession(timeoutMs = 4_000): Promise<boolean> {
  if (await hasInvitationSession()) return true;
  if (!invitationCallbackPending) return await hasInvitationSession();
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    let unsubscribe = () => {};
    const finish = (valid: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(valid);
    };
    const timer = setTimeout(() => finish(false), Math.max(0, Math.min(timeoutMs, 5_000)));
    const subscription = supabase.auth.onAuthStateChange((_event, session) => {
      if (session && hasPendingInvitationForUser(session.user.id)) finish(true);
    });
    unsubscribe = () => subscription.data.subscription.unsubscribe();
    void hasInvitationSession().then((valid) => { if (valid) finish(true); });
  });
}

export function clearInvitationSession(): void {
  const marker = readAuthCompletion();
  if (marker?.flow === 'invite') clearAuthCompletion();
}

function clearAuthCompletion(): void {
  try {
    sessionStorage.removeItem(authCompletionKey);
  } catch {
    // The marker is tab-scoped and contains no credential or résumé data.
  }
}

export const supabase = createClient<Database>(supabaseUrl, supabasePublishableKey, {
  auth: {
    storage: localStorage,
    persistSession: true,
    autoRefreshToken: true,
  }
});

supabase.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY' && session) {
    passwordRecoveryCallbackPending = false;
    writeAuthCompletion('recovery', session.user.id);
  } else if (event === 'SIGNED_IN' && session && invitationCallbackPending) {
    invitationCallbackPending = false;
    writeAuthCompletion('invite', session.user.id);
    // The callback tokens are one-use credentials. Remove any remnants from
    // browser history after Supabase has accepted the session.
    if (typeof window !== 'undefined') window.history.replaceState({}, document.title, window.location.pathname);
  } else if (event === 'SIGNED_OUT' || event === 'USER_UPDATED') {
    passwordRecoveryCallbackPending = false;
    clearAuthCompletion();
  }
});

export async function hasPasswordRecoverySession(): Promise<boolean> {
  const marker = readAuthCompletion();
  if (marker?.flow !== 'recovery') return false;
  try {
    const { data, error } = await supabase.auth.getSession();
    return !error && data.session?.user.id === marker.userId;
  } catch {
    return false;
  }
}

export async function waitForPasswordRecoverySession(timeoutMs = 4_000, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (await hasPasswordRecoverySession()) return true;
  if (signal?.aborted) return false;
  if (!passwordRecoveryCallbackPending) return await hasPasswordRecoverySession();

  let cancelled = false;
  const receivedRecoveryEvent = await new Promise<boolean>((resolve) => {
    let settled = false;
    let subscription: { unsubscribe: () => void } | null = null;
    const finish = (valid: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      subscription?.unsubscribe();
      signal?.removeEventListener('abort', cancelWait);
      resolve(valid);
    };
    const cancelWait = () => {
      cancelled = true;
      finish(false);
    };
    const timer = setTimeout(() => finish(false), Math.max(0, Math.min(timeoutMs, 5_000)));
    signal?.addEventListener('abort', cancelWait, { once: true });
    const registration = supabase.auth.onAuthStateChange((event, session) => {
      if (event !== 'PASSWORD_RECOVERY' || !session) return;
      const marker = readAuthCompletion();
      finish(marker?.flow === 'recovery' && marker.userId === session.user.id);
    });
    subscription = registration.data.subscription;
    if (settled) subscription.unsubscribe();
    if (signal?.aborted) cancelWait();

    // Close the gap if the global listener recorded recovery just before this
    // subscription was installed.
    if (!settled) void hasPasswordRecoverySession().then((valid) => { if (valid) finish(true); });
  });

  if (!receivedRecoveryEvent && !cancelled) passwordRecoveryCallbackPending = false;
  if (cancelled || signal?.aborted) return false;
  return receivedRecoveryEvent && await hasPasswordRecoverySession();
}

export function clearPasswordRecoverySession(): void {
  const marker = readAuthCompletion();
  if (marker?.flow === 'recovery') clearAuthCompletion();
}
