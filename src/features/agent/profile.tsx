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
import { findExistingProfileDuplicates, importRecordValues, mergeReviewedDuplicates, reviewImportFields, type ExistingProfileDuplicate, type ImportRecordKind } from "./profile-import-dedupe";
import { messageFor, useAccount, useProfile, useRefreshWorkspace } from "./data";
import { Field, LoadState, PageHeading, Panel, selectClass } from "./presentation";

type Profile = Tables<"candidate_profiles">;
type HistoryEntry = { organization: string; title: string; start: string; end: string; verified: boolean; confirmation_status: ClaimStatus; experience_type: ResumeExperienceType; summary: string; technologies: string; date_text: string; credential_type: string; completion_status: string; evidence: string; degree_level: string; field_of_study: string; enrollment_status: string; graduation_date: string };
type CertificationEntry = { name: string; issuer: string; date: string; verified: boolean; confirmation_status: ClaimStatus };
type ProjectEntry = { name: string; description: string; technologies: string; capabilities: string; url: string; kind: "independent" | "coursework" | "unknown"; verified: boolean; confirmation_status: ClaimStatus };
type ClaimStatus = "unknown" | "unconfirmed" | "confirmed" | "contradicted";
type ProfileEligibility = {
  education_history_complete: boolean;
  current_enrollment: { status: ClaimStatus; degree_level: string; field_of_study: string };
  recent_graduate: { status: ClaimStatus; degree_level: string; field_of_study: string; graduation_date: string };
  professional_experience_years: { status: ClaimStatus; years: string };
  federal: {
    citizenship: "unknown" | "us_citizen" | "us_national" | "permanent_resident" | "other_authorized" | "not_eligible";
    veteran: "unknown" | "veteran" | "not_veteran";
    federal_employment: "unknown" | "current_or_former" | "none";
    clearance: "unknown" | "none" | "confidential" | "secret" | "top_secret" | "sci" | "other";
  };
};
type DuplicateDecision = { merge: boolean; choices: Record<string, "existing" | "import">; confirmImported?: boolean };
const blankEntry: HistoryEntry = { organization: "", title: "", start: "", end: "", verified: false, confirmation_status: "unconfirmed", experience_type: "unknown", summary: "", technologies: "", date_text: "", credential_type: "unknown", completion_status: "not_stated", evidence: "", degree_level: "unknown", field_of_study: "", enrollment_status: "unknown", graduation_date: "" };
const blankEligibility: ProfileEligibility = { education_history_complete: false, current_enrollment: { status: "unknown", degree_level: "unknown", field_of_study: "" }, recent_graduate: { status: "unknown", degree_level: "unknown", field_of_study: "", graduation_date: "" }, professional_experience_years: { status: "unknown", years: "" }, federal: { citizenship: "unknown", veteran: "unknown", federal_employment: "unknown", clearance: "unknown" } };

