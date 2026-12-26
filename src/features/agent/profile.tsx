import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Json, Tables } from "@/integrations/supabase/types";
import { isRecord } from "@/lib/function-responses";
import type { ResumeExperienceType } from "@/lib/resume-profile";
import { messageFor, useAccount, useProfile, useRefreshWorkspace } from "./data";
import { Field, LoadState, PageHeading, Panel, selectClass } from "./presentation";

type Profile = Tables<"candidate_profiles">;
type HistoryEntry = { organization: string; title: string; start: string; end: string; verified: boolean; experience_type: ResumeExperienceType; summary: string; technologies: string; date_text: string; credential_type: string; completion_status: string; evidence: string };
type CertificationEntry = { name: string; issuer: string; date: string; verified: boolean };
type ProjectEntry = { name: string; description: string; technologies: string; url: string; kind: "independent" | "coursework" | "unknown"; verified: boolean };
const blankEntry: HistoryEntry = { organization: "", title: "", start: "", end: "", verified: false, experience_type: "unknown", summary: "", technologies: "", date_text: "", credential_type: "unknown", completion_status: "not_stated", evidence: "" };

function history(value?: Json): HistoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!isRecord(entry)) return [];
    const organization = typeof entry.organization === "string" ? entry.organization : typeof entry.institution === "string" ? entry.institution : typeof entry.employer === "string" ? entry.employer : "";
    const title = typeof entry.title === "string" ? entry.title : typeof entry.program === "string" ? entry.program : "";
    if (!organization || !title) return [];
    const rawType = entry.experience_type ?? entry.experienceType;
    return [{
      ...blankEntry,
      organization, title, start: typeof entry.start === "string" ? entry.start : "",
      end: typeof entry.end === "string" ? entry.end : "", verified: entry.verified === true,
      experience_type: rawType === "employee" || rawType === "self_employed" || rawType === "volunteer" || rawType === "independent_project" || rawType === "internship" || rawType === "contract" ? rawType : "unknown",
      summary: typeof entry.summary === "string" ? entry.summary : "",
      technologies: Array.isArray(entry.technologies) ? entry.technologies.filter((item): item is string => typeof item === "string").join(", ") : "",
      date_text: typeof entry.date_text === "string" ? entry.date_text : typeof entry.dateText === "string" ? entry.dateText : "",
      credential_type: typeof entry.credential_type === "string" ? entry.credential_type : typeof entry.credentialType === "string" ? entry.credentialType : "unknown",
      completion_status: typeof entry.completion_status === "string" ? entry.completion_status : typeof entry.completionStatus === "string" ? entry.completionStatus : "not_stated",
      evidence: typeof entry.evidence === "string" ? entry.evidence : "",
    }];
  });
}

function certifications(value?: Json): CertificationEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.name !== "string") return [];
    return [{ name: entry.name, issuer: typeof entry.issuer === "string" ? entry.issuer : "", date: typeof entry.date === "string" ? entry.date : "", verified: entry.verified === true }];
  });
}

function projects(value?: Json): ProjectEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.name !== "string") return [];
    return [{
      name: entry.name,
      description: typeof entry.description === "string" ? entry.description : "",
      technologies: Array.isArray(entry.technologies) ? entry.technologies.filter((item): item is string => typeof item === "string").join(", ") : "",
      url: typeof entry.url === "string" ? entry.url : "",
      kind: entry.kind === "independent" || entry.kind === "coursework" ? entry.kind : "unknown",
      verified: entry.verified === true,
    }];
  });
}

