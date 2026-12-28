import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Archive, ChevronDown, ChevronUp, Download as DownloadIcon, Eye, FileText, History, LoaderCircle, Pencil, Star, Trash2, Upload } from "lucide-react";
import { Link } from "react-router-dom";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { extractResumeText, type ExtractionProgress, MAX_RESUME_FILE_SIZE, MAX_RESUME_TEXT_LENGTH } from "@/lib/resume-extraction";
import { isRecord } from "@/lib/function-responses";
import { clearResumeProposalCache } from "./resume-proposal-cache";
import { messageFor, useAccount, useAllResumes, useRefreshWorkspace } from "./data";
import { EmptyState, Field, LoadState, PageHeading, Panel } from "./presentation";

const fileTypes = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
};
const fileLimit = MAX_RESUME_FILE_SIZE;
const textLimit = MAX_RESUME_TEXT_LENGTH;
const libraryActionClass = "min-h-12 w-full justify-center rounded-md border border-[#BDD3E8] bg-[#EAF3FC] px-2 text-base text-[#234B70] transition-colors hover:border-[#A9C7E2] hover:bg-[#DCEBFA] hover:text-[#173B5C] focus-visible:ring-2 focus-visible:ring-[#234B70] focus-visible:ring-offset-2";
const libraryDeleteClass = "min-h-12 w-full justify-center rounded-md border border-[#F2C6C6] bg-[#FFF0F0] px-2 text-base text-[#A73333] transition-colors hover:border-[#E8AFAF] hover:bg-[#FCE2E2] hover:text-[#8F2525] focus-visible:ring-2 focus-visible:ring-[#A73333] focus-visible:ring-offset-2";
type Resume = Tables<"resumes">;