function profileEligibility(value?: Json): ProfileEligibility {
  if (!isRecord(value)) return { ...blankEligibility, current_enrollment: { ...blankEligibility.current_enrollment }, recent_graduate: { ...blankEligibility.recent_graduate }, professional_experience_years: { ...blankEligibility.professional_experience_years } };
  const readClaim = (key: "current_enrollment" | "recent_graduate" | "professional_experience_years") => {
    const item: Record<string, unknown> = isRecord(value[key]) ? value[key] : {};
    const status: ClaimStatus = item.status === "confirmed" || item.status === "contradicted" || item.status === "unconfirmed" ? item.status : "unknown";
    return { item, status };
  };
  const current = readClaim("current_enrollment");
  const graduate = readClaim("recent_graduate");
  const experience = readClaim("professional_experience_years");
  return {
    education_history_complete: value.education_history_complete === true,
    current_enrollment: { status: current.status, degree_level: typeof current.item.degree_level === "string" ? current.item.degree_level : "unknown", field_of_study: typeof current.item.field_of_study === "string" ? current.item.field_of_study : "" },
    recent_graduate: { status: graduate.status, degree_level: typeof graduate.item.degree_level === "string" ? graduate.item.degree_level : "unknown", field_of_study: typeof graduate.item.field_of_study === "string" ? graduate.item.field_of_study : "", graduation_date: typeof graduate.item.graduation_date === "string" ? graduate.item.graduation_date : "" },
    professional_experience_years: { status: experience.status, years: typeof experience.item.years === "number" ? String(experience.item.years) : "" },
    federal: isRecord(value.federal) ? {
      citizenship: isChoice(value.federal.citizenship, ["us_citizen", "us_national", "permanent_resident", "other_authorized", "not_eligible"] as const),
      veteran: isChoice(value.federal.veteran, ["veteran", "not_veteran"] as const),
      federal_employment: isChoice(value.federal.federal_employment, ["current_or_former", "none"] as const),
      clearance: isChoice(value.federal.clearance, ["none", "confidential", "secret", "top_secret", "sci", "other"] as const),
    } : { ...blankEligibility.federal },
  };
}

function isChoice<const T extends readonly string[]>(value: unknown, choices: T): T[number] | "unknown" {
  return typeof value === "string" && choices.includes(value) ? value : "unknown";
}

function recordConfirmation(value: unknown, legacyVerified: unknown): ClaimStatus {
  return value === "unknown" || value === "unconfirmed" || value === "confirmed" || value === "contradicted"
    ? value : legacyVerified === true ? "confirmed" : "unconfirmed";
}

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
      end: typeof entry.end === "string" ? entry.end : "", verified: recordConfirmation(entry.confirmation_status, entry.verified) === "confirmed",
      confirmation_status: recordConfirmation(entry.confirmation_status, entry.verified),
      experience_type: rawType === "employee" || rawType === "self_employed" || rawType === "volunteer" || rawType === "independent_project" || rawType === "internship" || rawType === "contract" ? rawType : "unknown",
      summary: typeof entry.summary === "string" ? entry.summary : "",
      technologies: Array.isArray(entry.technologies) ? entry.technologies.filter((item): item is string => typeof item === "string").join(", ") : "",
      date_text: typeof entry.date_text === "string" ? entry.date_text : typeof entry.dateText === "string" ? entry.dateText : "",
      credential_type: typeof entry.credential_type === "string" ? entry.credential_type : typeof entry.credentialType === "string" ? entry.credentialType : "unknown",
      completion_status: typeof entry.completion_status === "string" ? entry.completion_status : typeof entry.completionStatus === "string" ? entry.completionStatus : "not_stated",
      evidence: typeof entry.evidence === "string" ? entry.evidence : "",
      degree_level: typeof entry.degree_level === "string" ? entry.degree_level : typeof entry.degreeLevel === "string" ? entry.degreeLevel : "unknown",
      field_of_study: typeof entry.field_of_study === "string" ? entry.field_of_study : typeof entry.fieldOfStudy === "string" ? entry.fieldOfStudy : "",
      enrollment_status: typeof entry.enrollment_status === "string" ? entry.enrollment_status : typeof entry.enrollmentStatus === "string" ? entry.enrollmentStatus : "unknown",
      graduation_date: typeof entry.graduation_date === "string" ? entry.graduation_date : typeof entry.graduationDate === "string" ? entry.graduationDate : "",
    }];
  });
}

function certifications(value?: Json): CertificationEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.name !== "string") return [];
    const confirmation_status = recordConfirmation(entry.confirmation_status, entry.verified);
    return [{ name: entry.name, issuer: typeof entry.issuer === "string" ? entry.issuer : "", date: typeof entry.date === "string" ? entry.date : "", verified: confirmation_status === "confirmed", confirmation_status }];
  });
}