function HistoryEditor({ kind, entries, onChange }: {
  kind: "Education" | "Experience";
  entries: HistoryEntry[];
  onChange: (entries: HistoryEntry[]) => void;
}) {
  function update(index: number, patch: Partial<HistoryEntry>) {
    onChange(entries.map((entry, position) => position === index
      ? { ...entry, ...patch, verified: patch.verified ?? false }
      : entry));
  }

  return (
    <Panel title={kind}>
      <p className="text-sm text-muted-foreground">Confirm only details you have checked yourself.</p>
      {entries.map((entry, index) => (
        <fieldset key={index} className="space-y-3 rounded-md border p-3">
          <legend className="px-1 text-xs text-muted-foreground">{kind} record {index + 1}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={kind === "Education" ? "School or institution" : "Organization or context (optional)"}>
              <Input required maxLength={180} value={entry.organization} onChange={(e) => update(index, { organization: e.target.value })} />
            </Field>
            <Field label={kind === "Education" ? "Degree, certificate, or program" : "Role or project title"}>
              <Input required maxLength={180} value={entry.title} onChange={(e) => update(index, { title: e.target.value })} />
            </Field>
            {kind === "Experience" && <Field label="Experience category"><select className={selectClass} value={entry.experience_type} onChange={(event) => update(index, { experience_type: event.target.value as ResumeExperienceType })}><option value="employee">Employee</option><option value="self_employed">Self-employed</option><option value="volunteer">Volunteer</option><option value="independent_project">Independent project</option><option value="internship">Internship</option><option value="contract">Contract</option><option value="unknown">Unknown</option></select></Field>}
            <Field label="Start"><Input type="text" maxLength={80} value={entry.start} onChange={(e) => update(index, { start: e.target.value })} /></Field>
            <Field label="End"><Input type="text" maxLength={80} value={entry.end} onChange={(e) => update(index, { end: e.target.value })} /></Field>
            {kind === "Education" ? <>
              <Field label="Date as shown"><Input maxLength={80} value={entry.date_text} onChange={(e) => update(index, { date_text: e.target.value })} /></Field>
              <Field label="Record type"><select className={selectClass} value={entry.credential_type} onChange={(event) => update(index, { credential_type: event.target.value })}><option value="degree">Degree</option><option value="certificate">Certificate</option><option value="professional_training">Professional training</option><option value="coursework">Coursework</option><option value="unknown">Unknown</option></select></Field>
              <Field label="Completion status"><select className={selectClass} value={entry.completion_status} onChange={(event) => update(index, { completion_status: event.target.value })}><option value="completed">Completed</option><option value="in_progress">In progress</option><option value="not_stated">Not stated</option></select></Field>
            </> : <>
              <Field label="Source description"><Textarea maxLength={500} value={entry.summary} onChange={(event) => update(index, { summary: event.target.value })} /></Field>
              <Field label="Technologies"><Input maxLength={2400} value={entry.technologies} onChange={(event) => update(index, { technologies: event.target.value })} /></Field>
            </>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={entry.verified} onChange={(e) => update(index, { verified: e.target.checked })} />
              I verified these details
            </label>
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange(entries.filter((_, i) => i !== index))}>Remove</Button>
          </div>
        </fieldset>
      ))}
      <Button type="button" variant="outline" size="sm" onClick={() => onChange([...entries, { ...blankEntry }])}>
        Add {kind.toLowerCase()} record
      </Button>
    </Panel>
  );
}