export default function ResumesPage() {
  const user = useAccount();
  const resumes = useAllResumes();
  const refresh = useRefreshWorkspace();
  const { toast } = useToast();
  const [previous, setPrevious] = useState<Resume | null>(null);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploadPath, setUploadPath] = useState<string | null>(null);
  const [inputVersion, setInputVersion] = useState(0);
  const latestFileChoice = useRef(0);
  const extractionController = useRef<AbortController | null>(null);
  const [reading, setReading] = useState(false);
  const [extractionProgress, setExtractionProgress] = useState<ExtractionProgress | null>(null);
  const [extractionError, setExtractionError] = useState("");
  const [extractionWarning, setExtractionWarning] = useState("");
  const [reviewAcknowledged, setReviewAcknowledged] = useState(false);
  const [extractionComplete, setExtractionComplete] = useState(false);
  const [showTextEditor, setShowTextEditor] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveProgress, setSaveProgress] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Resume | null>(null);
  const [editName, setEditName] = useState("");
  const [editCategory, setEditCategory] = useState("");
  const [confirmAction, setConfirmAction] = useState<{ kind: "archive" | "delete"; resume: Resume } | null>(null);
  const [previewResume, setPreviewResume] = useState<Resume | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);

  const families = useMemo(() => {
    const grouped = new Map<string, Resume[]>();
    for (const resume of resumes.data ?? []) grouped.set(resume.series_id, [...(grouped.get(resume.series_id) ?? []), resume]);
    return [...grouped.entries()].map(([seriesId, versions]) => {
      const ordered = [...versions].sort((a, b) => b.version - a.version);
      const latestActive = ordered.find((resume) => !resume.archived_at && !resume.deletion_pending_at) ?? null;
      return { seriesId, versions: ordered, latest: latestActive ?? ordered[0]!, archived: !latestActive };
    }).sort((a, b) => b.latest.created_at.localeCompare(a.latest.created_at));
  }, [resumes.data]);
  const editingFamily = editing ? families.find((family) => family.seriesId === editing.series_id) : undefined;

  useEffect(() => () => extractionController.current?.abort(), []);

  function chooseVersion(resume: Resume | null) {
    latestFileChoice.current += 1;
    extractionController.current?.abort();
    extractionController.current = null;
    setReading(false);
    setPrevious(resume);
    setName(resume?.label ?? "");
    setCategory(resume?.category ?? "");
    setText(resume?.resume_text ?? "");
    setFile(null);
    setUploadPath(null);
    setExtractionProgress(null);
    setExtractionError("");
    setExtractionWarning("");
    setReviewAcknowledged(false);
    setExtractionComplete(false);
    setShowTextEditor(false);
    setSaveProgress("");
    setInputVersion((version) => version + 1);
  }

  async function chooseFile(picked: File | undefined) {
    extractionController.current?.abort();
    const choice = ++latestFileChoice.current;
    setReading(false);
    setFile(null);
    setUploadPath(null);
    setText("");
    setExtractionProgress(null);
    setExtractionError("");
    setExtractionWarning("");
    setReviewAcknowledged(false);
    setExtractionComplete(false);
    setShowTextEditor(false);
    if (!picked) return;
    const extension = picked.name.split(".").pop()?.toLowerCase();
    if (!extension || !(extension in fileTypes) || !picked.size || picked.size > fileLimit || picked.name.length > 255) {
      setExtractionError("Choose a non-empty PDF, DOCX, or TXT résumé that is 8 MB or smaller.");
      setInputVersion((version) => version + 1);
      return;
    }
    setFile(picked);
    const controller = new AbortController();
    extractionController.current = controller;
    setReading(true);
    try {
      const result = await extractResumeText(picked, (progress) => {
        if (choice === latestFileChoice.current) setExtractionProgress(progress);
      }, controller.signal);
      if (choice !== latestFileChoice.current) return;
      setText(result.text);
      setExtractionWarning(result.warning ?? "");
      setReviewAcknowledged(false);
      setExtractionComplete(true);
      setShowTextEditor(Boolean(result.warning));
    } catch (error) {
      if (choice !== latestFileChoice.current) return;
      setExtractionError(messageFor(error, "Text extraction failed. Enter and review the résumé text manually."));
      setShowTextEditor(true);
      setInputVersion((version) => version + 1);
    } finally {
      if (choice === latestFileChoice.current) {
        setReading(false);
        extractionController.current = null;
      }
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reading || !name.trim() || !category.trim() || !text.trim() || text.length > textLimit || (extractionWarning && !reviewAcknowledged)) return;

    setBusy(true);
    try {
      let path = uploadPath;
      if (file && !path) {
        setSaveProgress("Uploading the original résumé securely…");
        const extension = file.name.split(".").pop()?.toLowerCase() as keyof typeof fileTypes;
        path = `${user.id}/${crypto.randomUUID()}.${extension}`;
        const { error } = await supabase.storage.from("resumes").upload(path, file, {
          contentType: fileTypes[extension], upsert: false,
        });
        if (error) throw error;
        setUploadPath(path);
      }

      setSaveProgress(previous ? "Saving your updated résumé version…" : "Saving your résumé…");
      const { error } = await supabase.rpc("create_resume_version", {
        p_label: name, p_category: category, p_resume_text: text,
        p_previous_id: previous?.id ?? null, p_object_path: path, p_original_filename: file?.name ?? null,
      });
      if (error) {
        // A retried request can find the version by its unique immutable file path.
        if (!path || error.code !== "23505") throw error;
        const existing = await supabase.from("resumes").select("id").eq("user_id", user.id).eq("object_path", path).maybeSingle();
        if (existing.error || !existing.data) throw error;
      }
      await refresh();
      const wasUpdate = Boolean(previous);
      chooseVersion(null);
      setFormOpen(false);
      toast({ title: wasUpdate ? "Updated résumé saved" : "Résumé saved", description: wasUpdate ? "Your previous version and application history remain unchanged." : "Your original upload is preserved as an immutable version." });
    } catch (error) {
      toast({ variant: "destructive", title: "Could not save résumé", description: messageFor(error, "Try again.") });
    } finally {
      setBusy(false);
      setSaveProgress("");
    }
  }

  async function download(resume: Resume) {
    if (!resume.object_path || !resume.original_filename) return;
    try {
      const { data, error } = await supabase.storage.from("resumes").download(resume.object_path);
      if (error) throw error;
      const { default: saveAs } = await import("file-saver");
      saveAs(data, resume.original_filename);
    } catch (error) {
      toast({ variant: "destructive", title: "Could not download original", description: messageFor(error, "Try again.") });
    }
  }

  async function preview(resume: Resume) {
    setPreviewResume(resume);
    setPreviewUrl("");
    const isPdf = resume.original_filename?.toLocaleLowerCase().endsWith(".pdf") === true;
    if (!resume.object_path || !isPdf) return;
    setPreviewLoading(true);
    try {
      const { data, error } = await supabase.storage.from("resumes").createSignedUrl(resume.object_path, 300);
      if (error) throw error;
      setPreviewUrl(data.signedUrl);
    } catch (error) {
      toast({ variant: "destructive", title: "Could not preview original", description: messageFor(error, "Use Download original to open the private file.") });
    } finally {
      setPreviewLoading(false);
    }
  }

  function beginEdit(resume: Resume) {
    setEditing(resume);
    setEditName(resume.label);
    setEditCategory(resume.category);
  }

  async function saveMetadata(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !editName.trim() || !editCategory.trim()) return;
    setBusy(true);
    try {
      const { error } = await supabase.rpc("update_resume_family_metadata", {
        p_resume_id: editing.id, p_label: editName.trim(), p_category: editCategory.trim(),
      });
      if (error) throw error;
      await refresh();
      setEditing(null);
      toast({ title: "Résumé details updated", description: "The original files and version history are unchanged." });
    } catch (error) {
      toast({ variant: "destructive", title: "Could not update résumé details", description: messageFor(error, "Try again.") });
    } finally {
      setBusy(false);
    }
  }

  async function setDefault(resume: Resume) {
    setBusy(true);
    try {
      const { error } = await supabase.rpc("set_default_resume", { p_resume_id: resume.id });
      if (error) throw error;
      await refresh();
      setEditing((current) => current?.id === resume.id ? { ...current, is_default: true } : current);
      toast({ title: "Default résumé updated", description: "New job searches will start with this version." });
    } catch (error) {
      toast({ variant: "destructive", title: "Could not set default résumé", description: messageFor(error, "Try again.") });
    } finally {
      setBusy(false);
    }
  }

  async function removeExistingOriginals(paths: string[]) {
    const storage = supabase.storage.from("resumes");
    const existing: string[] = [];
    for (const path of paths) {
      const separator = path.lastIndexOf("/");
      const folder = separator < 0 ? "" : path.slice(0, separator);
      const filename = separator < 0 ? path : path.slice(separator + 1);
      const { data, error } = await storage.list(folder, { search: filename, limit: 100 });
      if (error) throw error;
      if (data?.some((item) => item.name === filename)) existing.push(path);
    }
    if (existing.length) {
      const { error } = await storage.remove(existing);
      if (error) throw error;
    }
  }

  async function archiveFamily(resume: Resume) {
    setBusy(true);
    try {
      const { error } = await supabase.rpc("archive_resume_family", { p_resume_id: resume.id });
      if (error) throw error;
      await refresh();
      setEditing(null);
      toast({ title: "Résumé archived", description: "Its versions and any linked applications or history remain preserved." });
    } catch (error) {
      toast({ variant: "destructive", title: "Could not archive résumé", description: messageFor(error, "Try again.") });
    } finally {
      setBusy(false);
      setConfirmAction(null);
    }
  }

  async function removeFamily(resume: Resume) {
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc("begin_resume_family_delete", { p_resume_id: resume.id });
      if (error) throw error;
      if (!isRecord(data)) throw new Error("Résumé deletion response was invalid.");
      if (data.action === "archived") {
        await refresh();
        toast({ title: "Résumé archived instead of deleted", description: "Applications, saved match assessments, or agent history refer to this version. Those records were preserved." });
        return;
      }
      if (data.action !== "delete" || !Array.isArray(data.files)) throw new Error("Résumé deletion response was invalid.");
      const paths = data.files.flatMap((item) => isRecord(item) && typeof item.object_path === "string" ? [item.object_path] : []);
      await removeExistingOriginals(paths);
      const { data: finalized, error: finalError } = await supabase.rpc("finalize_resume_family_delete", { p_resume_id: resume.id });
      if (finalError) throw finalError;
      if (finalized !== true) throw new Error("The database did not confirm résumé deletion.");
      clearResumeProposalCache(user.id);
      if (previous?.series_id === resume.series_id) chooseVersion(null);
      await refresh();
      toast({ title: "Résumé permanently deleted", description: "Only unreferenced résumé versions and their private originals were removed. Candidate profile details were left unchanged." });
    } catch (error) {
      await refresh();
      toast({ variant: "destructive", title: "Could not finish résumé deletion", description: `${messageFor(error, "Try again.")} The résumé remains archived and can be retried from its history.` });
    } finally {
      setBusy(false);
      setConfirmAction(null);
    }
  }

  return (
    <>
      <PageHeading title="Résumés" description="Upload, update and manage your résumés in one place." />
      <div className="mb-3 flex justify-end"><Button type="button" onClick={() => { chooseVersion(null); setFormOpen(true); }}><Upload className="mr-2 size-4" />Upload résumé</Button></div>
      <Panel title="Your résumés">
        <LoadState loading={resumes.isPending} error={resumes.error} />
        {!resumes.isPending && !resumes.error && !families.length && <EmptyState>Upload a résumé to create your first family. Each updated upload creates a new, preserved version.</EmptyState>}
        <div className="divide-y divide-border">
          {families.map((family) => {
            const latest = family.latest;
            return <article key={family.seriesId} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 lg:flex-row lg:items-center lg:justify-between">
              <div className="min-w-0">
                <h3 className="break-words font-semibold text-foreground">{latest.label}</h3>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  v{latest.version} · Updated {new Date(latest.created_at).toLocaleDateString()}
                  {latest.category.trim().toLocaleLowerCase() !== latest.label.trim().toLocaleLowerCase() && ` · ${latest.category}`}
                  {family.archived ? " · Archived" : latest.is_default ? " · Default résumé" : ""}
                </p>
                {family.archived && <p className="mt-0.5 text-xs text-muted-foreground">Unavailable for new searches and applications</p>}
              </div>
              <div className="grid w-full grid-cols-3 gap-2 lg:w-[19rem] lg:shrink-0">
                <Button type="button" variant="outline" size="sm" className={libraryActionClass} disabled={busy} onClick={() => void preview(latest)}><Eye className="mr-2 size-5" />View</Button>
                <Button type="button" variant="outline" size="sm" className={libraryActionClass} disabled={busy} onClick={() => beginEdit(latest)}><Pencil className="mr-2 size-5" />Edit</Button>
                <Button type="button" variant="outline" size="sm" className={libraryDeleteClass} disabled={busy} onClick={() => setConfirmAction({ kind: "delete", resume: latest })}><Trash2 className="mr-2 size-5" />Delete</Button>
              </div>
            </article>;
          })}
        </div>
      </Panel>

      <Dialog open={formOpen} onOpenChange={(open) => {
        if (open) setFormOpen(true);
        else if (!busy) { chooseVersion(null); setFormOpen(false); }
      }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{previous ? "Upload updated résumé" : "Upload résumé"}</DialogTitle>
            <DialogDescription>{previous ? `Add a new version of ${previous.label}. The existing résumé and linked application history will be preserved.` : "Add a résumé to your private library. You can review extracted text before saving."}</DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={save}>
            {!previous && <>
              <Field label="Name"><Input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></Field>
              <Field label="Category">
                <Input list="resume-categories" required maxLength={80} value={category} onChange={(event) => setCategory(event.target.value)} />
              </Field>
              <datalist id="resume-categories"><option value="AI/ML Engineer" /><option value="Software Engineer" /></datalist>
            </>}
            {previous && <p className="rounded-md bg-muted/50 px-3 py-2 text-sm text-muted-foreground">{name} · {category} · current version {previous.version}</p>}
            <Field label="Choose a résumé file">
              <Input key={inputVersion} disabled={busy || reading} type="file" accept=".pdf,.docx,.txt"
                onChange={(event) => { void chooseFile(event.target.files?.[0]); }} />
            </Field>
            {file && <p className="break-all text-sm text-muted-foreground">Selected file: <span className="font-medium text-foreground">{file.name}</span></p>}
            {reading && <div role="status" aria-live="polite" className="space-y-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">
              <p className="flex items-center gap-2"><LoaderCircle className="size-4 shrink-0 animate-spin text-primary" aria-hidden="true" />{extractionProgress?.message ?? "Preparing résumé text extraction…"}</p>
              {extractionProgress?.total && <progress aria-label="PDF text extraction progress" className="h-2 w-full accent-primary" max={extractionProgress.total} value={extractionProgress.current ?? 0} />}
            </div>}
            {extractionComplete && !reading && <p role="status" className="text-sm text-emerald-700">Résumé text extracted successfully. You can save this upload or review the extracted text below.</p>}
            {extractionWarning && <div role="alert" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-950">
              <p>{extractionWarning}</p>
              <label className="flex items-start gap-2 font-medium"><input type="checkbox" className="mt-1 accent-primary" checked={reviewAcknowledged} onChange={(event) => setReviewAcknowledged(event.target.checked)} />I compared the extracted text with the original and added any missing information.</label>
            </div>}
            {extractionError && <p role="alert" className="rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">{extractionError} The original file is still selected; saving requires non-empty searchable text.</p>}
            <div>
              <Button type="button" variant="ghost" size="sm" className="min-h-11 px-0 text-primary hover:bg-transparent hover:underline" aria-expanded={showTextEditor} aria-controls={showTextEditor ? "resume-text-editor" : undefined} onClick={() => setShowTextEditor((shown) => !shown)}>
                {showTextEditor ? <ChevronUp className="mr-1 size-4" aria-hidden="true" /> : <ChevronDown className="mr-1 size-4" aria-hidden="true" />}
                View or edit extracted text
              </Button>
              {showTextEditor && <div id="resume-text-editor" className="mt-2 space-y-2">
                <Field label="Searchable text">
                  <Textarea maxLength={textLimit} disabled={reading || busy} value={text} rows={9} placeholder="Paste verified résumé text here, or upload a document to extract it." onChange={(event) => { setText(event.target.value); if (extractionWarning) setReviewAcknowledged(false); }} aria-describedby="resume-text-help" />
                </Field>
                <p id="resume-text-help" className="text-xs text-muted-foreground">Text is extracted on this device and is not sent to a document-processing service. Review it for accuracy before saving. Scanned PDFs need manually verified text because OCR is not included.</p>
              </div>}
            </div>
            {busy && saveProgress && <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{saveProgress}</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy || reading || !name.trim() || !category.trim() || !text.trim() || text.length > MAX_RESUME_TEXT_LENGTH || Boolean(previous && !file && text === previous.resume_text) || Boolean(extractionWarning && !reviewAcknowledged)}>{busy ? "Saving…" : previous ? "Save updated résumé" : "Save résumé"}</Button>
              <Button type="button" variant="outline" disabled={busy} onClick={() => { chooseVersion(null); setFormOpen(false); }}>Cancel</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Sheet open={Boolean(editing)} onOpenChange={(open) => { if (!open) setEditing(null); }}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {editing && <>
            <SheetHeader className="pr-8">
              <SheetTitle>Edit résumé</SheetTitle>
              <SheetDescription>Manage this résumé family and its immutable versions. Original files and searchable text are never overwritten.</SheetDescription>
            </SheetHeader>
            <div className="mt-6 space-y-6">
              <form onSubmit={saveMetadata} className="space-y-3">
                <Field label="Résumé name"><Input required maxLength={120} value={editName} disabled={Boolean(editing.archived_at || editing.deletion_pending_at)} onChange={(event) => setEditName(event.target.value)} /></Field>
                <Field label="Category"><Input required maxLength={80} list="edit-resume-categories" value={editCategory} disabled={Boolean(editing.archived_at || editing.deletion_pending_at)} onChange={(event) => setEditCategory(event.target.value)} /><datalist id="edit-resume-categories"><option value="AI/ML Engineer" /><option value="Software Engineer" /></datalist></Field>
                <Button type="submit" size="sm" disabled={busy || Boolean(editing.archived_at || editing.deletion_pending_at) || !editName.trim() || !editCategory.trim()}>{busy ? "Saving…" : "Save name and category"}</Button>
              </form>

              <section className="space-y-2 border-t border-border pt-4">
                <h3 className="text-sm font-semibold">Default selection</h3>
                <p className="text-sm text-muted-foreground">{editing.is_default ? "This version is the default for new job searches." : "Choose this active version as the default for new job searches."}</p>
                {!editing.is_default && !editing.archived_at && !editing.deletion_pending_at && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void setDefault(editing)}><Star className="mr-1.5 size-4" />Set as default</Button>}
              </section>

              {!editing.archived_at && !editing.deletion_pending_at && <section className="space-y-2 border-t border-border pt-4">
                <h3 className="text-sm font-semibold">Candidate profile</h3>
                <p className="text-sm text-muted-foreground">Review extracted details before adding anything to your confirmed profile.</p>
                <Button asChild type="button" size="sm" variant="outline"><Link to={`/onboarding?resumeId=${encodeURIComponent(editing.id)}`}><FileText className="mr-1.5 size-4" />Import details into profile</Link></Button>
              </section>}

              {!editing.archived_at && !editing.deletion_pending_at && <section className="space-y-2 border-t border-border pt-4">
                <h3 className="text-sm font-semibold">Résumé version</h3>
                <p className="text-sm text-muted-foreground">Upload an updated document as a new immutable version. This original and its history stay unchanged.</p>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { chooseVersion(editing); setFormOpen(true); setEditing(null); }}><Upload className="mr-1.5 size-4" />Upload updated résumé</Button>
              </section>}

              <section className="space-y-2 border-t border-border pt-4">
                <h3 className="text-sm font-semibold">Version history</h3>
                <ol className="divide-y divide-border rounded-md border border-border">
                  {editingFamily?.versions.map((version) => <li key={version.id} className="space-y-2 p-3">
                    <div className="min-w-0"><p className="break-words text-sm font-medium">v{version.version} · {version.label}{version.is_default ? " · Default" : ""}</p><p className="text-xs text-muted-foreground">{version.category} · {new Date(version.created_at).toLocaleString()} · {version.archived_at ? "Archived" : "Active"}{version.deletion_pending_at ? " · deletion can be retried" : ""}</p></div>
                    <Button type="button" variant="ghost" size="sm" className="min-h-11" disabled={busy} onClick={() => void preview(version)}>View version</Button>
                  </li>)}
                </ol>
                {editing.resume_text && <details className="rounded-md border border-border p-3 text-sm"><summary className="min-h-10 cursor-pointer font-medium text-primary">View searchable text</summary><p className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words text-xs">{editing.resume_text}</p></details>}
              </section>

              <section className="space-y-2 border-t border-border pt-4">
                <h3 className="text-sm font-semibold">Archive options</h3>
                {editing.archived_at ? <p className="text-sm text-muted-foreground">This family is archived and stays available to historical applications. It is excluded from new searches and application selections.</p> : <>
                  <p className="text-sm text-muted-foreground">Archive hides every version from new searches and applications while preserving linked history and profile information.</p>
                  <Button type="button" variant="outline" size="sm" disabled={busy || Boolean(editing.deletion_pending_at)} onClick={() => setConfirmAction({ kind: "archive", resume: editing })}><Archive className="mr-1.5 size-4" />Archive family</Button>
                </>}
                {editing.deletion_pending_at && <p className="text-sm text-muted-foreground">Deletion is pending. Use Delete in the résumé list to retry the safe cleanup.</p>}
              </section>
            </div>
          </>}
        </SheetContent>
      </Sheet>

      <Dialog open={Boolean(previewResume)} onOpenChange={(open) => { if (!open) { setPreviewResume(null); setPreviewUrl(""); } }}>
        <DialogContent className="max-w-4xl"><DialogHeader><DialogTitle>{previewResume?.label} · v{previewResume?.version}</DialogTitle><DialogDescription>{previewUrl ? "Private original PDF preview. The saved version remains unchanged." : "Text preview of searchable résumé content; download the original to review its document formatting."}</DialogDescription></DialogHeader>
          {previewLoading ? <p role="status" className="text-sm text-muted-foreground">Preparing secure preview…</p> : previewUrl ? <iframe title={`Preview ${previewResume?.label ?? "résumé"}`} src={previewUrl} className="h-[70dvh] w-full rounded-md border" /> : <p className="max-h-[70dvh] overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/30 p-3 text-sm">{previewResume?.resume_text || "A text preview is unavailable for this file. Download the original to view it."}</p>}
          {previewResume?.object_path && <Button type="button" variant="outline" className="w-fit" onClick={() => void download(previewResume)}><DownloadIcon className="mr-1.5 size-4" />Download original</Button>}
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(confirmAction)} onOpenChange={(open) => { if (!open && !busy) setConfirmAction(null); }}>
        <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{confirmAction?.kind === "archive" ? "Archive this résumé family?" : "Delete this résumé family?"}</AlertDialogTitle><AlertDialogDescription>{confirmAction?.kind === "archive" ? "All versions will be hidden from new searches and application résumé choices. Existing applications and confirmed profile information will be kept." : "Unreferenced versions and their private original files can be deleted permanently. If any version is referenced by a saved match, application, approval, or agent history, the family will be archived instead so that history remains intact. Candidate profile information will never be deleted."}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel><AlertDialogAction disabled={busy} onClick={(event) => { event.preventDefault(); if (confirmAction) void (confirmAction.kind === "archive" ? archiveFamily(confirmAction.resume) : removeFamily(confirmAction.resume)); }}>{busy ? "Working…" : confirmAction?.kind === "archive" ? "Archive résumé" : "Confirm deletion"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
      </AlertDialog>
    </>
  );
}
