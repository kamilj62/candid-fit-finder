import { useEffect, useState, type FormEvent } from "react";
import { ClipboardCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Tables } from "@/integrations/supabase/types";
import { resumeLabel } from "@/features/agent/data";
import { Field, selectClass } from "@/features/agent/presentation";

export interface ManualAssessmentInput {
  assessmentMode: "manual";
  resumeText: string;
  resumeId?: string;
  seniority: Tables<"candidate_profiles">["experience_level"];
  targetTitles: string[];
  job: { title: string; company: string; location: string; description: string; url: string };
}

export default function ManualJobAssessment({
  profile,
  resumes,
  isLoading,
  onSubmit,
}: {
  profile: Tables<"candidate_profiles"> | null;
  resumes: Tables<"resumes">[];
  isLoading: boolean;
  onSubmit: (input: ManualAssessmentInput) => void;
}) {
  const [resumeId, setResumeId] = useState(() => resumes.find((item) => item.is_default && item.resume_text.trim())?.id ?? "");
  const [resumeText, setResumeText] = useState("");
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState("");
  const [location, setLocation] = useState("");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const selectedResume = resumes.find((item) => item.id === resumeId && item.resume_text.trim());
  useEffect(() => {
    if (!resumes.some((item) => item.id === resumeId && item.resume_text.trim())) {
      setResumeId(resumes.find((item) => item.is_default && item.resume_text.trim())?.id ?? "");
    }
  }, [resumeId, resumes]);
  const manualResume = selectedResume?.resume_text ?? resumeText.trim();
  const ready = title.trim() && company.trim() && description.trim().length >= 40 && manualResume;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready) return;
    onSubmit({
      assessmentMode: "manual",
      resumeText: manualResume,
      resumeId: selectedResume?.id,
      seniority: profile?.experience_level ?? null,
      targetTitles: profile?.preferred_titles ?? [],
      job: { title: title.trim(), company: company.trim(), location: location.trim(), description: description.trim(), url: url.trim() },
    });
  }

  return (
    <details className="mt-5 rounded-2xl border border-border bg-card shadow-sm">
      <summary className="cursor-pointer list-none px-4 py-4 text-sm font-semibold text-foreground sm:px-5">
        Assess a pasted job description
        <span className="mt-1 block text-xs font-normal text-muted-foreground">Use your selected résumé without calling an external job search provider.</span>
      </summary>
      <form onSubmit={submit} className="space-y-4 border-t border-border p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Job title"><Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={300} required /></Field>
          <Field label="Company"><Input value={company} onChange={(event) => setCompany(event.target.value)} maxLength={300} required /></Field>
          <Field label="Location"><Input value={location} onChange={(event) => setLocation(event.target.value)} maxLength={300} placeholder="Optional" /></Field>
          <Field label="Original listing URL"><Input type="url" inputMode="url" value={url} onChange={(event) => setUrl(event.target.value)} maxLength={2000} placeholder="Optional listing link" /></Field>
        </div>
        <Field label="Résumé version">
          <select className={selectClass} value={resumeId} onChange={(event) => setResumeId(event.target.value)}>
            <option value="">Paste résumé text below</option>
            {resumes.filter((item) => item.resume_text.trim()).map((item) => <option key={item.id} value={item.id}>{resumeLabel(item)}</option>)}
          </select>
        </Field>
        {!selectedResume && <Field label="Résumé or verified background"><Textarea className="min-h-32" maxLength={20000} value={resumeText} onChange={(event) => setResumeText(event.target.value)} required /></Field>}
        <Field label="Job description"><Textarea className="min-h-48" maxLength={20000} value={description} onChange={(event) => setDescription(event.target.value)} required placeholder="Paste the job description (at least 40 characters)." /></Field>
        <p className="text-xs leading-5 text-muted-foreground">The pasted description is treated as untrusted text. The heuristic score uses only the text you provide, so omitted requirements remain unknown. Your résumé is used only for your private assessment and is not sent to job search providers.</p>
        <Button type="submit" disabled={isLoading || !ready} className="min-h-11 w-full sm:w-auto">
          <ClipboardCheck />{isLoading ? "Assessing…" : "Assess and save this job"}
        </Button>
      </form>
    </details>
  );
}
