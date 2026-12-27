import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Archive, ChevronDown, ChevronUp, Eye, FileText, History, LoaderCircle, Pencil, Star, Trash2, Upload } from "lucide-react";
import { Link } from "react-router-dom";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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
        const extension = file.name.split(".").pop()?.toLowerCase() as keyof typeof fileTypes;
        path = `${user.id}/${crypto.randomUUID()}.${extension}`;
        const { error } = await supabase.storage.from("resumes").upload(path, file, {
          contentType: fileTypes[extension], upsert: false,
        });
        if (error) throw error;
        setUploadPath(path);
      }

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
      chooseVersion(null);
      setFormOpen(false);
      toast({ title: "Original résumé version saved" });
    } catch (error) {
      toast({ variant: "destructive", title: "Could not save résumé", description: messageFor(error, "Try again.") });
    } finally {
      setBusy(false);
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
      <PageHeading title="Résumés" description="Manage private résumé families and immutable versions. Application drafts remain attached to their existing application records." />
      <div className="mb-3 flex justify-end"><Button type="button" onClick={() => { chooseVersion(null); setFormOpen(true); }}><Upload className="mr-2 size-4" />Upload résumé</Button></div>
      <Panel title="Your résumés">
        <LoadState loading={resumes.isPending} error={resumes.error} />
        {!resumes.isPending && !resumes.error && !families.length && <EmptyState>Upload a résumé to create your first family. Each updated upload creates a new, preserved version.</EmptyState>}
        <div className="space-y-3">
          {families.map((family) => {
            const latest = family.latest;
            return <article key={family.seriesId} className="space-y-3 rounded-xl border border-border p-3.5 sm:p-4">
              <header className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="break-words text-base font-semibold">{latest.label}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{latest.category} · {family.archived ? "Archived · unavailable for new searches and applications" : `Latest active version ${latest.version}`} · Updated {new Date(latest.created_at).toLocaleDateString()}</p>
                  {latest.is_default && !family.archived && <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary"><Star className="size-3.5 fill-current" />Default résumé</p>}
                </div>
                <span className="shrink-0 rounded-full border px-2.5 py-1 text-xs text-muted-foreground">{family.versions.length} version{family.versions.length === 1 ? "" : "s"}</span>
              </header>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void preview(latest)}><Eye className="mr-1.5 size-4" />Preview résumé</Button>
                {latest.object_path && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void download(latest)}><FileText className="mr-1.5 size-4" />Download original</Button>}
                {!family.archived && <>
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => beginEdit(latest)}><Pencil className="mr-1.5 size-4" />Rename / category</Button>
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { chooseVersion(latest); setFormOpen(true); }}><Upload className="mr-1.5 size-4" />Upload updated version</Button>
                  {!latest.is_default && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void setDefault(latest)}><Star className="mr-1.5 size-4" />Set as default</Button>}
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setConfirmAction({ kind: "archive", resume: latest })}><Archive className="mr-1.5 size-4" />Archive</Button>
                  <Button asChild variant="outline" size="sm"><Link to={`/onboarding?resumeId=${encodeURIComponent(latest.id)}`}><FileText className="mr-1.5 size-4" />Import details into profile</Link></Button>
                </>}
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setConfirmAction({ kind: "delete", resume: latest })}><Trash2 className="mr-1.5 size-4" />Delete résumé</Button>
              </div>
              <details className="border-t border-border pt-2 text-sm">
                <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-medium text-primary"><History className="size-4" />View version history</summary>
                <ol className="space-y-2 pl-1">
                  {family.versions.map((version) => <li key={version.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 p-2.5">
                    <div className="min-w-0"><p className="break-words font-medium">v{version.version} · {version.label} {version.is_default && <span className="text-primary">· Default</span>}</p><p className="text-xs text-muted-foreground">{version.category} · {new Date(version.created_at).toLocaleString()} {version.archived_at ? "· archived" : "· active"}{version.deletion_pending_at ? " · deletion can be retried" : ""}</p></div>
                    <div className="flex flex-wrap gap-1.5"><Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void preview(version)}>Preview</Button>{version.object_path && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void download(version)}>Download</Button>}{!version.archived_at && !version.deletion_pending_at && <><Button type="button" variant="ghost" size="sm" disabled={busy || version.is_default} onClick={() => void setDefault(version)}>{version.is_default ? "Default résumé" : "Set as default"}</Button><Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { chooseVersion(version); setFormOpen(true); }}>Upload next version</Button></>}</div>
                  </li>)}
                </ol>
                {latest.resume_text && <details className="mt-2 rounded-lg border p-2.5"><summary className="min-h-11 cursor-pointer text-primary">View latest searchable text</summary><p className="max-h-56 overflow-auto whitespace-pre-wrap break-words text-xs">{latest.resume_text}</p></details>}
              </details>
            </article>;
          })}
        </div>
      </Panel>

      {formOpen && <div className="mt-4">
        <Panel title={previous ? `Upload a new version of ${previous.label}` : "Upload résumé"}>
          <form className="space-y-4" onSubmit={save}>
            <Field label="Name"><Input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></Field>
            <Field label="Category">
              <Input list="resume-categories" required maxLength={80} value={category} onChange={(event) => setCategory(event.target.value)} />
            </Field>
            <datalist id="resume-categories"><option value="AI/ML Engineer" /><option value="Software Engineer" /></datalist>
            <Field label="Original file (optional)">
              <Input key={inputVersion} disabled={busy} type="file" accept=".pdf,.docx,.txt"
                onChange={(event) => { void chooseFile(event.target.files?.[0]); }} />
            </Field>
            {reading && <div role="status" aria-live="polite" className="space-y-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">
              <p className="flex items-center gap-2"><LoaderCircle className="size-4 shrink-0 animate-spin text-primary" aria-hidden="true" />{extractionProgress?.message ?? "Preparing résumé text extraction…"}</p>
              {extractionProgress?.total && <progress aria-label="PDF text extraction progress" className="h-2 w-full accent-primary" max={extractionProgress.total} value={extractionProgress.current ?? 0} />}
            </div>}
            {extractionComplete && !reading && <p role="status" className="text-sm text-emerald-700">Résumé text extracted successfully. You can save without opening it; the original file will be preserved.</p>}
            {extractionWarning && <div role="alert" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-950">
              <p>{extractionWarning}</p>
              <label className="flex items-start gap-2 font-medium"><input type="checkbox" className="mt-1 accent-primary" checked={reviewAcknowledged} onChange={(event) => setReviewAcknowledged(event.target.checked)} />I compared the extracted text with the original and added any missing information.</label>
            </div>}
            {extractionError && <p role="alert" className="rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">{extractionError} The original file is still selected; saving requires non-empty searchable text.</p>}
            <div>
              <Button type="button" variant="ghost" size="sm" className="px-0 text-primary hover:bg-transparent hover:underline" aria-expanded={showTextEditor} aria-controls={showTextEditor ? "resume-text-editor" : undefined} onClick={() => setShowTextEditor((shown) => !shown)}>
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
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy || reading || !name.trim() || !category.trim() || !text.trim() || text.length > MAX_RESUME_TEXT_LENGTH || Boolean(extractionWarning && !reviewAcknowledged)}>{previous ? "Save new immutable version" : "Save original résumé"}</Button>
              <Button type="button" variant="outline" disabled={busy} onClick={() => { chooseVersion(null); setFormOpen(false); }}>Cancel</Button>
              {previous && <Button type="button" variant="ghost" disabled={busy} onClick={() => chooseVersion(null)}>Start a separate résumé instead</Button>}
            </div>
          </form>
        </Panel>
      </div>
      }

      <Dialog open={Boolean(editing)} onOpenChange={(open) => { if (!open) setEditing(null); }}>
        <DialogContent><DialogHeader><DialogTitle>Rename résumé</DialogTitle><DialogDescription>These family details update its labels across versions. Original files and searchable text are unchanged.</DialogDescription></DialogHeader>
          <form onSubmit={saveMetadata} className="space-y-3"><Field label="Résumé name"><Input required maxLength={120} value={editName} onChange={(event) => setEditName(event.target.value)} /></Field><Field label="Category"><Input required maxLength={80} list="edit-resume-categories" value={editCategory} onChange={(event) => setEditCategory(event.target.value)} /><datalist id="edit-resume-categories"><option value="AI/ML Engineer" /><option value="Software Engineer" /></datalist></Field><Button type="submit" disabled={busy || !editName.trim() || !editCategory.trim()}>{busy ? "Saving…" : "Save details"}</Button></form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(previewResume)} onOpenChange={(open) => { if (!open) { setPreviewResume(null); setPreviewUrl(""); } }}>
        <DialogContent className="max-w-4xl"><DialogHeader><DialogTitle>{previewResume?.label} · v{previewResume?.version}</DialogTitle><DialogDescription>{previewUrl ? "Private original PDF preview. The saved version remains unchanged." : "Text preview of searchable résumé content; download the original to review its document formatting."}</DialogDescription></DialogHeader>
          {previewLoading ? <p role="status" className="text-sm text-muted-foreground">Preparing secure preview…</p> : previewUrl ? <iframe title={`Preview ${previewResume?.label ?? "résumé"}`} src={previewUrl} className="h-[70dvh] w-full rounded-md border" /> : <p className="max-h-[70dvh] overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/30 p-3 text-sm">{previewResume?.resume_text || "A text preview is unavailable for this file. Download the original to view it."}</p>}
          {previewResume?.object_path && <Button type="button" variant="outline" className="w-fit" onClick={() => void download(previewResume)}>Download original</Button>}
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(confirmAction)} onOpenChange={(open) => { if (!open && !busy) setConfirmAction(null); }}>
        <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{confirmAction?.kind === "archive" ? "Archive this résumé family?" : "Delete this résumé family?"}</AlertDialogTitle><AlertDialogDescription>{confirmAction?.kind === "archive" ? "All versions will be hidden from new searches and application résumé choices. Existing applications and confirmed profile information will be kept." : "Unreferenced versions and their private original files can be deleted permanently. If any version is referenced by a saved match, application, approval, or agent history, the family will be archived instead so that history remains intact. Candidate profile information will never be deleted."}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel><AlertDialogAction disabled={busy} onClick={(event) => { event.preventDefault(); if (confirmAction) void (confirmAction.kind === "archive" ? archiveFamily(confirmAction.resume) : removeFamily(confirmAction.resume)); }}>{busy ? "Working…" : confirmAction?.kind === "archive" ? "Archive résumé" : "Confirm deletion"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
      </AlertDialog>
    </>
  );
}