function projects(value?: Json): ProjectEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.name !== "string") return [];
    const confirmation_status = recordConfirmation(entry.confirmation_status, entry.verified);
    return [{
      name: entry.name,
      description: typeof entry.description === "string" ? entry.description : "",
      technologies: Array.isArray(entry.technologies) ? entry.technologies.filter((item): item is string => typeof item === "string").join(", ") : "",
      capabilities: Array.isArray(entry.capabilities) ? entry.capabilities.filter((item): item is string => typeof item === "string").join(", ") : "",
      url: typeof entry.url === "string" ? entry.url : "",
      kind: entry.kind === "independent" || entry.kind === "coursework" ? entry.kind : "unknown",
      verified: confirmation_status === "confirmed", confirmation_status,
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
      ? { ...entry, ...patch, confirmation_status: patch.confirmation_status ?? "unconfirmed", verified: patch.confirmation_status === "confirmed" }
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
            {kind === "Education" && <>
              <Field label="Degree level"><select className={selectClass} value={entry.degree_level} onChange={(event) => update(index, { degree_level: event.target.value })}><option value="unknown">Unspecified</option><option value="doctoral">Doctoral / PhD</option><option value="masters">Master’s</option><option value="bachelors">Bachelor’s</option><option value="associate">Associate</option><option value="other">Other</option></select></Field>
              <Field label="Field of study"><Input maxLength={120} value={entry.field_of_study} onChange={(event) => update(index, { field_of_study: event.target.value })} /></Field>
              <Field label="Enrollment status"><select className={selectClass} value={entry.enrollment_status} onChange={(event) => update(index, { enrollment_status: event.target.value })}><option value="unknown">Not confirmed</option><option value="current">Currently enrolled</option><option value="completed">Completed</option><option value="not_enrolled">Not currently enrolled</option></select></Field>
              <Field label="Graduation date (if known)"><Input placeholder="YYYY or YYYY-MM-DD" value={entry.graduation_date} onChange={(event) => update(index, { graduation_date: event.target.value })} /></Field>
            </>}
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
            <label className="flex items-center gap-2 text-sm">Information status<select className={selectClass} value={entry.confirmation_status} onChange={(event) => update(index, { confirmation_status: event.target.value as ClaimStatus })}><option value="unknown">Unknown</option><option value="unconfirmed">Needs confirmation</option><option value="confirmed">I confirm this information</option><option value="contradicted">I confirm this is inaccurate</option></select></label>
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
  const [eligibility, setEligibility] = useState(() => profileEligibility(profile?.eligibility));
  const [duplicateReviewOpen, setDuplicateReviewOpen] = useState(false);
  const [duplicateDecisions, setDuplicateDecisions] = useState<Record<string, DuplicateDecision>>({});
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((old) => ({ ...old, [key]: value }));

  const profileRecords = {
    education: education.map((entry) => ({ ...entry, institution: entry.organization, program: entry.title })),
    employment: employment.map((entry) => ({ ...entry, employer: entry.organization })),
    certification: certificationRecords,
    project: projectRecords,
  };
  const profileDuplicates = (Object.entries(profileRecords) as [ImportRecordKind, Record<string, unknown>[]][])
    .flatMap(([kind, entries]) => findExistingProfileDuplicates({ [kind]: entries }));

  const duplicateKey = (item: ExistingProfileDuplicate) => `${item.kind}:${item.firstIndex}:${item.secondIndex}`;
  const duplicateTitle = (kind: ImportRecordKind, record: Record<string, unknown>) => {
    const values = importRecordValues(kind, record);
    return kind === "education" ? `${values.program || "Education record"} · ${values.institution}`
      : kind === "employment" ? `${values.title || "Experience record"} · ${values.employer}`
        : `${values.name || (kind === "project" ? "Project" : "Certification")}${kind === "certification" && values.issuer ? ` · ${values.issuer}` : ""}`;
  };

  function reviewedEntries(kind: ImportRecordKind, entries: Record<string, unknown>[]): Record<string, unknown>[] {
    return mergeReviewedDuplicates(kind, entries, duplicateDecisions);
  }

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
    const professionalYears = eligibility.professional_experience_years.years === "" ? null : Number(eligibility.professional_experience_years.years);
    if (minimum_salary !== null && maximum_salary !== null && minimum_salary > maximum_salary) {
      toast({ variant: "destructive", title: "Minimum salary must be at or below the maximum" });
      return;
    }
    if (eligibility.professional_experience_years.status === "confirmed" &&
      (professionalYears === null || !Number.isFinite(professionalYears) || professionalYears < 0 || professionalYears > 60)) {
      toast({ variant: "destructive", title: "Enter confirmed professional experience between 0 and 60 years" });
      return;
    }

    setBusy(true);
    try {
      const list = (value: string) => [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))];
      const mergedEducation = reviewedEntries("education", profileRecords.education).map((entry) => ({
        ...(entry as unknown as HistoryEntry), organization: String(entry.institution ?? entry.organization ?? ""), title: String(entry.program ?? entry.title ?? ""),
      }));
      const mergedEmployment = reviewedEntries("employment", profileRecords.employment).map((entry) => ({
        ...(entry as unknown as HistoryEntry), organization: String(entry.employer ?? entry.organization ?? ""), title: String(entry.title ?? ""),
      }));
      const { error } = await supabase.from("candidate_profiles").upsert({
        ...form, user_id: user.id,
        education: mergedEducation.map((entry) => ({ institution: entry.organization, program: entry.title, start: entry.start || null, end: entry.end || null, date_text: entry.date_text || null, credential_type: entry.credential_type, completion_status: entry.completion_status, degree_level: entry.degree_level, field_of_study: entry.field_of_study.trim(), enrollment_status: entry.enrollment_status, graduation_date: entry.graduation_date || null, evidence: entry.evidence, verified: entry.confirmation_status === "confirmed", confirmation_status: entry.confirmation_status })),
        employment: mergedEmployment.map((entry) => ({ organization: entry.organization, title: entry.title, start: entry.start || null, end: entry.end || null, summary: entry.summary, technologies: list(entry.technologies), experience_type: entry.experience_type, evidence: entry.evidence, verified: entry.confirmation_status === "confirmed", confirmation_status: entry.confirmation_status })),
        certifications: reviewedEntries("certification", profileRecords.certification) as unknown as CertificationEntry[], projects: (reviewedEntries("project", profileRecords.project) as unknown as ProjectEntry[]).map((entry) => ({ ...entry, technologies: list(entry.technologies), capabilities: list(entry.capabilities) })), eligibility: {
          education_history_complete: eligibility.education_history_complete,
          current_enrollment: { ...eligibility.current_enrollment, field_of_study: eligibility.current_enrollment.field_of_study.trim() },
          recent_graduate: { ...eligibility.recent_graduate, field_of_study: eligibility.recent_graduate.field_of_study.trim(), graduation_date: eligibility.recent_graduate.graduation_date || null },
          professional_experience_years: { status: eligibility.professional_experience_years.status, years: professionalYears },
          federal: eligibility.federal,
        }, minimum_salary, maximum_salary,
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

  function updateCertification(index: number, patch: Partial<CertificationEntry>) {
    setCertificationRecords((old) => old.map((item, position) => position === index
      ? { ...item, ...patch, confirmation_status: patch.confirmation_status ?? "unconfirmed", verified: patch.confirmation_status === "confirmed" }
      : item));
  }

  function updateProject(index: number, patch: Partial<ProjectEntry>) {
    setProjectRecords((old) => old.map((item, position) => position === index
      ? { ...item, ...patch, confirmation_status: patch.confirmation_status ?? "unconfirmed", verified: patch.confirmation_status === "confirmed" }
      : item));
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
      {profileDuplicates.length > 0 && <Panel title="Existing profile duplicates">
        <p className="text-sm text-muted-foreground">Possible matches are suggestions. Review each pair and select a merge explicitly. No records change until you choose “Save profile.” Cancel closes this review without merging anything.</p>
        {!duplicateReviewOpen ? <Button type="button" variant="outline" onClick={() => setDuplicateReviewOpen(true)}>Review {profileDuplicates.length} possible duplicate{profileDuplicates.length === 1 ? "" : "s"}</Button> : <div className="space-y-3">
          {profileDuplicates.map((duplicate) => {
            const key = duplicateKey(duplicate);
            const firstValues = importRecordValues(duplicate.kind, duplicate.first);
            const secondValues = importRecordValues(duplicate.kind, duplicate.second);
            const reviewFields = reviewImportFields(duplicate.kind, duplicate.first, secondValues);
            const firstConfirmed = duplicate.first.confirmation_status === "confirmed" || duplicate.first.verified === true;
            const secondConfirmed = duplicate.second.confirmation_status === "confirmed" || duplicate.second.verified === true;
            const plan = duplicateDecisions[key] ?? { merge: false, choices: {} };
            const choiceFor = (field: string) => plan.choices[field] ?? (secondConfirmed && !firstConfirmed ? "import" : "existing");
            const requiresImportedConfirmation = Boolean(firstConfirmed || secondConfirmed) && reviewFields.some((field) => {
              const selectedIsConfirmed = choiceFor(field.key) === "import" ? secondConfirmed : firstConfirmed;
              return !selectedIsConfirmed;
            });
            return <fieldset key={key} className="space-y-3 rounded-lg border border-border p-3">
              <legend className="px-1 text-xs font-semibold capitalize">Possible {duplicate.kind} duplicate</legend>
              <p className="text-sm">First record: {duplicateTitle(duplicate.kind, duplicate.first)}</p>
              <p className="text-sm">Second record: {duplicateTitle(duplicate.kind, duplicate.second)}</p>
              {reviewFields.length > 0 && <div className="space-y-2 rounded-md bg-amber-50 p-3 text-xs text-amber-950">
                <p className="font-semibold">Review missing or differing values</p>
                {reviewFields.map(({ key: field, kind: fieldKind, existing, incoming }) => <label key={field} className="block">{field.replace(/_/g, " ")} · {fieldKind === "missing" ? `missing from first record; second has “${incoming}”` : fieldKind === "refinement" ? `first record has “${existing}”; second has the more precise “${incoming}”` : `“${existing}” / “${incoming}”`}
                  <select aria-label={`Value to keep for ${field} in ${key}`} className={`${selectClass} mt-1`} value={choiceFor(field)} onChange={(event) => setDuplicateDecisions((old) => ({ ...old, [key]: { ...plan, choices: { ...plan.choices, [field]: event.target.value as "existing" | "import" } } }))}><option value="existing">Keep first record / leave missing</option><option value="import">Use second record’s value</option></select>
                </label>)}
              </div>}
              {requiresImportedConfirmation && <label className="flex items-start gap-2 rounded-md border border-amber-300 p-2 text-xs"><input type="checkbox" className="mt-0.5" checked={plan.confirmImported === true} onChange={(event) => setDuplicateDecisions((old) => ({ ...old, [key]: { ...plan, confirmImported: event.target.checked } }))} />I reviewed the selected second-record values and confirm adding them to this confirmed record.</label>}
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={requiresImportedConfirmation && !plan.confirmImported} checked={plan.merge} onChange={(event) => setDuplicateDecisions((old) => ({ ...old, [key]: { ...plan, merge: event.target.checked } }))} />Merge this pair when I save the profile</label>
            </fieldset>;
          })}
          <Button type="button" variant="ghost" onClick={() => { setDuplicateDecisions({}); setDuplicateReviewOpen(false); }}>Cancel duplicate review</Button>
        </div>}
      </Panel>}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Panel title="Certifications">
          <p className="text-sm text-muted-foreground">Only include credentials you have actually been awarded. Coursework belongs under education or projects.</p>
          {certificationRecords.map((entry, index) => <fieldset key={index} className="space-y-3 rounded-md border p-3"><legend className="px-1 text-xs text-muted-foreground">Certification {index + 1}</legend><div className="grid gap-3 sm:grid-cols-2"><Field label="Name"><Input value={entry.name} onChange={(event) => updateCertification(index, { name: event.target.value })} /></Field><Field label="Issuer"><Input value={entry.issuer} onChange={(event) => updateCertification(index, { issuer: event.target.value })} /></Field><Field label="Date"><Input value={entry.date} onChange={(event) => updateCertification(index, { date: event.target.value })} /></Field><Field label="Information status"><select className={selectClass} value={entry.confirmation_status} onChange={(event) => updateCertification(index, { confirmation_status: event.target.value as ClaimStatus })}><option value="unknown">Unknown</option><option value="unconfirmed">Needs confirmation</option><option value="confirmed">I confirm this credential</option><option value="contradicted">I confirm this is inaccurate</option></select></Field></div><Button type="button" variant="ghost" size="sm" onClick={() => setCertificationRecords((old) => old.filter((_, position) => position !== index))}>Remove</Button></fieldset>)}
          <Button type="button" variant="outline" size="sm" onClick={() => setCertificationRecords((old) => [...old, { name: "", issuer: "", date: "", verified: false, confirmation_status: "unconfirmed" }])}>Add certification</Button>
        </Panel>
        <Panel title="Projects">
          <p className="text-sm text-muted-foreground">Keep independent projects and coursework separate from paid employment.</p>
          {projectRecords.map((entry, index) => <fieldset key={index} className="space-y-3 rounded-md border p-3"><legend className="px-1 text-xs text-muted-foreground">Project {index + 1}</legend><div className="grid gap-3 sm:grid-cols-2"><Field label="Name"><Input value={entry.name} onChange={(event) => updateProject(index, { name: event.target.value })} /></Field><Field label="Project type"><select className={selectClass} value={entry.kind} onChange={(event) => updateProject(index, { kind: event.target.value as ProjectEntry["kind"] })}><option value="independent">Independent project</option><option value="coursework">Coursework</option><option value="unknown">Unspecified</option></select></Field><Field label="Technologies"><Input value={entry.technologies} onChange={(event) => updateProject(index, { technologies: event.target.value })} /></Field><Field label="Engineering capabilities"><Input placeholder="API development, agent orchestration…" value={entry.capabilities} onChange={(event) => updateProject(index, { capabilities: event.target.value })} /></Field><Field label="Project URL"><Input type="url" value={entry.url} onChange={(event) => updateProject(index, { url: event.target.value })} /></Field></div><Field label="Description"><Textarea maxLength={2000} value={entry.description} onChange={(event) => updateProject(index, { description: event.target.value })} /></Field><label className="flex items-center gap-2 text-sm">Information status<select className={selectClass} value={entry.confirmation_status} onChange={(event) => updateProject(index, { confirmation_status: event.target.value as ClaimStatus })}><option value="unknown">Unknown</option><option value="unconfirmed">Needs confirmation</option><option value="confirmed">I confirm this project</option><option value="contradicted">I confirm this is inaccurate</option></select></label><Button type="button" variant="ghost" size="sm" onClick={() => setProjectRecords((old) => old.filter((_, position) => position !== index))}>Remove</Button></fieldset>)}
          <Button type="button" variant="outline" size="sm" onClick={() => setProjectRecords((old) => [...old, { name: "", description: "", technologies: "", capabilities: "", url: "", kind: "unknown", verified: false, confirmation_status: "unconfirmed" }])}>Add project</Button>
        </Panel>
      </div>
      <Panel title="Eligibility details">
        <p className="text-sm text-muted-foreground">Answer only what you know. Unknown or unconfirmed answers remain unresolved and will not be treated as confirmed qualifications. Certificates and professional training are separate from college or university degrees.</p>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-primary" checked={eligibility.education_history_complete} onChange={(event) => setEligibility((old) => ({ ...old, education_history_complete: event.target.checked }))} /><span>Have you listed all your completed college or university degrees?</span></label>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Are you currently enrolled in a college or university degree program?"><select className={selectClass} value={eligibility.current_enrollment.status} onChange={(event) => setEligibility((old) => ({ ...old, current_enrollment: { ...old.current_enrollment, status: event.target.value as ClaimStatus } }))}><option value="unknown">I’m not sure / prefer not to say</option><option value="unconfirmed">Suggested, but I haven’t confirmed</option><option value="confirmed">Yes, I’m currently enrolled</option><option value="contradicted">No, I’m not currently enrolled</option></select></Field>
          {(eligibility.current_enrollment.status === "confirmed" || eligibility.current_enrollment.status === "unconfirmed") && <>
            <Field label="What level is your current degree program?"><select className={selectClass} value={eligibility.current_enrollment.degree_level} onChange={(event) => setEligibility((old) => ({ ...old, current_enrollment: { ...old.current_enrollment, degree_level: event.target.value, status: old.current_enrollment.status === "confirmed" ? "unconfirmed" : old.current_enrollment.status } }))}><option value="unknown">I’m not sure</option><option value="doctoral">Doctoral / PhD</option><option value="masters">Master’s</option><option value="bachelors">Bachelor’s</option><option value="associate">Associate</option><option value="other">Other</option></select></Field>
            <Field label="What is your field of study?"><Input maxLength={120} value={eligibility.current_enrollment.field_of_study} onChange={(event) => setEligibility((old) => ({ ...old, current_enrollment: { ...old.current_enrollment, field_of_study: event.target.value, status: old.current_enrollment.status === "confirmed" ? "unconfirmed" : old.current_enrollment.status } }))} /></Field>
          </>}
          <Field label="Have you recently graduated from a degree program?"><select className={selectClass} value={eligibility.recent_graduate.status} onChange={(event) => setEligibility((old) => ({ ...old, recent_graduate: { ...old.recent_graduate, status: event.target.value as ClaimStatus } }))}><option value="unknown">I’m not sure / prefer not to say</option><option value="unconfirmed">Suggested, but I haven’t confirmed</option><option value="confirmed">Yes, I recently graduated</option><option value="contradicted">No, I did not recently graduate</option></select></Field>
          {(eligibility.recent_graduate.status === "confirmed" || eligibility.recent_graduate.status === "unconfirmed") && <>
            <Field label="What level was the completed degree?"><select className={selectClass} value={eligibility.recent_graduate.degree_level} onChange={(event) => setEligibility((old) => ({ ...old, recent_graduate: { ...old.recent_graduate, degree_level: event.target.value, status: old.recent_graduate.status === "confirmed" ? "unconfirmed" : old.recent_graduate.status } }))}><option value="unknown">I’m not sure</option><option value="doctoral">Doctoral / PhD</option><option value="masters">Master’s</option><option value="bachelors">Bachelor’s</option><option value="associate">Associate</option><option value="other">Other</option></select></Field>
            <Field label="What was your field of study?"><Input maxLength={120} value={eligibility.recent_graduate.field_of_study} onChange={(event) => setEligibility((old) => ({ ...old, recent_graduate: { ...old.recent_graduate, field_of_study: event.target.value, status: old.recent_graduate.status === "confirmed" ? "unconfirmed" : old.recent_graduate.status } }))} /></Field>
            <Field label="When did you graduate? (optional)"><Input type="date" value={eligibility.recent_graduate.graduation_date} onChange={(event) => setEligibility((old) => ({ ...old, recent_graduate: { ...old.recent_graduate, graduation_date: event.target.value, status: old.recent_graduate.status === "confirmed" ? "unconfirmed" : old.recent_graduate.status } }))} /></Field>
          </>}
          <Field label="How many years of relevant professional experience do you have?"><select className={selectClass} value={eligibility.professional_experience_years.status} onChange={(event) => setEligibility((old) => ({ ...old, professional_experience_years: { ...old.professional_experience_years, status: event.target.value as ClaimStatus } }))}><option value="unknown">I’m not sure / prefer not to say</option><option value="unconfirmed">I have a number, but haven’t confirmed it</option><option value="confirmed">I can confirm the number below</option><option value="contradicted">Conflicting information needs review</option></select></Field>
          {(eligibility.professional_experience_years.status === "confirmed" || eligibility.professional_experience_years.status === "unconfirmed") && <Field label="Years (enter 0 if none; leave unknown if you’re unsure)"><Input type="number" min={0} max={60} step={0.5} value={eligibility.professional_experience_years.years} onChange={(event) => setEligibility((old) => ({ ...old, professional_experience_years: { ...old.professional_experience_years, years: event.target.value, status: old.professional_experience_years.status === "confirmed" ? "unconfirmed" : old.professional_experience_years.status } }))} /></Field>}
        </div>
        <details className="mt-4 rounded-lg border border-border px-3 py-2">
          <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-primary">Federal hiring details (optional)</summary>
          <p className="mb-3 text-sm text-muted-foreground">Only choose details you confirm yourself. These are not inferred from a résumé and are not sent to job providers.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Citizenship or work eligibility for federal roles">
              <select className={selectClass} value={eligibility.federal.citizenship} onChange={(event) => setEligibility((old) => ({ ...old, federal: { ...old.federal, citizenship: event.target.value as typeof old.federal.citizenship } }))}>
                <option value="unknown">Not provided / unsure</option><option value="us_citizen">I confirm I am a U.S. citizen</option><option value="us_national">I confirm I am a U.S. national</option><option value="permanent_resident">I confirm I am a lawful permanent resident</option><option value="other_authorized">I confirm another eligibility basis</option><option value="not_eligible">I confirm I do not meet the stated citizenship/work eligibility</option>
              </select>
            </Field>
            <Field label="Veteran hiring-path eligibility">
              <select className={selectClass} value={eligibility.federal.veteran} onChange={(event) => setEligibility((old) => ({ ...old, federal: { ...old.federal, veteran: event.target.value as typeof old.federal.veteran } }))}>
                <option value="unknown">Not provided / unsure</option><option value="veteran">I confirm I am eligible for a veteran hiring path</option><option value="not_veteran">I confirm I am not eligible for a veteran hiring path</option>
              </select>
            </Field>
            <Field label="Federal employee hiring-path eligibility">
              <select className={selectClass} value={eligibility.federal.federal_employment} onChange={(event) => setEligibility((old) => ({ ...old, federal: { ...old.federal, federal_employment: event.target.value as typeof old.federal.federal_employment } }))}>
                <option value="unknown">Not provided / unsure</option><option value="current_or_former">I confirm I meet the federal employee or status path stated</option><option value="none">I confirm I do not meet a federal employee or status path</option>
              </select>
            </Field>
            <Field label="Current security clearance (if you choose to provide it)">
              <select className={selectClass} value={eligibility.federal.clearance} onChange={(event) => setEligibility((old) => ({ ...old, federal: { ...old.federal, clearance: event.target.value as typeof old.federal.clearance } }))}>
                <option value="unknown">Not provided / unsure</option><option value="none">I confirm I do not currently hold a clearance</option><option value="confidential">Confidential</option><option value="secret">Secret</option><option value="top_secret">Top Secret</option><option value="sci">SCI access</option><option value="other">Another clearance level</option>
              </select>
            </Field>
          </div>
        </details>
      </Panel>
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
