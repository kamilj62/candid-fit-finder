import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { clearResumeProposalCache } from "./resume-proposal-cache";
import { clearSearchPreferences } from "./search-preferences";

export function AccountDataControls({ email, userId }: { email: string; userId: string }) {
  const navigate = useNavigate();
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");

  async function exportData() {
    setExporting(true);
    setMessage("");
    setFailure("");
    try {
      const { data, error } = await supabase.functions.invoke("export-account-data", { body: {} });
      if (error) throw error;
      if (!data || typeof data !== "object") throw new Error("The account export response was incomplete.");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `candidate-fit-finder-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(link.href);
      setMessage("Your account export was downloaded. It includes résumé file contents and private account records, but excludes shared listings and provider-derived explanations.");
    } catch {
      setFailure("The export was not downloaded. No partial export was provided; try again or download original résumé files individually.");
    } finally {
      setExporting(false);
    }
  }

  async function deleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (confirmation !== "DELETE" || !password) return;
    setDeleting(true);
    setMessage("");
    setFailure("");
    try {
      const { error: reauthError } = await supabase.auth.signInWithPassword({ email, password });
      if (reauthError) throw new Error("Password verification failed. Check your password and try again.");
      const { data, error } = await supabase.functions.invoke("delete-account", { body: { confirmation: "DELETE" } });
      if (error) throw error;
      if (data?.status === "pending") {
        setMessage(typeof data.message === "string" ? data.message : "Deletion is still pending. Retry after active work has finished.");
        setPassword("");
        return;
      }
      if (data?.status !== "deleted") throw new Error("Deletion could not be verified. The account was not reported as deleted.");
      clearSearchPreferences(userId);
      clearResumeProposalCache(userId);
      try {
        await supabase.auth.signOut({ scope: "local" });
      } catch {
        // Server deletion has already been verified; local sign-out must not
        // turn a confirmed deletion into a misleading failure state.
      }
      setPassword("");
      setConfirmation("");
      navigate("/", { replace: true, state: { accountDeleted: true } });
    } catch {
      setFailure("Deletion is not confirmed. If the account is write-locked, sign in again and retry; contact the private-beta administrator if it remains pending.");
      setPassword("");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-5">
      <section aria-labelledby="account-export-title" className="space-y-2">
        <h3 id="account-export-title" className="text-sm font-semibold">Export your account data</h3>
        <p className="text-sm leading-6 text-muted-foreground">Download your profile, résumé versions and original files, saved-match state, applications, events, agent run records, and private drafts. Shared job listings and provider-derived explanations are excluded.</p>
        <Button type="button" variant="outline" size="sm" disabled={exporting || deleting} onClick={() => void exportData()}>
          {exporting ? "Preparing export…" : "Download account export"}
        </Button>
      </section>

      <section aria-labelledby="account-delete-title" className="space-y-3 rounded-xl border border-destructive/25 bg-destructive/[0.025] p-4">
        <div>
          <h3 id="account-delete-title" className="text-sm font-semibold text-destructive">Delete your account</h3>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">This removes your résumé files and personal records, then deletes your sign-in. Shared job listings and caches are not removed. Backups may retain data until the database provider’s backup retention period expires.</p>
        </div>
        <form className="space-y-3" onSubmit={(event) => void deleteAccount(event)}>
          <label className="block space-y-1.5 text-sm font-medium">
            <span>Current password for recent account verification</span>
            <Input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} disabled={deleting} required />
          </label>
          <label className="block space-y-1.5 text-sm font-medium">
            <span>Type DELETE to confirm</span>
            <Input autoComplete="off" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={deleting} required />
          </label>
          <Button type="submit" variant="destructive" size="sm" disabled={deleting || confirmation !== "DELETE" || !password}>
            {deleting ? "Verifying deletion…" : "Permanently delete account"}
          </Button>
        </form>
      </section>
      {message && <p role="status" className="text-sm leading-6 text-foreground">{message}</p>}
      {failure && <p role="alert" className="text-sm leading-6 text-destructive">{failure}</p>}
    </div>
  );
}
