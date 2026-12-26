import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";

export function PageHeading({ title, description }: { title: string; description?: string }) {
  return (
    <header className="mb-4 space-y-1.5">
      <h1 className="text-xl font-semibold leading-tight tracking-tight sm:text-2xl">{title}</h1>
      {description && <p className="max-w-2xl text-sm leading-6 text-muted-foreground">{description}</p>}
    </header>
  );
}

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-3.5 sm:p-4">
      <h2 className="text-base font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0 space-y-1 text-sm"><span className="font-medium">{label}</span>{children}</label>;
}

export function LoadState({ loading, error }: { loading?: boolean; error?: unknown }) {
  if (error) return <p role="alert" className="rounded-xl border border-destructive/15 bg-destructive/5 px-4 py-3 text-sm text-destructive">Could not load these records. Please try again.</p>;
  if (loading) return <p role="status" className="rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground">Loading…</p>;
  return null;
}

export function EmptyState({ children, link, action }: { children: ReactNode; link?: string; action?: string }) {
  return (
    <div className="space-y-3 rounded-2xl border border-dashed border-border bg-card/70 p-5">
      <p className="text-sm text-muted-foreground">{children}</p>
      {link && <Button asChild variant="outline" size="sm"><Link to={link}>{action}</Link></Button>}
    </div>
  );
}

export const selectClass = "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
