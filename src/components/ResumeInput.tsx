import { useState, type FormEvent } from "react";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Tables } from "@/integrations/supabase/types";
import { resumeLabel } from "@/features/agent/data";
import { Field, selectClass } from "@/features/agent/presentation";

type Profile = Tables<"candidate_profiles">;
export interface SearchOptions {
  resumeText: string;
  resumeId?: string;
  location: string;
  searchMode: Profile["search_mode"];
  targetTitles: string[];
  seniority: Profile["experience_level"];
}

export default function ResumeInput({ onSubmit, isLoading, profile, resumes }: {
  onSubmit: (options: SearchOptions) => void;
  isLoading: boolean;
  profile: Profile | null;
  resumes: Tables<"resumes">[];
}) {
  const [resumeId, setResumeId] = useState("");
  const [paste, setPaste] = useState("");
  const [location, setLocation] = useState(profile?.preferred_location ?? "");
  const [titles, setTitles] = useState(profile?.preferred_titles.join(", ") ?? "");
  const [seniority, setSeniority] = useState<Profile["experience_level"]>(profile?.experience_level ?? null);
  const [searchMode, setSearchMode] = useState<Profile["search_mode"]>(profile?.search_mode ?? "both");

  const originals = resumes.filter((item) => item.resume_text.trim());
  const selectedResume = originals.find((item) => item.id === resumeId);
  const resumeText = selectedResume?.resume_text ?? paste.trim();
  const missingLocation = searchMode === "nearby" && !location.trim();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resumeText || missingLocation) return;
    onSubmit({
      resumeText, resumeId: selectedResume?.id, location: location.trim(), searchMode, seniority,
      targetTitles: titles.split(",").map((title) => title.trim()).filter(Boolean).slice(0, 3),
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Search mode">
          <select className={selectClass} value={searchMode} onChange={(event) => setSearchMode(event.target.value as Profile["search_mode"])}>
            <option value="both">Remote and nearby</option><option value="remote">Remote only</option>
            <option value="nearby">Nearby only</option>
          </select>
        </Field>
        <Field label="Preferred location">
          <Input value={location} maxLength={160} onChange={(event) => setLocation(event.target.value)}
            placeholder="City, State" disabled={searchMode === "remote"} required={searchMode === "nearby"} />
        </Field>
        <Field label="Target titles (up to three, comma-separated)">
          <Input value={titles} maxLength={320} onChange={(event) => setTitles(event.target.value)} placeholder="Infer from résumé" />
        </Field>
        <Field label="Experience level">
          <select className={selectClass} value={seniority ?? ""} onChange={(event) => setSeniority((event.target.value || null) as Profile["experience_level"])}>
            <option value="">Infer from résumé</option><option value="entry">Entry</option>
            <option value="mid">Mid-level</option><option value="senior">Senior</option>
          </select>
        </Field>
      </div>
      <Field label="Résumé source">
        <select className={selectClass} value={resumeId} onChange={(event) => setResumeId(event.target.value)}>
          <option value="">Paste résumé text</option>
          {originals.map((item) => <option key={item.id} value={item.id}>{resumeLabel(item)}</option>)}
        </select>
      </Field>
      {!selectedResume && (
        <Field label="Résumé or background">
          <Textarea value={paste} maxLength={20000} required className="min-h-40"
            placeholder="Paste your résumé, professional summary, or verified skills and experience."
            onChange={(event) => setPaste(event.target.value)} />
        </Field>
      )}
      <Button type="submit" size="lg" disabled={isLoading || !resumeText || missingLocation} className="w-full">
        {isLoading ? <><Loader2 className="animate-spin" />Searching for jobs…</> : <><Search />Find matching jobs</>}
      </Button>
    </form>
  );
}
