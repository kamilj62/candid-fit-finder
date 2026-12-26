import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import type { Job } from "@/components/JobCard";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { messageFor, useAccount, useRefreshWorkspace } from "./data";

export function JobActions({ job, onChange }: { job: Job; onChange?: (status: Job["status"]) => void }) {
  const { id } = useAccount();
  const refresh = useRefreshWorkspace();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  if (!job.id) return null;

  async function setStatus(status: NonNullable<Job["status"]>) {
    setBusy(true);
    try {
      const { data, error } = await supabase.from("job_matches").update({ status })
        .eq("user_id", id).eq("job_id", job.id).select("status").single();
      if (error) throw error;
      onChange?.(data.status);
      await refresh();
    } catch (error) {
      toast({ variant: "destructive", title: "Could not update this job", description: messageFor(error, "Please try again.") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap gap-2">
      {job.status === "dismissed" ? (
        <Button variant="outline" size="sm" onClick={() => setStatus("discovered")} disabled={busy}>Restore job</Button>
      ) : (
        <>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setStatus(job.status === "saved" ? "discovered" : "saved")}>
            {job.status === "saved" ? "Unsave job" : "Save job"}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setStatus("dismissed")}>Dismiss</Button>
          <Button asChild size="sm"><Link to={`/applications?job=${job.id}`}>Track application</Link></Button>
        </>
      )}
    </div>
  );
}
