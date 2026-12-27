import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, ChevronUp, LoaderCircle, Sparkles, UserRoundCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import type { Json, Tables } from "@/integrations/supabase/types";
import { extractResumeText, ResumeExtractionError, type ExtractionProgress } from "@/lib/resume-extraction";
import { isRecord } from "@/lib/function-responses";
import { extractContactHints, validateResumeProfileProposal, type ResumeExperienceType, type ResumeProfileProposal } from "@/lib/resume-profile";
import { invokeMessage, messageFor, useAccount, useProfile, useRefreshWorkspace, useResumes } from "./data";
import { EmptyState, Field, LoadState, PageHeading, Panel, selectClass } from "./presentation";

type Profile = Tables<"candidate_profiles">;
type RecordKind = "education" | "employment" | "certification" | "project";
type ReviewRecord = { id: string; kind: RecordKind; values: Record<string, string>; evidence: string; selected: boolean; conflict: boolean };
type ProfileFields = Pick<Profile, "full_name" | "contact_email" | "phone" | "portfolio_url" | "github_url" | "linkedin_url" | "preferred_location">;
const configuredResumeAIProvider = typeof __CFF_AI_PROVIDER__ === "undefined" ? "anthropic" : __CFF_AI_PROVIDER__;
const recordKeys: Record<RecordKind, { key: string; label: string }[]> = {
  education: [{ key: "institution", label: "School or institution" }, { key: "program", label: "Degree or program" }, { key: "degree_level", label: "Degree level" }, { key: "field_of_study", label: "Field of study" }, { key: "enrollment_status", label: "Enrollment status" }, { key: "graduation_date", label: "Graduation date" }, { key: "date_text", label: "Date as shown in résumé" }, { key: "credential_type", label: "Record type" }, { key: "completion_status", label: "Completion status" }, { key: "start", label: "Start year" }, { key: "end", label: "End year" }],
  employment: [{ key: "experience_type", label: "Experience category" }, { key: "employer", label: "Organization or context" }, { key: "title", label: "Role or project title" }, { key: "start", label: "Start" }, { key: "end", label: "End" }, { key: "summary", label: "Résumé description" }, { key: "technologies", label: "Technologies" }],
  certification: [{ key: "name", label: "Certification" }, { key: "issuer", label: "Issuer" }, { key: "date", label: "Date" }],
  project: [{ key: "name", label: "Project" }, { key: "kind", label: "Project type" }, { key: "description", label: "Description" }, { key: "technologies", label: "Technologies" }, { key: "capabilities", label: "Engineering capabilities" }, { key: "url", label: "Project URL" }],
};
const experienceTypeOptions: { value: ResumeExperienceType; label: string }[] = [
  { value: "employee", label: "Employee" }, { value: "self_employed", label: "Self-employed" },
  { value: "volunteer", label: "Volunteer" }, { value: "independent_project", label: "Independent project" },
  { value: "internship", label: "Internship" }, { value: "contract", label: "Contract" }, { value: "unknown", label: "Unknown" },
];

function reviewOptions(kind: RecordKind, key: string): { value: string; label: string }[] | null {
  if (kind === "employment" && key === "experience_type") return experienceTypeOptions;
  if (kind === "education" && key === "credential_type") return [
    { value: "degree", label: "Degree" }, { value: "certificate", label: "Certificate" },
    { value: "professional_training", label: "Professional training" }, { value: "coursework", label: "Coursework" }, { value: "unknown", label: "Unknown" },
  ];
  if (kind === "education" && key === "degree_level") return [
    { value: "unknown", label: "Unknown" }, { value: "doctoral", label: "Doctoral / PhD" }, { value: "masters", label: "Master’s" },
    { value: "bachelors", label: "Bachelor’s" }, { value: "associate", label: "Associate" }, { value: "other", label: "Other" },
  ];
  if (kind === "education" && key === "enrollment_status") return [
    { value: "unknown", label: "Unknown" }, { value: "current", label: "Currently enrolled" }, { value: "completed", label: "Completed" }, { value: "not_enrolled", label: "Not currently enrolled" },
  ];
  if (kind === "education" && key === "completion_status") return [
    { value: "completed", label: "Completed" }, { value: "in_progress", label: "In progress" }, { value: "not_stated", label: "Not stated" },
  ];
  if (kind === "project" && key === "kind") return [
    { value: "independent", label: "Independent project" }, { value: "coursework", label: "Coursework project" }, { value: "unknown", label: "Type unknown" },
  ];
  return null;
}