function ProfileForm({ profile }: { profile: Profile | null }) {
  const user = useAccount();
  const refresh = useRefreshWorkspace();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    full_name: profile?.full_name ?? "",
    contact_email: profile?.contact_email ?? user.email ?? "",
    phone: profile?.phone ?? "",
    portfolio_url: profile?.portfolio_url ?? "",
    github_url: profile?.github_url ?? "",
    linkedin_url: profile?.linkedin_url ?? "",
    preferred_location: profile?.preferred_location ?? "",
    preferred_titles: profile?.preferred_titles.join(", ") ?? "",
    technical_skills: profile?.technical_skills.join(", ") ?? "",
    experience_level: (profile?.experience_level ?? "") as NonNullable<Profile["experience_level"]> | "",
    search_mode: profile?.search_mode ?? "both",
    minimum_salary: profile?.minimum_salary?.toString() ?? "",
    maximum_salary: profile?.maximum_salary?.toString() ?? "",
    salary_currency: profile?.salary_currency ?? "USD",
    work_authorization: profile?.work_authorization ?? "",
    max_commute_minutes: profile?.max_commute_minutes?.toString() ?? "",
  });
  const [education, setEducation] = useState(() => history(profile?.education));
  const [employment, setEmployment] = useState(() => history(profile?.employment));
  const [certificationRecords, setCertificationRecords] = useState(() => certifications(profile?.certifications));
  const [projectRecords, setProjectRecords] = useState(() => projects(profile?.projects));
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((old) => ({ ...old, [key]: value }));

  const input = (key: keyof typeof form, label: string, type = "text", limits?: { min: number; max: number }) => (
    <Field label={label}>
      <Input value={form[key]} type={type} maxLength={type === "number" ? undefined : 500}
        min={limits?.min} max={limits?.max} onChange={(event) => set(key, event.target.value)} />
    </Field>
  );

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const minimum_salary = form.minimum_salary ? Number(form.minimum_salary) : null;
    const maximum_salary = form.maximum_salary ? Number(form.maximum_salary) : null;
    if (minimum_salary !== null && maximum_salary !== null && minimum_salary > maximum_salary) {
      toast({ variant: "destructive", title: "Minimum salary must be at or below the maximum" });
      return;
    }

    setBusy(true);
    try {
      const list = (value: string) => [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))];
      const { error } = await supabase.from("candidate_profiles").upsert({
        ...form, user_id: user.id,
        education: education.map((entry) => ({ institution: entry.organization, program: entry.title, start: entry.start || null, end: entry.end || null, date_text: entry.date_text || null, credential_type: entry.credential_type, completion_status: entry.completion_status, evidence: entry.evidence, verified: entry.verified })),
        employment: employment.map((entry) => ({ organization: entry.organization, title: entry.title, start: entry.start || null, end: entry.end || null, summary: entry.summary, technologies: list(entry.technologies), experience_type: entry.experience_type, evidence: entry.evidence, verified: entry.verified })),
        certifications: certificationRecords, projects: projectRecords, minimum_salary, maximum_salary,
        preferred_titles: list(form.preferred_titles), technical_skills: list(form.technical_skills),
        experience_level: form.experience_level || null,
        max_commute_minutes: form.max_commute_minutes ? Number(form.max_commute_minutes) : null,
        salary_currency: form.salary_currency.trim().toUpperCase(),
      });
      if (error) throw error;
      await refresh();
      toast({ title: "Profile saved" });
    } catch (error) {
      toast({ variant: "destructive", title: "Could not save profile", description: messageFor(error, "Please try again.") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <Panel title="Contact and links">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {input("full_name", "Full name")}
          {input("contact_email", "Contact email", "email")}
          {input("phone", "Phone", "tel")}
          {input("portfolio_url", "Portfolio URL", "url")}
          {input("github_url", "GitHub URL", "url")}
          {input("linkedin_url", "LinkedIn URL", "url")}
        </div>
      </Panel>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <HistoryEditor kind="Education" entries={education} onChange={setEducation} />
        <HistoryEditor kind="Experience" entries={employment} onChange={setEmployment} />
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Panel title="Certifications">
          <p className="text-sm text-muted-foreground">Only include credentials you have actually been awarded. Coursework belongs under education or projects.</p>
          {certificationRecords.map((entry, index) => <fieldset key={index} className="space-y-3 rounded-md border p-3"><legend className="px-1 text-xs text-muted-foreground">Certification {index + 1}</legend><div className="grid gap-3 sm:grid-cols-2"><Field label="Name"><Input value={entry.name} onChange={(event) => setCertificationRecords((old) => old.map((item, position) => position === index ? { ...item, name: event.target.value, verified: false } : item))} /></Field><Field label="Issuer"><Input value={entry.issuer} onChange={(event) => setCertificationRecords((old) => old.map((item, position) => position === index ? { ...item, issuer: event.target.value, verified: false } : item))} /></Field><Field label="Date"><Input value={entry.date} onChange={(event) => setCertificationRecords((old) => old.map((item, position) => position === index ? { ...item, date: event.target.value, verified: false } : item))} /></Field></div><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={entry.verified} onChange={(event) => setCertificationRecords((old) => old.map((item, position) => position === index ? { ...item, verified: event.target.checked } : item))} />I verified this credential</label><Button type="button" variant="ghost" size="sm" onClick={() => setCertificationRecords((old) => old.filter((_, position) => position !== index))}>Remove</Button></fieldset>)}
          <Button type="button" variant="outline" size="sm" onClick={() => setCertificationRecords((old) => [...old, { name: "", issuer: "", date: "", verified: false }])}>Add certification</Button>
        </Panel>
        <Panel title="Projects">
          <p className="text-sm text-muted-foreground">Keep independent projects and coursework separate from paid employment.</p>
          {projectRecords.map((entry, index) => <fieldset key={index} className="space-y-3 rounded-md border p-3"><legend className="px-1 text-xs text-muted-foreground">Project {index + 1}</legend><div className="grid gap-3 sm:grid-cols-2"><Field label="Name"><Input value={entry.name} onChange={(event) => setProjectRecords((old) => old.map((item, position) => position === index ? { ...item, name: event.target.value, verified: false } : item))} /></Field><Field label="Project type"><select className={selectClass} value={entry.kind} onChange={(event) => setProjectRecords((old) => old.map((item, position) => position === index ? { ...item, kind: event.target.value as ProjectEntry["kind"], verified: false } : item))}><option value="independent">Independent project</option><option value="coursework">Coursework</option><option value="unknown">Unspecified</option></select></Field><Field label="Technologies"><Input value={entry.technologies} onChange={(event) => setProjectRecords((old) => old.map((item, position) => position === index ? { ...item, technologies: event.target.value, verified: false } : item))} /></Field><Field label="Project URL"><Input type="url" value={entry.url} onChange={(event) => setProjectRecords((old) => old.map((item, position) => position === index ? { ...item, url: event.target.value, verified: false } : item))} /></Field></div><Field label="Description"><Textarea maxLength={2000} value={entry.description} onChange={(event) => setProjectRecords((old) => old.map((item, position) => position === index ? { ...item, description: event.target.value, verified: false } : item))} /></Field><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={entry.verified} onChange={(event) => setProjectRecords((old) => old.map((item, position) => position === index ? { ...item, verified: event.target.checked } : item))} />I verified these details</label><Button type="button" variant="ghost" size="sm" onClick={() => setProjectRecords((old) => old.filter((_, position) => position !== index))}>Remove</Button></fieldset>)}
          <Button type="button" variant="outline" size="sm" onClick={() => setProjectRecords((old) => [...old, { name: "", description: "", technologies: "", url: "", kind: "unknown", verified: false }])}>Add project</Button>
        </Panel>
      </div>
      <Panel title="Job preferences">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {input("technical_skills", "Technical skills (comma-separated)")}
          {input("preferred_titles", "Preferred titles (comma-separated)")}
          <Field label="Experience level">
            <select className={selectClass} value={form.experience_level}
              onChange={(event) => set("experience_level", event.target.value as typeof form.experience_level)}>
              <option value="">Unspecified</option><option value="entry">Entry</option>
              <option value="mid">Mid-level</option><option value="senior">Senior</option>
            </select>
          </Field>
          {input("preferred_location", "Location")}
          <Field label="Workplace preference">
            <select className={selectClass} value={form.search_mode}
              onChange={(event) => set("search_mode", event.target.value as typeof form.search_mode)}>
              <option value="both">Remote and nearby</option><option value="remote">Remote only</option>
              <option value="nearby">Nearby only</option>
            </select>
          </Field>
          {input("max_commute_minutes", "Maximum commute in minutes (optional)", "number", { min: 1, max: 300 })}
          {input("minimum_salary", "Minimum annual salary", "number", { min: 0, max: 2147483647 })}
          {input("maximum_salary", "Maximum annual salary", "number", { min: 0, max: 2147483647 })}
          <Field label="Salary currency">
            <Input required pattern="[A-Za-z]{3}" maxLength={3} value={form.salary_currency}
              onChange={(event) => set("salary_currency", event.target.value)} />
          </Field>
        </div>
      </Panel>
      <Panel title="Work authorization">
        <Field label="Your own work authorization notes (optional)">
          <Textarea maxLength={2000} value={form.work_authorization} onChange={(event) => set("work_authorization", event.target.value)} />
        </Field>
        <p className="text-sm text-muted-foreground">These notes stay in your profile. Review and answer each employer’s questions yourself.</p>
      </Panel>
      <Button type="submit" disabled={busy}>Save profile</Button>
    </form>
  );
}

export default function ProfilePage() {
  const profile = useProfile();
  return (
    <>
      <PageHeading title="Profile" description="Keep your verified background and search preferences up to date." />
      <div className="mb-4"><Button asChild variant="outline"><Link to="/onboarding">Import résumé to profile</Link></Button></div>
      <LoadState loading={profile.isPending} error={profile.error} />
      {profile.data !== undefined && <ProfileForm key={profile.data?.updated_at ?? "new"} profile={profile.data} />}
    </>
  );
}
