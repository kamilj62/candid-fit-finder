import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, NavLink, Outlet } from "react-router-dom";
import type { Session } from "@supabase/supabase-js";
import {
  ArrowRight,
  Bookmark,
  BriefcaseBusiness,
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  Search,
  Settings2,
  Sparkles,
  Target,
  UserRound,
  X,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useIsMobile } from "@/hooks/use-mobile";
import { useToast } from "@/hooks/use-toast";
import { hasInvitationErrorCallback, hasPendingInvitationForUser, supabase } from "@/integrations/supabase/client";

const pages = [
  { to: "/", label: "Overview", icon: LayoutDashboard, end: true },
  { to: "/agent", label: "AI Agent", icon: Sparkles, end: false },
  { to: "/find", label: "Discover Jobs", icon: Search, end: false },
  { to: "/saved", label: "Saved Jobs", icon: Bookmark, end: false },
  { to: "/applications", label: "Applications", icon: BriefcaseBusiness, end: false },
  { to: "/resumes", label: "Résumés", icon: FileText, end: false },
  { to: "/profile", label: "Profile", icon: UserRound, end: false },
];

function Brand({ compact = false, inverse = false, onClick }: { compact?: boolean; inverse?: boolean; onClick?: () => void }) {
  return (
    <Link to="/" onClick={onClick} className="flex min-h-11 min-w-0 items-center gap-3" aria-label="Candidate Fit Finder overview">
      <img src="/compass-logo.svg" alt="" aria-hidden="true" className="size-10 shrink-0 rounded-xl shadow-sm" />
      {!compact && <span className="min-w-0"><span className={`block truncate text-sm font-semibold tracking-tight ${inverse ? "text-white" : "text-foreground"}`}>Candidate Fit Finder</span><span className={`block text-xs ${inverse ? "text-sky-200" : "text-muted-foreground"}`}>Your AI career navigator</span></span>}
    </Link>
  );
}

function SignIn() {
  const privateBeta = import.meta.env.VITE_PRIVATE_BETA !== "false";
  const [signUp, setSignUp] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const creatingAccount = !privateBeta && signUp;
    setBusy(true);
    setMessage("");
    setFailure("");
    try {
      const credentials = { email: email.trim(), password };
      const result = creatingAccount
        ? await supabase.auth.signUp({
          ...credentials, options: { emailRedirectTo: `${window.location.origin}/` },
        })
        : await supabase.auth.signInWithPassword(credentials);
      if (result.error) throw result.error;
      if (creatingAccount && !result.data.session) setMessage("Check your email for a confirmation link, then sign in.");
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Authentication failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen flex-col bg-white md:grid md:grid-cols-[48%_52%]">
      <section className="order-2 bg-primary px-6 py-8 text-primary-foreground sm:px-10 md:order-1 md:flex md:min-h-screen md:flex-col md:justify-center md:px-8 md:py-10 lg:px-12 xl:px-16">
        <div className="mx-auto w-full max-w-[520px]">
          <div className="hidden md:block"><Brand inverse /></div>
          <div className="md:mt-14">
            <h1 className="max-w-lg text-3xl font-semibold leading-tight tracking-tight sm:text-4xl lg:text-[2.6rem]">Find your next opportunity with AI.</h1>
            <p className="mt-3 max-w-lg text-sm leading-6 text-slate-200 sm:text-base">Your AI career navigator helps you focus on the opportunities that fit.</p>
            <ul className="mt-6 space-y-4">
              <li className="flex gap-3"><span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-sky-200 text-primary"><Target className="size-4" aria-hidden="true" /></span><span><strong className="block text-sm font-semibold">Intelligent job matching</strong><span className="mt-0.5 block text-sm leading-5 text-slate-200">Find roles aligned with your skills and goals.</span></span></li>
              <li className="flex gap-3"><span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-sky-200 text-primary"><FileText className="size-4" aria-hidden="true" /></span><span><strong className="block text-sm font-semibold">Personalized application preparation</strong><span className="mt-0.5 block text-sm leading-5 text-slate-200">Prepare tailored drafts grounded in your résumé.</span></span></li>
              <li className="flex gap-3"><span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-sky-200 text-primary"><Check className="size-4" aria-hidden="true" /></span><span><strong className="block text-sm font-semibold">You stay in control</strong><span className="mt-0.5 block text-sm leading-5 text-slate-200">Review, approve, and submit applications yourself.</span></span></li>
            </ul>
          </div>
        </div>
      </section>

      <section className="order-1 flex min-h-screen items-center justify-center bg-white px-6 py-8 sm:px-10 md:order-2 md:px-8 lg:px-12">
        <div className="w-full max-w-[400px]">
          <div className="mb-8 md:hidden"><Brand /></div>
          <div className="mb-6">
            <h2 className="text-2xl font-semibold tracking-tight">{!privateBeta && signUp ? "Create your account" : "Welcome back"}</h2>
            <p className="mt-1.5 text-sm leading-5 text-muted-foreground">{!privateBeta && signUp ? "Set up your private career workspace to get started." : "Sign in to continue to your career workspace."}</p>
          </div>
          <form onSubmit={submit} className="space-y-4">
            <label className="block space-y-1.5 text-sm font-medium">
              <span>Email</span>
              <Input required type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} className="h-11 rounded-lg bg-white" />
            </label>
            <label className="block space-y-1.5 text-sm font-medium">
              <span>Password</span>
              <Input required type="password" autoComplete={!privateBeta && signUp ? "new-password" : "current-password"}
                placeholder="Enter your password" value={password} onChange={(event) => setPassword(event.target.value)} className="h-11 rounded-lg bg-white" />
            </label>
            {(privateBeta || !signUp) && <div className="-mt-1 text-right">
              <Link to="/forgot-password" className="inline-flex min-h-11 items-center px-1 text-sm font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
                Forgot password?
              </Link>
            </div>}
            {message && <p role="status" className="text-sm leading-5 text-emerald-700">{message}</p>}
            {failure && <p role="alert" className="text-sm leading-5 text-destructive">{failure}</p>}
            <Button type="submit" className="h-11 w-full rounded-lg bg-primary text-sm font-semibold text-primary-foreground hover:bg-primary/90" disabled={busy}>
              {busy ? "Please wait…" : !privateBeta && signUp ? "Create account" : "Sign in"}
              {!busy && <ArrowRight className="ml-2 size-4" aria-hidden="true" />}
            </Button>
          </form>
          {privateBeta ? <p className="mt-5 rounded-xl border border-primary/15 bg-primary/5 px-4 py-3 text-center text-sm leading-5 text-foreground" role="note">
            Private beta access is invitation only. Accept your invitation email to set a password and finish setting up your account.
          </p> : <p className="mt-5 text-center text-sm text-muted-foreground">
            {signUp ? "Already have an account?" : "New to Candidate Fit Finder?"}{" "}
            <button type="button" className="font-semibold text-primary underline-offset-4 hover:underline disabled:opacity-50" disabled={busy} onClick={() => {
              setSignUp(!signUp);
              setMessage("");
              setFailure("");
            }}>{signUp ? "Sign in" : "Create an account"}</button>
          </p>}
          <p className="mt-5 text-center text-xs leading-5 text-muted-foreground">Your résumé and application workspace are only available to your account.</p>
        </div>
      </section>
    </main>
  );
}

