import { useEffect, useState, type FormEvent } from "react";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Tables } from "@/integrations/supabase/types";
import { resumeLabel } from "@/features/agent/data";
import { defaultSearchPreferences, loadSearchPreferences, saveSearchPreferences } from "@/features/agent/search-preferences";
import { Field, selectClass } from "@/features/agent/presentation";

type Profile = Tables<"candidate_profiles">;
export interface SearchOptions {
  resumeText: string;
  resumeId?: string;
  resumeSelectionMode: "manual" | "automatic";
  location: string;
  radiusMiles: 10 | 25 | 50;
  searchMode: Profile["search_mode"];
  targetTitles: string[];
  seniority: Profile["experience_level"];
}

export default function ResumeInput({ onSubmit, isLoading, profile, resumes, userId }: {
  onSubmit: (options: SearchOptions) => void;
  isLoading: boolean;
  profile: Profile | null;
  resumes: Tables<"resumes">[];
  userId: string;
}) {
  const [initial] = useState(() => loadSearchPreferences(userId, resumes, defaultSearchPreferences(profile, resumes)));
  const [resumeId, setResumeId] = useState(initial.resumeId);
  const [resumeSelectionMode, setResumeSelectionMode] = useState(initial.resumeSelectionMode);
  const [paste, setPaste] = useState("");
  const [location, setLocation] = useState(initial.location);
  const [titles, setTitles] = useState(initial.targetTitles.join(", "));
  const [seniority, setSeniority] = useState<Profile["experience_level"]>(initial.experienceLevel);
  const [searchMode, setSearchMode] = useState<Profile["search_mode"]>(initial.searchMode);
  const [radiusMiles, setRadiusMiles] = useState<10 | 25 | 50>(initial.radiusMiles);

  const originals = resumes.filter((item) => item.resume_text.trim());
  useEffect(() => {
    if (!originals.some((item) => item.id === resumeId)) setResumeId(originals.find((item) => item.is_default)?.id ?? originals[0]?.id ?? "");
  }, [resumeId, originals]);
  useEffect(() => {
    saveSearchPreferences(userId, {
      searchMode, location, radiusMiles,
      targetTitles: titles.split(",").map((title) => title.trim()).filter(Boolean).slice(0, 3),
      experienceLevel: seniority, resumeSelectionMode, resumeId,
    }, resumes);
  }, [userId, searchMode, location, radiusMiles, titles, seniority, resumeSelectionMode, resumeId, resumes]);
  const selectedResume = originals.find((item) => item.id === resumeId);
  const resumeText = selectedResume?.resume_text ?? paste.trim();
  const missingLocation = searchMode === "nearby" && !location.trim();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resumeText || missingLocation || (resumeSelectionMode === "automatic" && originals.length === 0)) return;
    onSubmit({
      resumeText, resumeId: selectedResume?.id, resumeSelectionMode, location: location.trim(), radiusMiles, searchMode, seniority,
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
        <Field label="Nearby search radius">
          <select className={selectClass} value={radiusMiles} onChange={(event) => setRadiusMiles(Number(event.target.value) as 10 | 25 | 50)} disabled={searchMode === "remote"}>
            <option value={10}>10 miles</option><option value={25}>25 miles</option><option value={50}>50 miles</option>
          </select>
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
      {searchMode !== "remote" && <p className="-mt-2 text-xs leading-5 text-muted-foreground">Nearby search checks straight-line distance from the selected community reference point when listing coordinates are available. Results without precise coordinates are marked with unknown distance for you to verify. This is not a driving or transit estimate; your saved commute preference is unchanged.</p>}
      <Field label="Résumé selection">
        <select className={selectClass} value={resumeSelectionMode} onChange={(event) => setResumeSelectionMode(event.target.value as "manual" | "automatic")}>
          <option value="manual">Use one selected résumé</option>
          <option value="automatic" disabled={originals.length === 0}>Automatically select the best résumé</option>
        </select>
        {resumeSelectionMode === "automatic" && <span className="block text-xs leading-5 text-muted-foreground">Each listing is compared against the default résumé and up to four other active versions, with one original selected per job. Résumé content is never combined.{originals.length > 5 ? ` You have ${originals.length} active versions; older versions beyond the five-version comparison limit are not included. Use manual selection to target one directly.` : ""}</span>}
      </Field>
      {resumeSelectionMode === "manual" && <Field label="Résumé source">
        <select className={selectClass} value={resumeId} onChange={(event) => setResumeId(event.target.value)}>
          <option value="">Paste résumé text</option>
          {originals.map((item) => <option key={item.id} value={item.id}>{resumeLabel(item)}</option>)}
        </select>
      </Field>}
      {resumeSelectionMode === "manual" && !selectedResume && (
        <Field label="Résumé or background">
          <Textarea value={paste} maxLength={20000} required className="min-h-40"
            placeholder="Paste your résumé, professional summary, or verified skills and experience."
            onChange={(event) => setPaste(event.target.value)} />
        </Field>
      )}
      <Button type="submit" size="lg" disabled={isLoading || !resumeText || missingLocation || (resumeSelectionMode === "automatic" && !originals.length)} className="w-full">
        {isLoading ? <><Loader2 className="animate-spin" />Searching for jobs…</> : <><Search />Find matching jobs</>}
      </Button>
    </form>
  );
}
