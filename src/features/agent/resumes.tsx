import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { messageFor, useAccount, useRefreshWorkspace, useResumes } from "./data";
import { EmptyState, Field, LoadState, PageHeading, Panel } from "./presentation";

const fileTypes = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
};
const fileLimit = 8 * 1024 * 1024;
const textLimit = 20000;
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
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);

  function chooseVersion(resume: Resume | null) {
    latestFileChoice.current += 1;
    setReading(false);
    setPrevious(resume);
    setName(resume?.label ?? "");
    setCategory(resume?.category ?? "");
    setText(resume?.resume_text ?? "");
    setFile(null);
    setUploadPath(null);
    setInputVersion((version) => version + 1);
  }

  async function chooseFile(picked: File | undefined) {
    const choice = ++latestFileChoice.current;
    setReading(false);
    setFile(null);
    setUploadPath(null);
    if (!picked) return;
    const extension = picked.name.split(".").pop()?.toLowerCase();
    if (!extension || !(extension in fileTypes) || !picked.size || picked.size > fileLimit || picked.name.length > 255) {
      toast({ variant: "destructive", title: "Choose a PDF, DOCX, or TXT file up to 8 MB" });
      setInputVersion((version) => version + 1);
      return;
    }
    if (extension === "txt") {
      setReading(true);
      try {
        const content = await picked.text();
        if (choice !== latestFileChoice.current) return;
        if (content.length > textLimit) throw new Error("TXT exceeds the 20,000-character limit.");
        setText(content);
      } catch (error) {
        if (choice !== latestFileChoice.current) return;
        toast({ variant: "destructive", title: "Could not read the text file", description: messageFor(error, "Please paste the text instead.") });
        setInputVersion((version) => version + 1);
        return;
      } finally {
        if (choice === latestFileChoice.current) setReading(false);
      }
    }
    setFile(picked);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reading || !name.trim() || !category.trim() || (!text.trim() && !file)) return;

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
            <Field label="Searchable text">
              <Textarea maxLength={textLimit} value={text} rows={9} onChange={(event) => setText(event.target.value)} />
            </Field>
            <p className="text-xs text-muted-foreground">TXT is imported as text. For PDF or DOCX, paste verified text if you want to use the version for search or tailoring.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy || reading || !name.trim() || !category.trim() || (!text.trim() && !file)}>Save original version</Button>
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
