import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";

export function PageHeading({ title, description }: { title: string; description?: string }) {
  return (
    <header className="mb-6 space-y-2">
      <h1 className="font-mono text-2xl font-semibold sm:text-3xl">{title}</h1>
      {description && <p className="max-w-2xl text-sm text-muted-foreground">{description}</p>}
    </header>
  );
}

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
      <h2 className="font-mono text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0 space-y-1 text-sm"><span className="font-medium">{label}</span>{children}</label>;
}

export function LoadState({ loading, error }: { loading?: boolean; error?: unknown }) {
  if (error) return <p role="alert" className="text-sm text-destructive">Could not load these records. Please try again.</p>;
  if (loading) return <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  return null;
}

export function EmptyState({ children, link, action }: { children: ReactNode; link?: string; action?: string }) {
  return (
    <div className="space-y-3 rounded-lg border border-dashed p-5">
      <p className="text-sm text-muted-foreground">{children}</p>
      {link && <Button asChild variant="outline" size="sm"><Link to={link}>{action}</Link></Button>}
    </div>
  );
}

export const selectClass = "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
