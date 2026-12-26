import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronDown, ChevronUp, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { extractResumeText, type ExtractionProgress, MAX_RESUME_FILE_SIZE, MAX_RESUME_TEXT_LENGTH } from "@/lib/resume-extraction";
import { messageFor, useAccount, useRefreshWorkspace, useResumes } from "./data";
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
  const resumes = useResumes();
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

  return (
    <>
      <PageHeading title="Résumés" description="Store verified originals as immutable versions. Application drafts are kept with each application." />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Panel title={previous ? `New version of ${previous.label}` : "Add an original résumé"}>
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
              <Button type="submit" disabled={busy || reading || !name.trim() || !category.trim() || !text.trim() || text.length > MAX_RESUME_TEXT_LENGTH || Boolean(extractionWarning && !reviewAcknowledged)}>Save original version</Button>
              {previous && <Button type="button" variant="outline" disabled={busy} onClick={() => chooseVersion(null)}>Start a separate résumé</Button>}
            </div>
          </form>
        </Panel>
        <Panel title="Original versions">
          <LoadState loading={resumes.isPending} error={resumes.error} />
          {resumes.data?.length === 0 && <EmptyState>Add a résumé or paste your verified background to start a version history.</EmptyState>}
          {resumes.data?.map((resume) => (
            <article key={resume.id} className="space-y-2 rounded-md border p-3">
              <h3 className="break-words font-medium">{resume.label} · v{resume.version}</h3>
              <p className="text-sm text-muted-foreground">{resume.category} · {new Date(resume.created_at).toLocaleDateString()}</p>
              {resume.resume_text && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-primary">View original text</summary>
                  <p className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words">{resume.resume_text}</p>
                </details>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => chooseVersion(resume)}>Add version</Button>
                {resume.object_path && <Button type="button" variant="ghost" size="sm" onClick={() => download(resume)}>Download original</Button>}
              </div>
            </article>
          ))}
        </Panel>
      </div>
    </>
  );
}