function recordsFromProposal(proposal: ResumeProfileProposal, profile: Profile | null): ReviewRecord[] {
  const current = (kind: RecordKind): Record<string, unknown>[] => {
    const value = profile?.[kind === "certification" ? "certifications" : kind === "project" ? "projects" : kind];
    return Array.isArray(value) ? value.flatMap((item) => isRecord(item) ? [item] : []) : [];
  };
  const values: Record<RecordKind, Record<string, string>[]> = {
    education: proposal.education.map(({ institution, program, start, end, dateText, credentialType, completionStatus, degreeLevel, fieldOfStudy, enrollmentStatus, graduationDate }) => ({ institution, program, start: start ?? "", end: end ?? "", date_text: dateText ?? "", credential_type: credentialType ?? "unknown", completion_status: completionStatus ?? "not_stated", degree_level: degreeLevel ?? "unknown", field_of_study: fieldOfStudy ?? "", enrollment_status: enrollmentStatus ?? "unknown", graduation_date: graduationDate ?? "" })),
    employment: proposal.employment.map(({ employer, title, start, end, summary, experienceType, technologies }) => ({ employer, title, start: start ?? "", end: end ?? "", summary: summary ?? "", experience_type: experienceType ?? "unknown", technologies: (technologies ?? []).join(", ") })),
    certification: proposal.certifications.map(({ name, issuer, date }) => ({ name, issuer: issuer ?? "", date: date ?? "" })),
    project: proposal.projects.map(({ name, description, technologies, capabilities, url, kind }) => ({ name, description, technologies: technologies.join(", "), capabilities: (capabilities ?? []).join(", "), url: url ?? "", kind })),
  };
  const evidence: Record<RecordKind, string[]> = {
    education: proposal.education.map((item) => item.evidence),
    employment: proposal.employment.map((item) => item.evidence),
    certification: proposal.certifications.map((item) => item.evidence),
    project: proposal.projects.map((item) => item.evidence),
  };
  return (Object.keys(values) as RecordKind[]).flatMap((kind) => values[kind].map((item, index) => {
    const identity = kind === "education" ? `${item.institution}|${item.program}`
      : kind === "employment" ? `${item.employer}|${item.title}` : item.name;
    const exists = current(kind).some((old) => {
      const oldIdentity = kind === "education" ? `${String(old.institution ?? "")}|${String(old.program ?? "")}`
        : kind === "employment" ? `${String(old.organization ?? old.employer ?? "")}|${String(old.title ?? "")}` : String(old.name ?? "");
      return oldIdentity.trim().toLocaleLowerCase() === identity.trim().toLocaleLowerCase();
    });
    return { id: `${kind}-${index}`, kind, values: item, evidence: evidence[kind][index] ?? "", selected: !exists, conflict: exists };
  }));
}

function jsonArray(value: Json | undefined): Json[] {
  return Array.isArray(value) ? value : [];
}

function list(value: string) {
  return [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))];
}

function incompleteCategoryLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const labels: Record<string, string> = {
    education: "education and training", training: "professional training", employment: "employment", certifications: "certifications", projects: "projects",
    technicalSkills: "skills", fullName: "contact details", contactEmail: "contact details", phone: "contact details",
    portfolioUrl: "contact details", githubUrl: "contact details", linkedinUrl: "contact details",
    experienceLevel: "experience level", suggestedJobTitles: "job-title suggestions",
  };
  return [...new Set(value.flatMap((field) => {
    if (typeof field !== "string") return [];
    const category = field.match(/^[A-Za-z]+/)?.[0];
    return category && labels[category] ? [labels[category]] : [];
  }))];
}

function makeImportedRecord(record: ReviewRecord): Record<string, Json> {
  const value = record.values;
  if (record.kind === "education") return {
    institution: value.institution ?? "", program: value.program ?? "", start: value.start || null,
    end: value.end || null, date_text: value.date_text || null, credential_type: value.credential_type || "unknown",
    completion_status: value.completion_status || "not_stated", degree_level: value.degree_level || "unknown", field_of_study: value.field_of_study || "",
    enrollment_status: value.enrollment_status || "unknown", graduation_date: value.graduation_date || null,
    evidence: record.evidence, verified: false, confirmation_status: "unconfirmed", source: "resume_import",
  };
  if (record.kind === "employment") return {
    organization: value.employer ?? "", title: value.title ?? "", start: value.start || null,
    end: value.end || null, summary: value.summary ?? "", technologies: list(value.technologies ?? ""),
    experience_type: value.experience_type || "unknown", evidence: record.evidence, verified: false, confirmation_status: "unconfirmed", source: "resume_import",
  };
  if (record.kind === "certification") return {
    name: value.name ?? "", issuer: value.issuer || null, date: value.date || null,
    verified: false, confirmation_status: "unconfirmed", source: "resume_import",
  };
  return {
    name: value.name ?? "", description: value.description ?? "", technologies: list(value.technologies ?? ""),
    capabilities: list(value.capabilities ?? ""), url: value.url || null, kind: value.kind ?? "unknown", verified: false, confirmation_status: "unconfirmed", source: "resume_import",
  };
}

