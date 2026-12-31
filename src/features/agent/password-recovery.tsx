import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  clearInvitationSession,
  clearPasswordRecoverySession,
  hasInvitationSession,
  hasPasswordRecoverySession,
  markInvitationSession,
  supabase,
  waitForInvitationSession,
  waitForPasswordRecoverySession,
} from "@/integrations/supabase/client";

function RecoveryShell({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-8 sm:px-6">
      <section className="w-full max-w-[420px] rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-8" aria-labelledby="recovery-title">
        <Link to="/" className="mb-8 inline-flex min-h-11 items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
          <img src="/compass-logo.svg" alt="" aria-hidden="true" className="size-10 rounded-xl" />
          <span><span className="block text-sm font-semibold tracking-tight text-foreground">Candidate Fit Finder</span><span className="block text-xs text-muted-foreground">Your AI career navigator</span></span>
        </Link>
        <h1 id="recovery-title" className="text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{description}</p>
        <div className="mt-6">{children}</div>
      </section>
    </main>
  );
}

export function PasswordResetRequestPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [failure, setFailure] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailure("");
    setSent(false);
    try {
      const redirectTo = new URL("/reset-password", window.location.origin).toString();
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo });
      if (error) throw error;
      setSent(true);
    } catch {
      // Keep the error generic so the response never reveals whether an account exists.
      setFailure("We couldn’t process that request right now. Please try again later.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <RecoveryShell title="Reset your password" description="Enter the email address associated with your account. We’ll send a secure reset link if an account matches.">
      <form onSubmit={submit} className="space-y-4">
        <label htmlFor="recovery-email" className="block space-y-1.5 text-sm font-medium text-foreground">Email
          <Input id="recovery-email" required type="email" autoComplete="email" inputMode="email" autoCapitalize="none" spellCheck={false} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" className="mt-1.5 h-11 rounded-lg bg-white" disabled={busy} />
        </label>
        {sent && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm leading-5 text-emerald-800">If an account matches this email, password reset instructions will be sent. Check your inbox and spam folder.</p>}
        {failure && <p role="alert" className="text-sm leading-5 text-destructive">{failure}</p>}
        <Button type="submit" className="h-11 w-full rounded-lg bg-primary font-semibold text-primary-foreground hover:bg-primary/90" disabled={busy}>
          {busy ? <><LoaderCircle className="mr-2 size-4 animate-spin" aria-hidden="true" />Sending…</> : <>Send reset link<ArrowRight className="ml-2 size-4" aria-hidden="true" /></>}
        </Button>
      </form>
      <Link to="/" className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"><ArrowLeft className="size-4" aria-hidden="true" />Back to sign in</Link>
    </RecoveryShell>
  );
}

function invitationLinkMessage(): string {
  const params = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const code = params.get("error_code") ?? hash.get("error_code");
  if (code === "otp_expired") return "This invitation has expired. Ask the person who invited you to send a new invitation.";
  return "This invitation link is invalid, expired, or has already been used. Ask the person who invited you to send a new invitation.";
}

function removeAuthCallbackCredentials(): void {
  window.history.replaceState({}, document.title, window.location.pathname);
}

export function InvitationAcceptancePage() {
  const navigate = useNavigate();
  const [checking, setChecking] = useState(true);
  const [allowed, setAllowed] = useState(false);
  const [linkMessage, setLinkMessage] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [complete, setComplete] = useState(false);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const tokenHash = params.get("token_hash");
    const callbackType = params.get("type");

    async function establishSession() {
      if (tokenHash !== null) {
        if (callbackType !== "invite" || tokenHash.length > 512 || tokenHash.length === 0) {
          removeAuthCallbackCredentials();
          if (active) {
            setLinkMessage(invitationLinkMessage());
            setChecking(false);
          }
          return;
        }
        try {
          const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "invite" });
          removeAuthCallbackCredentials();
          if (error || !data.session || !data.user) throw error ?? new Error("Invitation session unavailable");
          markInvitationSession(data.user.id);
          if (active) {
            setAllowed(await hasInvitationSession());
            setChecking(false);
          }
          return;
        } catch {
          removeAuthCallbackCredentials();
          if (active) {
            setLinkMessage(invitationLinkMessage());
            setChecking(false);
          }
          return;
        }
      }

      const valid = await waitForInvitationSession();
      if (!active) return;
      setAllowed(valid);
      if (!valid) setLinkMessage(invitationLinkMessage());
      setChecking(false);
    }

    void establishSession();
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !allowed) return;
    setFailure("");
    if (password.length < 8) {
      setFailure("Choose a password with at least 8 characters.");
      return;
    }
    if (password !== confirmation) {
      setFailure("The passwords don’t match. Check both fields and try again.");
      return;
    }
    setBusy(true);
    try {
      if (!await hasInvitationSession()) {
        setAllowed(false);
        setLinkMessage(invitationLinkMessage());
        return;
      }
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      clearInvitationSession();
      setComplete(true);
    } catch {
      setFailure("We couldn’t complete this invitation. The link may have expired or already been used. Ask for a new invitation.");
    } finally {
      setBusy(false);
    }
  }

  if (checking) return <main className="grid min-h-screen place-items-center bg-background px-4 text-sm text-muted-foreground" role="status"><LoaderCircle className="mr-2 size-4 animate-spin" aria-hidden="true" />Verifying your invitation…</main>;

  return (
    <RecoveryShell title={complete ? "Invitation accepted" : allowed ? "Set your password" : "Invitation unavailable"} description={complete ? "Your account is ready. Continue to your private workspace." : allowed ? "Choose a password to finish setting up the account connected to this invitation." : linkMessage}>
      {complete ? <>
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm leading-5 text-emerald-800">Your invitation was accepted and your password was set.</p>
        <Button type="button" className="mt-4 h-11 w-full rounded-lg bg-primary font-semibold text-primary-foreground hover:bg-primary/90" onClick={() => navigate("/", { replace: true })}>Continue to workspace<ArrowRight className="ml-2 size-4" aria-hidden="true" /></Button>
      </> : allowed ? <form onSubmit={submit} className="space-y-4">
        <label htmlFor="invite-password" className="block space-y-1.5 text-sm font-medium text-foreground">Create password
          <Input id="invite-password" required type="password" autoComplete="new-password" minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1.5 h-11 rounded-lg bg-white" disabled={busy} />
        </label>
        <label htmlFor="invite-password-confirm" className="block space-y-1.5 text-sm font-medium text-foreground">Confirm password
          <Input id="invite-password-confirm" required type="password" autoComplete="new-password" minLength={8} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} className="mt-1.5 h-11 rounded-lg bg-white" disabled={busy} />
        </label>
        {failure && <p role="alert" className="text-sm leading-5 text-destructive">{failure}</p>}
        <Button type="submit" className="h-11 w-full rounded-lg bg-primary font-semibold text-primary-foreground hover:bg-primary/90" disabled={busy}>
          {busy ? <><LoaderCircle className="mr-2 size-4 animate-spin" aria-hidden="true" />Setting password…</> : "Accept invitation"}
        </Button>
      </form> : <Link to="/" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">Return to sign in<ArrowRight className="size-4" aria-hidden="true" /></Link>}
      {!complete && <Link to="/" className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"><ArrowLeft className="size-4" aria-hidden="true" />Back to sign in</Link>}
    </RecoveryShell>
  );
}

