import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Search, Upload, FileText, X } from "lucide-react";
import { extractResumeText, validateResumeFile } from "@/lib/extractResumeText";

interface ResumeInputProps {
  onSubmit: (
    resume: string,
    preferredLocation: string,
    searchMode: "both" | "remote" | "nearby"
  ) => void;
  isLoading: boolean;
}

const ResumeInput = ({ onSubmit, isLoading }: ResumeInputProps) => {
  const [resume, setResume] = useState("");
  const [preferredLocation, setPreferredLocation] = useState("");
  const [searchMode, setSearchMode] = useState<"both" | "remote" | "nearby">("both");
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [parsing, setParsing] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFile = async (f: File) => {
    const err = validateResumeFile(f);
    if (err) { setFileError(err); return; }
    setFileError("");
    setFile(f);
    setParsing(true);
    try {
      const text = await extractResumeText(f);
      if (text.length < 30) throw new Error("Couldn't read text from this file. Try a different format or paste it below.");
      setResume(text);
    } catch (e) {
      setFile(null);
      setFileError(e instanceof Error ? e.message : "Couldn't read this file.");
    } finally {
      setParsing(false);
    }
  };

  const removeFile = () => { setFile(null); setResume(""); setFileError(""); };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (resume.trim()) {
      onSubmit(resume.trim(), preferredLocation.trim(), searchMode);
    }
  };

  const isRemoteOnly = searchMode === "remote";

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div className="space-y-2">
        <label className="block font-mono text-sm font-medium text-primary">
          Preferred Location
        </label>
        <Input
          value={preferredLocation}
          onChange={(e) => setPreferredLocation(e.target.value)}
          placeholder={
            isRemoteOnly
              ? "Not needed for remote-only search"
              : "City, State (example: Los Angeles, CA)"
          }
          disabled={isRemoteOnly}
          className="bg-card border-border font-body text-sm text-foreground placeholder:text-muted-foreground disabled:opacity-50"
        />
        <p className="text-xs text-muted-foreground">
          {isRemoteOnly
            ? "Remote-only search ignores location."
            : "Used to rank nearby and location-relevant jobs."}
        </p>
      </div>

      <div className="space-y-2">
        <label className="block font-mono text-sm font-medium text-primary">
          Search Type
        </label>
        <select
          value={searchMode}
          onChange={(e) => setSearchMode(e.target.value as "both" | "remote" | "nearby")}
          className="w-full h-10 rounded-md border border-border bg-card px-3 text-sm text-foreground"
        >
          <option value="both">Remote + Near me</option>
          <option value="remote">Remote only</option>
          <option value="nearby">Near me only</option>
        </select>
      </div>

      <div className="space-y-2">
        <label className="block font-mono text-sm font-medium text-primary">
          Upload Resume (PDF, DOC, DOCX)
        </label>
        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) handleFile(f);
          }}
          className={`rounded-md border-2 border-dashed p-4 text-center transition-colors ${dragOver ? "border-primary bg-primary/5" : "border-border bg-card"}`}
        >
          {file ? (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-left">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="h-5 w-5 shrink-0 text-primary" />
                <div className="min-w-0">
                  <p className="truncate text-sm text-foreground">{file.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {file.name.split(".").pop()?.toUpperCase()} · {(file.size / 1024).toFixed(0)} KB ·{" "}
                    {parsing ? "Reading…" : "Ready for analysis"}
                  </p>
                </div>
              </div>
              <div className="flex gap-2 shrink-0">
                <Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()}>Replace</Button>
                <Button type="button" variant="ghost" size="sm" onClick={removeFile} aria-label="Remove file"><X className="h-4 w-4" /></Button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <Upload className="mx-auto h-6 w-6 text-muted-foreground" />
              <p className="text-sm text-muted-foreground">Drag & drop your resume here, or</p>
              <Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
                Browse your computer
              </Button>
            </div>
          )}
          <input
            ref={inputRef}
            id="resume-file"
            type="file"
            accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            aria-label="Upload resume file"
            className="sr-only"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ""; }}
          />
        </div>
        <p role="status" aria-live="polite" className={`text-xs ${fileError ? "text-destructive" : "text-muted-foreground"}`}>
          {fileError || "Max 10 MB. Text is extracted below so you can review or edit it."}
        </p>
      </div>

      <div className="space-y-2">
        <label className="block font-mono text-sm font-medium text-primary">
          Your Resume / Background
        </label>
        <Textarea
          value={resume}
          onChange={(e) => setResume(e.target.value)}
          placeholder="Paste your resume, LinkedIn summary, or describe your skills and experience..."
          className="min-h-[200px] bg-card border-border font-body text-sm text-foreground placeholder:text-muted-foreground resize-y"
          required
        />

        <p className="text-xs text-muted-foreground">
          The app uses this to infer likely roles, seniority, skills, and fit.
        </p>
      </div>

      <Button
        type="submit"
        disabled={isLoading || parsing || !resume.trim()}
        className="w-full font-mono text-sm font-semibold"
        size="lg"
      >
        {isLoading ? (
          <>
            <Loader2 className="animate-spin h-4 w-4" />
            Searching for Jobs...
          </>
        ) : (
          <>
            <Search className="h-4 w-4" />
            Find Matching Jobs
          </>
        )}
      </Button>
    </form>
  );
};

export default ResumeInput;