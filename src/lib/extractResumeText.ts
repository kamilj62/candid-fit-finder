export const ACCEPTED_EXT = [".pdf", ".doc", ".docx"];
export const MAX_BYTES = 10 * 1024 * 1024;

export function validateResumeFile(file: File): string | null {
  const ext = "." + (file.name.split(".").pop() || "").toLowerCase();
  if (!ACCEPTED_EXT.includes(ext)) return `Unsupported file type "${ext}". Please choose a PDF, DOC, or DOCX.`;
  if (file.size === 0) return "This file is empty.";
  if (file.size > MAX_BYTES) return `File is too large (${(file.size / 1048576).toFixed(1)} MB). Max is 10 MB.`;
  return null;
}

export async function extractResumeText(file: File): Promise<string> {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const buf = await file.arrayBuffer();
  if (ext === "pdf") {
    const pdfjs = await import("pdfjs-dist");
    const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const pdf = await pdfjs.getDocument({ data: buf }).promise;
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const content = await (await pdf.getPage(i)).getTextContent();
      pages.push(content.items.map((it: any) => ("str" in it ? it.str : "")).join(" "));
    }
    return pages.join("\n\n").trim();
  }
  if (ext === "docx") {
    const mammoth = await import("mammoth");
    const { value } = await mammoth.extractRawText({ arrayBuffer: buf });
    return value.trim();
  }
  // Legacy .doc: best-effort extraction of readable text runs
  const raw = new TextDecoder("latin1").decode(new Uint8Array(buf));
  const runs = raw.match(/[\x20-\x7E\r\n\t]{4,}/g) || [];
  return runs.join(" ").replace(/\s+/g, " ").trim();
}