function Workspace({ session }: { session: Session }) {
  const { toast } = useToast();
  const cache = useQueryClient();
  const accountId = session.user.id;
  useEffect(() => () => cache.removeQueries({ queryKey: ["workspace", accountId] }), [cache, accountId]);
  const [signingOut, setSigningOut] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const isMobile = useIsMobile();
  const [drawerRequested, setMobileOpen] = useState(false);
  const mobileOpen = isMobile && drawerRequested;
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const mobileNavigation = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!isMobile) setMobileOpen(false);
  }, [isMobile]);

  useEffect(() => {
    if (!mobileOpen) return;
    const previousOverflow = document.body.style.overflow;
    const trigger = menuButton.current;
    document.body.style.overflow = "hidden";
    closeButton.current?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setMobileOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [...(mobileNavigation.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])') ?? [])]
        .filter((element) => !element.closest(".hidden"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
      if (trigger?.getClientRects().length) trigger.focus();
    };
  }, [mobileOpen]);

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
    <div className="min-h-screen bg-background md:flex">
      {mobileOpen && <button type="button" aria-label="Close workspace navigation" aria-hidden="true" tabIndex={-1} className="fixed inset-0 z-40 bg-slate-950/30 md:hidden" onClick={() => setMobileOpen(false)} />}
      <aside ref={mobileNavigation} id="workspace-navigation" {...(isMobile && !mobileOpen ? { inert: "" } : {})} aria-label="Workspace navigation" aria-modal={mobileOpen || undefined} role={mobileOpen ? "dialog" : undefined} className={`fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r border-sidebar-border bg-sidebar transition-[transform,width] duration-200 md:sticky md:top-0 md:h-screen md:translate-x-0 ${collapsed ? "md:w-[84px]" : "md:w-[232px]"} ${mobileOpen ? "translate-x-0" : "invisible -translate-x-full md:visible md:translate-x-0"}`}>
        <div className={`flex h-[76px] items-center border-b border-sidebar-border px-4 ${collapsed ? "md:justify-center md:px-2" : ""}`}>
          <Brand compact onClick={() => setMobileOpen(false)} />
          <span className={`${collapsed ? "md:hidden" : ""} ml-3 min-w-0 flex-1`}><span className="block truncate text-sm font-semibold tracking-tight text-foreground">Candidate Fit Finder</span><span className="block text-xs text-muted-foreground">Your AI career navigator</span></span>
          <Button ref={closeButton} type="button" variant="ghost" size="icon" aria-label="Close navigation" className="ml-auto md:hidden" onClick={() => setMobileOpen(false)}><X className="size-4" /></Button>
        </div>

        <nav id="workspace-links" aria-label="Workspace" className="flex-1 space-y-1 overflow-y-auto px-3 py-5">
          <p className={`${collapsed ? "md:sr-only" : ""} mb-2 px-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground`}>Workspace</p>
          {pages.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} end={end} to={to} title={collapsed ? label : undefined} onClick={() => setMobileOpen(false)}
              className={({ isActive }) => `group flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors ${collapsed ? "md:justify-center md:px-0" : ""} ${isActive ? "bg-primary text-primary-foreground shadow-sm" : "text-sidebar-foreground hover:bg-muted"}`}>
              <Icon className={`size-[18px] shrink-0 ${to === "/agent" ? "text-sky-700 group-aria-[current=page]:text-primary-foreground" : ""}`} aria-hidden="true" />
              <span className={collapsed ? "md:hidden" : ""}>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-sidebar-border p-3">
          <NavLink to="/settings" onClick={() => setMobileOpen(false)} title={collapsed ? "Settings" : undefined}
            className={({ isActive }) => `mb-2 flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium ${collapsed ? "md:justify-center md:px-0" : ""} ${isActive ? "bg-primary text-primary-foreground shadow-sm" : "text-sidebar-foreground hover:bg-muted"}`}>
            <Settings2 className="size-[18px] shrink-0" aria-hidden="true" /><span className={collapsed ? "md:hidden" : ""}>Settings</span>
          </NavLink>
          <div className={`flex items-center gap-3 rounded-xl bg-muted/70 p-2.5 ${collapsed ? "md:justify-center md:p-1.5" : ""}`}>
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white text-sm font-semibold text-primary shadow-sm">{(session.user.email?.[0] ?? "C").toUpperCase()}</span>
            <span className={`${collapsed ? "md:hidden" : ""} min-w-0 flex-1`}><span className="block truncate text-xs font-semibold">{session.user.email}</span><span className="text-[11px] text-muted-foreground">Personal workspace</span></span>
          </div>
          <Button type="button" variant="ghost" size="sm" title="Sign out" onClick={signOut} disabled={signingOut}
            className={`mt-2 w-full justify-start text-muted-foreground ${collapsed ? "md:w-10 md:justify-center md:px-0" : ""}`}>
            <LogOut className="size-4" /><span className={collapsed ? "md:hidden" : ""}>Sign out</span>
          </Button>
          <div className="mt-2 hidden justify-center md:flex">
            <Button type="button" variant="ghost" size="icon" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setCollapsed(!collapsed)}>
              {collapsed ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
            </Button>
          </div>
        </div>
      </aside>

      <div className="min-w-0 flex-1" {...(mobileOpen ? { inert: "" } : {})}>
        <header className="sticky top-0 z-30 flex h-[68px] items-center justify-between border-b border-border/80 bg-background/95 px-4 backdrop-blur sm:px-6 md:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <Button ref={menuButton} type="button" variant="outline" size="icon" aria-label="Open navigation" aria-haspopup="dialog" aria-controls="workspace-navigation" aria-expanded={mobileOpen} className="md:hidden" onClick={() => setMobileOpen(true)}><Menu className="size-4" /></Button>
            <div className="flex min-w-0 items-center gap-2 md:hidden">
              <Brand compact />
              <span className="truncate text-xs font-semibold text-foreground">Candidate Fit Finder</span>
            </div>
            <span className="hidden text-sm text-muted-foreground md:block">Your AI career navigator</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden max-w-48 truncate text-xs text-muted-foreground sm:block">{session.user.email}</span>
          </div>
        </header>
        <main className="mx-auto w-full min-w-0 max-w-[1440px] px-3 py-5 sm:px-6 sm:py-9 lg:px-10">
          <Outlet context={session} />
        </main>
      </div>
    </div>
  );
}

export default function AuthGate() {
  const [session, setSession] = useState<Session | null>();
  const [invitationPending, setInvitationPending] = useState(false);
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_event, currentSession) => {
      setSession(currentSession);
      setInvitationPending(Boolean(currentSession && hasPendingInvitationForUser(currentSession.user.id)));
    });
    return () => data.subscription.unsubscribe();
  }, []);

  if (session === undefined) return <main className="grid min-h-screen place-items-center bg-background px-4 text-sm text-muted-foreground" role="status">Loading your account…</main>;
  if (!session) return hasInvitationErrorCallback() ? <Navigate to="/accept-invitation" replace /> : <SignIn />;
  if (invitationPending) return <Navigate to="/accept-invitation" replace />;
  return <Workspace key={session.user.id} session={session} />;
}
