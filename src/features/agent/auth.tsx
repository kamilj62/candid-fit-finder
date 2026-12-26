import { useEffect, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Session } from "@supabase/supabase-js";
import { NavLink, Outlet } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";

const pages = [
  ["/", "Dashboard"],
  ["/find", "Find Jobs"],
  ["/saved", "Saved Jobs"],
  ["/applications", "Applications"],
  ["/resumes", "Résumés"],
  ["/profile", "Profile"],
  ["/settings", "Settings"],
];

function SignIn() {
  const [signUp, setSignUp] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setFailure("");
    try {
      const credentials = { email: email.trim(), password };
      const result = signUp
        ? await supabase.auth.signUp({
          ...credentials, options: { emailRedirectTo: `${window.location.origin}/` },
        })
        : await supabase.auth.signInWithPassword(credentials);
      if (result.error) throw result.error;
      if (signUp && !result.data.session) setMessage("Check your email for a confirmation link, then sign in.");
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Authentication failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-md px-4 py-16">
      <h1 className="font-mono text-2xl font-bold">Candid Fit Finder</h1>
      <p className="mt-2 text-sm text-muted-foreground">Search real jobs and manage your application drafts privately.</p>
      <form onSubmit={submit} className="mt-6 space-y-4 rounded-lg border bg-card p-5">
        <h2 className="font-mono text-lg font-semibold">{signUp ? "Create account" : "Sign in"}</h2>
        <label className="block space-y-1 text-sm">
          <span>Email</span>
          <Input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label className="block space-y-1 text-sm">
          <span>Password</span>
          <Input required type="password" autoComplete={signUp ? "new-password" : "current-password"}
            value={password} onChange={(event) => setPassword(event.target.value)} />
        </label>
        {message && <p role="status" className="text-sm text-primary">{message}</p>}
        {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        <Button type="submit" className="w-full" disabled={busy}>{signUp ? "Create account" : "Sign in"}</Button>
        <Button type="button" variant="link" disabled={busy} onClick={() => {
          setSignUp(!signUp);
          setMessage("");
          setFailure("");
        }}>{signUp ? "Use an existing account" : "Create an account"}</Button>
      </form>
    </main>
  );
}

function Workspace({ session }: { session: Session }) {
  const { toast } = useToast();
  const cache = useQueryClient();
  const accountId = session.user.id;
  useEffect(() => () => cache.removeQueries({ queryKey: ["workspace", accountId] }), [cache, accountId]);
  const [signingOut, setSigningOut] = useState(false);
  async function signOut() {
    setSigningOut(true);
    try {
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) throw error;
    } catch {
      toast({ variant: "destructive", title: "Could not sign out", description: "Please try again." });
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <>
      <header className="border-b border-border bg-card">
        <div className="mx-auto max-w-6xl px-4 py-4">
          <div className="flex items-center justify-between gap-3">
            <NavLink to="/" className="font-mono font-semibold text-primary">Candid Fit Finder</NavLink>
            <Button variant="outline" size="sm" onClick={signOut} disabled={signingOut}>Sign out</Button>
          </div>
          <nav aria-label="Workspace" className="mt-3 flex flex-wrap gap-1">
            {pages.map(([path, label]) => (
              <NavLink key={path} end={path === "/"} to={path}
                className={({ isActive }) => `rounded-md px-2.5 py-2 text-sm ${isActive
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"}`}>
                {label}
              </NavLink>
            ))}
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8 sm:py-12">
        <Outlet context={session} />
      </main>
    </>
  );
}

export default function AuthGate() {
  const [session, setSession] = useState<Session | null>();
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_event, currentSession) => setSession(currentSession));
    return () => data.subscription.unsubscribe();
  }, []);

  if (session === undefined) return <main className="p-6 text-sm text-muted-foreground" role="status">Loading your account…</main>;
  if (!session) return <SignIn />;
  return <Workspace key={session.user.id} session={session} />;
}