export default function ResumeOnboardingPage() {
  const user = useAccount();
  const navigate = useNavigate();
  const profileQuery = useProfile();
  const resumesQuery = useResumes();
  const refresh = useRefreshWorkspace();
  const fileInput = useRef<HTMLInputElement>(null);
  const parseController = useRef<AbortController | null>(null);
  const parseInFlight = useRef(false);
  const parseStartedAt = useRef(0);
  const extractionController = useRef<AbortController | null>(null);
  const extractionRequest = useRef(0);
  const [file, setFile] = useState<File | null>(null);
  const [uploadPath, setUploadPath] = useState<string | null>(null);
  const [existingResumeId, setExistingResumeId] = useState("");
  const [resumeText, setResumeText] = useState("");
  const [resumeName, setResumeName] = useState("");
  const [resumeCategory, setResumeCategory] = useState("Custom");
  const [progress, setProgress] = useState<ExtractionProgress | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractionComplete, setExtractionComplete] = useState(false);
  const [showTextEditor, setShowTextEditor] = useState(false);
  const [extractionWarning, setExtractionWarning] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState("");
  const [parsing, setParsing] = useState(false);
  const [parsingElapsedMs, setParsingElapsedMs] = useState(0);
  const [proposal, setProposal] = useState<ResumeProfileProposal | null>(null);
  const [proposalWarning, setProposalWarning] = useState("");
  const [step, setStep] = useState<"source" | "review" | "complete">("source");
  const [fields, setFields] = useState<ProfileFields | null>(null);
  const [records, setRecords] = useState<ReviewRecord[]>([]);
  const [skills, setSkills] = useState("");
  const [titles, setTitles] = useState("");
  const [experience, setExperience] = useState<"" | "entry" | "mid" | "senior">("");
  const [location, setLocation] = useState("");
  const [searchMode, setSearchMode] = useState<Profile["search_mode"]>("both");
  const [contactConflict, setContactConflict] = useState("");
  const [saving, setSaving] = useState(false);
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [sendConsent, setSendConsent] = useState(false);
  const localOllamaEnabled = import.meta.env.DEV && configuredResumeAIProvider === "ollama";

  useEffect(() => () => {
    extractionController.current?.abort();
    parseController.current?.abort();
  }, []);

  useEffect(() => {
    if (!parsing) return;
    const timer = window.setInterval(() => setParsingElapsedMs(Date.now() - parseStartedAt.current), 1000);
    return () => window.clearInterval(timer);
  }, [parsing]);

  const profile = profileQuery.data ?? null;
  const resumes = resumesQuery.data ?? [];

  async function extract(fileToRead: File) {
    extractionController.current?.abort();
    const request = ++extractionRequest.current;
    const controller = new AbortController();
    extractionController.current = controller;
    setExtracting(true);
    setError("");
    setResumeText("");
    setExtractionComplete(false);
    setShowTextEditor(false);
    setProgress(null);
    setExtractionWarning("");
    setAcknowledged(false);
    setSendConsent(false);
    setUploadPath(null);
    try {
      const result = await extractResumeText(fileToRead, (nextProgress) => {
        if (request === extractionRequest.current) setProgress(nextProgress);
      }, controller.signal);
      if (request !== extractionRequest.current) return;
      setResumeText(result.text);
      setExtractionWarning(result.warning ?? "");
      setExtractionComplete(true);
      setShowTextEditor(Boolean(result.warning));
      setFile(fileToRead);
      setExistingResumeId("");
    } catch (cause) {
      if (request !== extractionRequest.current) return;
      setError(messageFor(cause, "Text extraction failed. You can enter verified résumé text manually."));
      setExtractionComplete(false);
      setShowTextEditor(true);
      if (cause instanceof ResumeExtractionError && cause.code === "unsupported") {
        setFile(null);
        if (fileInput.current) fileInput.current.value = "";
      } else setFile(fileToRead);
      setExistingResumeId("");
    } finally {
      if (request === extractionRequest.current) {
        setExtracting(false);
        extractionController.current = null;
      }
    }
  }

  async function chooseExistingResume(id: string) {
    extractionController.current?.abort();
    const request = ++extractionRequest.current;
    setExtracting(false);
    setExistingResumeId(id);
    setFile(null);
    setUploadPath(null);
    setError("");
    setExtractionWarning("");
    setExtractionComplete(false);
    setShowTextEditor(false);
    setAcknowledged(false);
    setSendConsent(false);
    setProgress(null);
    const resume = resumes.find((item) => item.id === id);
    if (!resume) { setResumeText(""); return; }
    setResumeName(resume.label);
    setResumeCategory(resume.category);
    if (resume.resume_text.trim()) { setResumeText(resume.resume_text); return; }
    if (!resume.object_path || !resume.original_filename) {
      setResumeText("");
      setError("This résumé has no searchable text or original document. Select another version or enter verified text manually.");
      return;
    }
    setExtracting(true);
    const controller = new AbortController();
    extractionController.current = controller;
    try {
      const { data, error: downloadError } = await supabase.storage.from("resumes").download(resume.object_path);
      if (downloadError) throw downloadError;
      if (request !== extractionRequest.current) return;
      const downloadedFile = new File([data], resume.original_filename, { type: data.type });
      const result = await extractResumeText(downloadedFile, (nextProgress) => {
        if (request === extractionRequest.current) setProgress(nextProgress);
      }, controller.signal);
      if (request !== extractionRequest.current) return;
      setResumeText(result.text);
      setExtractionWarning(result.warning ?? "");
      setExtractionComplete(true);
      setShowTextEditor(Boolean(result.warning));
    } catch (cause) {
      if (request !== extractionRequest.current) return;
      setError(messageFor(cause, "The stored original could not be extracted. Select another version or enter verified text manually."));
      setExtractionComplete(false);
      setShowTextEditor(true);
    } finally {
      if (request === extractionRequest.current) {
        setExtracting(false);
        extractionController.current = null;
      }
    }
  }

  async function createProposal() {
    if (parseInFlight.current || !resumeText.trim() || !sendConsent || (extractionWarning && !acknowledged)) return;
    parseInFlight.current = true;
    const controller = new AbortController();
    parseController.current = controller;
    parseStartedAt.current = Date.now();
    setParsingElapsedMs(0);
    setParsing(true);
    setError("");
    setProposalWarning("");
    try {
      let data: unknown;
      if (import.meta.env.DEV) {
        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        const accessToken = sessionData.session?.access_token;
        if (sessionError || !accessToken) throw new Error("Sign in again before asking for résumé suggestions.");
        const response = await fetch("/__local-ai/parse-resume", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({ resumeText, consent: sendConsent }),
          signal: controller.signal,
        });
        data = await response.json().catch(() => null);
        if (!response.ok) {
          if (response.status === 499) throw new Error("Résumé extraction was canceled. Nothing was saved; you can retry or continue manually.");
          if (response.status === 504) throw new Error("Local AI extraction reached its time limit. You can retry or continue manually.");
          if (response.status === 502 || response.status === 503) throw new Error("Ollama is unavailable or could not complete the request. Make sure Ollama is running, then retry or continue manually.");
          if (response.status === 422) throw new Error("The extracted details could not be verified against the résumé. Review the résumé text or continue manually.");
          const message = isRecord(data) && typeof data.error === "string" ? data.error : "Profile extraction failed. You can continue manually.";
          throw new Error(message);
        }
      } else {
        const result = await supabase.functions.invoke("parse-resume", { body: { resumeText, consent: sendConsent } });
        if (result.error) throw new Error(await invokeMessage(result.error, "Profile extraction failed. You can continue manually."));
        data = result.data;
      }
      if (!isRecord(data) || !("proposal" in data)) throw new Error("The résumé parser returned an invalid response.");
      const parsed = validateResumeProfileProposal(data.proposal, resumeText);
      if (!parsed) throw new Error("The proposed details could not be verified against the résumé. Continue manually or try again.");
      if (isRecord(data)) {
        const omitted = Array.isArray(data.incompleteFields) ? data.incompleteFields.length : 0;
        const unresolved = incompleteCategoryLabels(data.unresolvedCategories);
        const notDetected = incompleteCategoryLabels(data.notDetectedCategories);
        const notes: string[] = [];
        if (data.incomplete === true && omitted) notes.push(`Some suggestions (${omitted} field or record${omitted === 1 ? "" : "s"}) could not be validated and were discarded.`);
        if (unresolved.length) notes.push(`These labeled sections were present, but their information could not be reliably extracted: ${unresolved.join(", ")}.`);
        if (notDetected.length) notes.push(`No clearly labeled section was detected for ${notDetected.join(", ")}. This does not confirm the information is absent; review the résumé text or add details manually.`);
        if (notes.length) setProposalWarning(`${notes.join(" ")} Review all suggestions before confirming.`);
      }
      const hints = extractContactHints(resumeText);
      const conflictKeys = (["contactEmail", "phone", "portfolioUrl", "githubUrl", "linkedinUrl"] as const)
        .filter((key) => hints[key] && parsed[key] && hints[key] !== parsed[key]);
      const verifiedProposal: ResumeProfileProposal = {
        ...parsed,
        contactEmail: hints.contactEmail ?? parsed.contactEmail,
        phone: hints.phone ?? parsed.phone,
        portfolioUrl: hints.portfolioUrl ?? parsed.portfolioUrl,
        githubUrl: hints.githubUrl ?? parsed.githubUrl,
        linkedinUrl: hints.linkedinUrl ?? parsed.linkedinUrl,
      };
      setProposal(verifiedProposal);
      setReviewConfirmed(false);
      setContactConflict(conflictKeys.length ? "A direct contact detail in the document differed from the AI suggestion. The exact text match is shown; review it before saving." : "");
      setFields({
        full_name: profile?.full_name || verifiedProposal.fullName || "",
        contact_email: profile?.contact_email || verifiedProposal.contactEmail || user.email || "",
        phone: profile?.phone || verifiedProposal.phone || "",
        portfolio_url: profile?.portfolio_url || verifiedProposal.portfolioUrl || "",
        github_url: profile?.github_url || verifiedProposal.githubUrl || "",
        linkedin_url: profile?.linkedin_url || verifiedProposal.linkedinUrl || "",
        preferred_location: profile?.preferred_location ?? "",
      });
      const reviewRecords = recordsFromProposal(verifiedProposal, profile);
      if (import.meta.env.DEV) {
        console.info("[resume-import] review counts", {
          proposed: {
            education: verifiedProposal.education.length,
            employment: verifiedProposal.employment.length,
            certifications: verifiedProposal.certifications.length,
            projects: verifiedProposal.projects.length,
          },
          reviewRows: reviewRecords.length,
          selected: reviewRecords.filter((item) => item.selected).length,
          conflicts: reviewRecords.filter((item) => item.conflict).length,
          selectedProjects: reviewRecords.filter((item) => item.kind === "project" && item.selected).length,
        });
      }
      setRecords(reviewRecords);
      setSkills(profile?.technical_skills.join(", ") || verifiedProposal.technicalSkills.map((skill) => skill.name).join(", "));
      setTitles(profile?.preferred_titles.join(", ") || verifiedProposal.suggestedJobTitles.join(", "));
      setExperience(profile?.experience_level ?? verifiedProposal.experienceLevel ?? "");
      setLocation(profile?.preferred_location ?? "");
      setSearchMode(profile?.search_mode ?? "both");
      setStep("review");
    } catch (cause) {
      const cancelled = controller.signal.aborted || (cause instanceof DOMException && cause.name === "AbortError");
      setError(cancelled
        ? "Résumé extraction was canceled. Nothing was saved; you can retry or continue manually."
        : messageFor(cause, "Profile extraction failed. You can continue manually."));
    } finally {
      parseInFlight.current = false;
      if (parseController.current === controller) parseController.current = null;
      setParsing(false);
    }
  }

  function cancelProposal() {
    parseController.current?.abort();
  }

  async function confirmProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fields || !proposal) return;
    setSaving(true);
    setError("");
    try {
      let resumeId = existingResumeId || null;
      if (!resumeId) {
        let objectPath = uploadPath;
        if (file && !objectPath) {
          objectPath = `${user.id}/${crypto.randomUUID()}.${file.name.split(".").pop()?.toLowerCase()}`;
          const extension = file.name.split(".").pop()?.toLowerCase();
          const contentType = extension === "pdf" ? "application/pdf" : extension === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "text/plain";
          const { error: uploadError } = await supabase.storage.from("resumes").upload(objectPath, file, { contentType, upsert: false });
          if (uploadError) throw uploadError;
          setUploadPath(objectPath);
        }
        const { data: created, error: resumeError } = await supabase.rpc("create_resume_version", {
          p_label: resumeName || "Original résumé",
          p_category: resumeCategory,
          p_resume_text: resumeText,
          p_previous_id: null,
          p_object_path: objectPath,
          p_original_filename: objectPath ? file?.name ?? resumes.find((item) => item.id === existingResumeId)?.original_filename ?? null : null,
        });
        let createdId = created?.id ?? null;
        if (resumeError) {
          if (!objectPath || resumeError.code !== "23505") throw resumeError;
          const { data: existing, error: lookupError } = await supabase.from("resumes")
            .select("id").eq("user_id", user.id).eq("object_path", objectPath).maybeSingle();
          if (lookupError || !existing) throw resumeError;
          createdId = existing.id;
        }
        if (!createdId) throw new Error("The résumé version was not confirmed by the database. Please retry; the original file remains available.");
        resumeId = createdId;
        setExistingResumeId(resumeId);
        setFile(null);
      }

      const { data: latestProfile, error: readError } = await supabase.from("candidate_profiles").select("*").eq("user_id", user.id).maybeSingle();
      if (readError) throw readError;
      if ((profile?.updated_at ?? null) !== (latestProfile?.updated_at ?? null)) {
        throw new Error("Your profile changed while you were reviewing this import. Reload the profile and review the résumé again before saving.");
      }
      const current = latestProfile;
      const append = (oldValue: Json | undefined, kind: RecordKind) => [
        ...jsonArray(oldValue),
        ...records.filter((item) => item.kind === kind && item.selected).map((item) => makeImportedRecord(item) as unknown as Json),
      ];
      const education = append(current?.education, "education");
      const employment = append(current?.employment, "employment");
      const certifications = append(current?.certifications, "certification");
      const projects = append(current?.projects, "project");
      const importCounts = {
        selected: {
          education: records.filter((item) => item.kind === "education" && item.selected).length,
          employment: records.filter((item) => item.kind === "employment" && item.selected).length,
          certifications: records.filter((item) => item.kind === "certification" && item.selected).length,
          projects: records.filter((item) => item.kind === "project" && item.selected).length,
        },
        existing: {
          education: jsonArray(current?.education).length,
          employment: jsonArray(current?.employment).length,
          certifications: jsonArray(current?.certifications).length,
          projects: jsonArray(current?.projects).length,
        },
        resulting: {
          education: education.length,
          employment: employment.length,
          certifications: certifications.length,
          projects: projects.length,
        },
      };
      if (import.meta.env.DEV) console.info("[resume-import] save counts", importCounts);
      const { error: profileError } = await supabase.from("candidate_profiles").upsert({
        user_id: user.id,
        ...fields,
        education: education as Json,
        employment: employment as Json,
        certifications: certifications as Json,
        projects: projects as Json,
        technical_skills: list(skills),
        preferred_titles: list(titles),
        experience_level: experience || null,
        preferred_location: location,
        search_mode: searchMode,
        minimum_salary: current?.minimum_salary ?? null,
        maximum_salary: current?.maximum_salary ?? null,
        salary_currency: current?.salary_currency ?? "USD",
        work_authorization: current?.work_authorization ?? "",
        max_commute_minutes: current?.max_commute_minutes ?? null,
      });
      if (profileError) throw profileError;
      if (import.meta.env.DEV) console.info("[resume-import] save complete counts", importCounts.resulting);
      setStep("complete");
      await refresh().catch(() => undefined);
    } catch (cause) {
      setError(messageFor(cause, "We could not save the profile. Your original résumé remains unchanged; review and try again."));
    } finally {
      setSaving(false);
    }
  }

  if (profileQuery.isPending || resumesQuery.isPending) return <LoadState loading />;
  if (profileQuery.error || resumesQuery.error) return <><PageHeading title="Start with your résumé" description="Your profile and résumé library must load before an import can be reviewed safely." /><LoadState error={profileQuery.error ?? resumesQuery.error} /></>;

  return <>
    <PageHeading title={step === "complete" ? "Your profile is ready" : "Start with your résumé"} description={step === "source" ? "Extract verified details from an original résumé, review every suggestion, and choose what to add to your profile." : step === "review" ? "Nothing is saved until you confirm. Existing profile details stay in place unless you explicitly edit them." : "Your résumé version and confirmed profile are saved."} />
    {error && <p role="alert" className="mb-4 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>}
    {step === "complete" ? <Panel title="Import complete"><div className="flex items-start gap-3"><UserRoundCheck className="mt-0.5 size-5 text-primary" /><p className="text-sm text-muted-foreground">Your original résumé version is preserved. Imported background details remain marked unverified until you confirm them in your profile.</p></div><Button className="mt-4" onClick={() => navigate("/")}>Open overview</Button></Panel>
      : step === "source" ? <div className="space-y-4">
        <Panel title="Choose a résumé">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">Upload a PDF, DOCX, or TXT. Extraction happens on this device.</p>
              <Field label="Original résumé"><Input ref={fileInput} type="file" accept=".pdf,.docx,.txt" disabled={extracting || parsing} onChange={(event) => { const picked = event.target.files?.[0]; if (picked) { setExistingResumeId(""); setFile(picked); setResumeName(picked.name.replace(/\.[^.]+$/, "")); void extract(picked); } }} /></Field>
              <Field label="Résumé name"><Input maxLength={120} value={resumeName} onChange={(event) => setResumeName(event.target.value)} placeholder="AI/ML Engineer résumé" /></Field>
              <Field label="Category"><Input list="onboarding-resume-categories" maxLength={80} value={resumeCategory} onChange={(event) => setResumeCategory(event.target.value)} /><datalist id="onboarding-resume-categories"><option value="AI/ML Engineer" /><option value="Software Engineer" /></datalist></Field>
            </div>
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">Or import a version already in your private résumé library.</p>
              <Field label="Saved résumé"><select className={selectClass} value={existingResumeId} onChange={(event) => void chooseExistingResume(event.target.value)}><option value="">Choose an existing résumé</option>{resumes.map((resume) => <option key={resume.id} value={resume.id}>{resume.label} · v{resume.version} · {resume.category}</option>)}</select></Field>
              <p className="text-xs leading-5 text-muted-foreground">A new upload is saved as a new immutable résumé version only after you confirm the profile review.</p>
            </div>
          </div>
        </Panel>
        {extracting && <div role="status" aria-live="polite" className="rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground"><p className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin text-primary" />{progress?.message ?? "Preparing extraction…"}</p>{progress?.total && <progress className="mt-2 h-2 w-full accent-primary" max={progress.total} value={progress.current ?? 0} aria-label="Résumé extraction progress" />}</div>}
        {extractionComplete && !extracting && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">Résumé text extracted successfully. Continue to profile suggestions, or open the text only if you want to review or edit it.</p>}
        <Panel title="Résumé text">
          <Button type="button" variant="ghost" size="sm" className="px-0 text-primary hover:bg-transparent hover:underline" aria-expanded={showTextEditor} aria-controls={showTextEditor ? "onboarding-resume-text-editor" : undefined} onClick={() => setShowTextEditor((shown) => !shown)}>
            {showTextEditor ? <ChevronUp className="mr-1 size-4" aria-hidden="true" /> : <ChevronDown className="mr-1 size-4" aria-hidden="true" />}
            View or edit extracted text
          </Button>
          {showTextEditor && <div id="onboarding-resume-text-editor" className="mt-2">
            <Field label="Searchable résumé text"><Textarea maxLength={20_000} rows={12} disabled={extracting || parsing} value={resumeText} placeholder="Paste verified résumé text here, or upload a document to extract it." onChange={(event) => { setResumeText(event.target.value); setSendConsent(false); }} /></Field>
            <p className="mt-2 text-xs text-muted-foreground">Scanned PDFs do not include selectable text and cannot be OCR’d here. Enter verified text if extraction is incomplete.</p>
          </div>}
          {extractionWarning && <div role="alert" className="mt-3 space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><p>{extractionWarning}</p><label className="flex items-start gap-2"><input type="checkbox" className="mt-1 accent-primary" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />I compared the text with the original and corrected missing details.</label></div>}
          <div className="mt-4 space-y-3 rounded-lg border border-border bg-muted/30 p-3"><p className="text-sm font-medium">Optional AI profile suggestions</p>{configuredResumeAIProvider === "ollama" ? <><p className="text-xs leading-5 text-muted-foreground">If you choose “Extract profile details,” résumé text is processed by Ollama running locally on this device. It is not sent to an AI provider over the internet. You can decline and continue with manual profile entry.</p><label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-primary" checked={sendConsent} onChange={(event) => setSendConsent(event.target.checked)} />I consent to processing this résumé text with Ollama running locally on this device.</label></> : <><p className="text-xs leading-5 text-muted-foreground">If you choose “Extract profile details,” résumé text is sent by our authenticated server to Anthropic for AI processing. You can decline and continue with manual profile entry.</p><label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-primary" checked={sendConsent} onChange={(event) => setSendConsent(event.target.checked)} />I consent to sending this résumé text to Anthropic to prepare profile suggestions.</label></>}</div>
          <div className="mt-4 flex flex-wrap gap-2"><Button type="button" disabled={!resumeText.trim() || !sendConsent || extracting || parsing || Boolean(extractionWarning && !acknowledged)} onClick={() => { void createProposal(); }}>{parsing ? <><LoaderCircle className="mr-2 size-4 animate-spin" />Preparing profile…</> : <><Sparkles className="mr-2 size-4" />Extract profile details</>}</Button><Button type="button" variant="outline" onClick={() => navigate("/profile")}>Continue with manual profile</Button><Button type="button" variant="ghost" onClick={() => navigate("/")}>Skip for now</Button></div>
          {parsing && localOllamaEnabled && <div role="status" aria-live="polite" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-3 text-sm"><p className="text-muted-foreground">Local AI extraction may take several minutes. Elapsed: {String(Math.floor(parsingElapsedMs / 60_000)).padStart(2, "0")}:{String(Math.floor(parsingElapsedMs / 1_000) % 60).padStart(2, "0")}.</p><Button type="button" variant="outline" onClick={cancelProposal}>Cancel extraction</Button></div>}
        </Panel>
      </div>
      : fields && proposal ? <form onSubmit={confirmProfile} className="space-y-4">
        {proposalWarning && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{proposalWarning}</p>}
        {contactConflict && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{contactConflict}</p>}
        <Panel title="Contact details"><div className="grid gap-3 sm:grid-cols-2">
          {(["full_name", "contact_email", "phone", "portfolio_url", "github_url", "linkedin_url"] as const).map((key) => {
            const labels = { full_name: "Full name", contact_email: "Contact email", phone: "Phone", portfolio_url: "Portfolio URL", github_url: "GitHub URL", linkedin_url: "LinkedIn URL" };
            const proposedKey = { full_name: "fullName", contact_email: "contactEmail", phone: "phone", portfolio_url: "portfolioUrl", github_url: "githubUrl", linkedin_url: "linkedinUrl" } as const;
            const proposedValue = proposal[proposedKey[key]];
            const existingValue = profile?.[key] ?? "";
            const conflicting = Boolean(existingValue && proposedValue && existingValue !== proposedValue);
            return <Field key={key} label={labels[key]}>
              <Input value={fields[key]} type={key === "contact_email" ? "email" : key.endsWith("_url") ? "url" : "text"} maxLength={500} onChange={(event) => setFields((old) => old ? { ...old, [key]: event.target.value } : old)} />
              <p className="mt-1 text-xs text-muted-foreground">{existingValue ? "Existing profile information" : proposedValue ? "New résumé suggestion" : "No verified résumé suggestion"}</p>
              {conflicting && <button type="button" className="mt-1 text-left text-xs font-medium text-primary underline" onClick={() => setFields((old) => old ? { ...old, [key]: proposedValue } : old)}>Current profile: {existingValue}. Use résumé value: {proposedValue}</button>}
            </Field>;
          })}
        </div></Panel>
        <Panel title="Education, experience, certifications, and projects"><p className="text-xs text-muted-foreground">Existing profile records remain unchanged. New résumé suggestions are unverified until you review them; each includes a source excerpt. Experience category does not imply compensation.</p>
          {records.length ? <div className="space-y-3">{records.map((item) => <fieldset key={item.id} className="space-y-3 rounded-lg border border-border p-3"><legend className="px-1 text-xs font-semibold capitalize text-muted-foreground">{item.kind === "employment" ? "Experience" : item.kind} · {item.conflict ? "Existing profile match" : "New résumé suggestion"}</legend>{item.conflict && <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-950">A similar item already exists in your profile. This résumé suggestion will be added separately and is not selected by default.</p>}<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={item.selected} onChange={(event) => setRecords((old) => old.map((record) => record.id === item.id ? { ...record, selected: event.target.checked } : record))} />Include this new suggestion</label><div className="grid gap-3 sm:grid-cols-2">{recordKeys[item.kind].map(({ key, label }) => { const options = reviewOptions(item.kind, key); return <Field key={key} label={label}>{options ? <select className={selectClass} value={item.values[key] ?? "unknown"} onChange={(event) => setRecords((old) => old.map((record) => record.id === item.id ? { ...record, values: { ...record.values, [key]: event.target.value } } : record))}>{options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select> : <Input value={item.values[key] ?? ""} maxLength={key === "summary" || key === "description" ? 800 : 300} type={key === "url" ? "url" : "text"} onChange={(event) => setRecords((old) => old.map((record) => record.id === item.id ? { ...record, values: { ...record.values, [key]: event.target.value } } : record))} />}</Field>; })}</div><p className="border-l-2 border-sky-300 pl-2 text-xs text-muted-foreground">Source: “{item.evidence}”</p></fieldset>)}</div> : <EmptyState>No verified records were extracted. Check the source-section message, then add any missing details manually.</EmptyState>}
        </Panel>
        <Panel title="Skills and job preferences"><div className="grid gap-3 sm:grid-cols-2"><Field label="Technical skills (comma-separated)"><Textarea rows={3} maxLength={3000} value={skills} onChange={(event) => setSkills(event.target.value)} /></Field><Field label="Job titles to search for (comma-separated)"><Textarea rows={3} maxLength={1000} value={titles} onChange={(event) => setTitles(event.target.value)} /></Field><Field label="Experience level"><select className={selectClass} value={experience} onChange={(event) => setExperience(event.target.value as typeof experience)}><option value="">Unspecified</option><option value="entry">Entry</option><option value="mid">Mid-level</option><option value="senior">Senior</option></select></Field><Field label="Preferred location"><Input value={location} maxLength={180} onChange={(event) => setLocation(event.target.value)} placeholder="City, state, or remote" /></Field><Field label="Workplace preference"><select className={selectClass} value={searchMode} onChange={(event) => setSearchMode(event.target.value as Profile["search_mode"])}><option value="both">Remote and nearby</option><option value="remote">Remote only</option><option value="nearby">Nearby only</option></select></Field></div><p className="mt-2 text-xs text-muted-foreground">Suggested job titles and experience level are editable suggestions, not verified qualifications. Location and work preferences are yours to provide.</p></Panel>
        <label className="flex items-start gap-2 rounded-lg border border-border bg-card p-3 text-sm"><input required type="checkbox" className="mt-1 accent-primary" checked={reviewConfirmed} onChange={(event) => setReviewConfirmed(event.target.checked)} />I reviewed these details. Save the selected profile information and résumé version.</label>
        <div className="flex flex-wrap gap-2"><Button type="submit" disabled={saving || !reviewConfirmed}>{saving ? "Saving…" : "Confirm and save profile"}</Button><Button type="button" variant="outline" onClick={() => setStep("source")}>Back</Button></div>
      </form> : null}
  </>;
}