function recoveryLinkMessage(): string {
  const params = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const code = params.get("error_code") ?? hash.get("error_code");
  if (code === "otp_expired") return "This password reset link has expired. Request a new link to continue.";
  return "This password reset link is invalid, expired, or has already been used. Request a new link to continue.";
}

export function PasswordRecoveryPage() {
  const navigate = useNavigate();
  const [checking, setChecking] = useState(true);
  const [allowed, setAllowed] = useState(false);
  const [linkMessage, setLinkMessage] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [complete, setComplete] = useState(false);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void waitForPasswordRecoverySession(4_000, controller.signal).then((valid) => {
      if (!active) return;
      setAllowed(valid);
      if (!valid) setLinkMessage(recoveryLinkMessage());
      setChecking(false);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !allowed) return;
    setFailure("");
    if (password.length < 8) {
      setFailure("Choose a password with at least 8 characters.");
      return;
    }
    if (password !== confirmation) {
      setFailure("The passwords don’t match. Check both fields and try again.");
      return;
    }
    setBusy(true);
    try {
      const stillValid = await hasPasswordRecoverySession();
      if (!stillValid) {
        setAllowed(false);
        setLinkMessage(recoveryLinkMessage());
        return;
      }
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      clearPasswordRecoverySession();
      setComplete(true);
    } catch {
      setFailure("We couldn’t update your password. The reset link may have expired or already been used. Request a new link and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (checking) return <main className="grid min-h-screen place-items-center bg-background px-4 text-sm text-muted-foreground" role="status"><LoaderCircle className="mr-2 size-4 animate-spin" aria-hidden="true" />Checking your secure reset link…</main>;

  return (
    <RecoveryShell title={complete ? "Password updated" : allowed ? "Choose a new password" : "Reset link unavailable"} description={complete ? "Your password has been changed. Your profile, résumés, and application history are unchanged." : allowed ? "Choose a new password for your Candidate Fit Finder account." : linkMessage}>
      {complete ? <>
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm leading-5 text-emerald-800">Your password was updated successfully.</p>
        <Button type="button" className="mt-4 h-11 w-full rounded-lg bg-primary font-semibold text-primary-foreground hover:bg-primary/90" onClick={() => navigate("/", { replace: true })}>Continue to sign in<ArrowRight className="ml-2 size-4" aria-hidden="true" /></Button>
      </> : allowed ? <form onSubmit={submit} className="space-y-4">
        <label htmlFor="new-password" className="block space-y-1.5 text-sm font-medium text-foreground">New password
          <Input id="new-password" required type="password" autoComplete="new-password" minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1.5 h-11 rounded-lg bg-white" disabled={busy} />
        </label>
        <label htmlFor="confirm-password" className="block space-y-1.5 text-sm font-medium text-foreground">Confirm new password
          <Input id="confirm-password" required type="password" autoComplete="new-password" minLength={8} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} className="mt-1.5 h-11 rounded-lg bg-white" disabled={busy} />
        </label>
        {failure && <p role="alert" className="text-sm leading-5 text-destructive">{failure}</p>}
        <Button type="submit" className="h-11 w-full rounded-lg bg-primary font-semibold text-primary-foreground hover:bg-primary/90" disabled={busy}>
          {busy ? <><LoaderCircle className="mr-2 size-4 animate-spin" aria-hidden="true" />Updating…</> : "Update password"}
        </Button>
      </form> : <Link to="/forgot-password" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">Request a new reset link<ArrowRight className="size-4" aria-hidden="true" /></Link>}
      {!complete && <Link to="/" className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"><ArrowLeft className="size-4" aria-hidden="true" />Back to sign in</Link>}
    </RecoveryShell>
  );
}
