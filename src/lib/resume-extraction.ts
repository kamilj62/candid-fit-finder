export const MAX_RESUME_TEXT_LENGTH = 20_000;
export const MAX_RESUME_FILE_SIZE = 8 * 1024 * 1024;
export const DOCX_EXTRACTION_TIMEOUT_MS = 15_000;
export const PDF_EXTRACTION_TIMEOUT_MS = 30_000;
const MAX_PDF_PAGES = 250;

export type ExtractionProgress = {
  message: string;
  current?: number;
  total?: number;
};

export type ResumeExtractionResult = {
  text: string;
  warning?: string;
};

export class ResumeExtractionError extends Error {
  constructor(message: string, readonly code: "unsupported" | "empty" | "too-large" | "archive" | "password" | "corrupt" | "timeout" | "cancelled" | "failed") {
    super(message);
    this.name = "ResumeExtractionError";
  }
}

type DocxWorkerResponse =
  | { id: number; type: "progress"; message: string }
  | { id: number; type: "success"; text: string; warning?: string }
  | { id: number; type: "error"; code: "archive" | "corrupt"; message: string };

let nextWorkerRequestId = 1;

function docxWorker(file: File, onProgress: (progress: ExtractionProgress) => void, signal?: AbortSignal): Promise<ResumeExtractionResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ResumeExtractionError("Document extraction was canceled. You can select the file again or enter the résumé text manually.", "cancelled"));
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL("../workers/resume-docx.worker.ts", import.meta.url), { type: "module", name: "resume-docx-extractor" });
    } catch {
      reject(new ResumeExtractionError("The document reader could not start. You can enter verified résumé text manually.", "failed"));
      return;
    }

    const id = nextWorkerRequestId++;
    let settled = false;
    const cleanup = () => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
      worker.terminate();
    };
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const onAbort = () => finish(() => reject(new ResumeExtractionError("Document extraction was canceled. You can select the file again or enter the résumé text manually.", "cancelled")));
    const timeout = setTimeout(() => finish(() => reject(new ResumeExtractionError(
      "Word document extraction took too long and was stopped. Try a simpler .docx file or enter verified résumé text manually.",
      "timeout",
    ))), DOCX_EXTRACTION_TIMEOUT_MS);

    worker.onmessage = (event: MessageEvent<DocxWorkerResponse>) => {
      const message = event.data;
      if (!message || message.id !== id) return;
      if (message.type === "progress") {
        onProgress({ message: message.message });
      } else if (message.type === "success") {
        try {
          const text = validateText(message.text);
          finish(() => resolve({ text, ...(message.warning ? { warning: message.warning } : {}) }));
        } catch (error) {
          finish(() => reject(error));
        }
      } else {
        finish(() => reject(new ResumeExtractionError(message.message, message.code)));
      }
    };
    worker.onerror = () => finish(() => reject(new ResumeExtractionError(
      "The Word document could not be read safely. Try exporting a fresh .docx file or enter verified résumé text manually.",
      "corrupt",
    )));
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    void file.arrayBuffer().then((buffer) => {
      if (settled) return;
      worker.postMessage({ id, buffer }, [buffer]);
    }).catch(() => finish(() => reject(new ResumeExtractionError(
      "The Word document could not be opened. Select it again or enter verified résumé text manually.",
      "corrupt",
    ))));
  });
}

function errorName(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("name" in error)) return undefined;
  return typeof error.name === "string" ? error.name : undefined;
}

function validateText(value: string): string {
  const text = value.replace(/\0/g, "").trim();
  if (!text) {
    throw new ResumeExtractionError(
      "No selectable text was found. This PDF may be scanned or image-only; OCR is not available. You can enter verified text manually.",
      "empty",
    );
  }
  if (text.length > MAX_RESUME_TEXT_LENGTH) {
    throw new ResumeExtractionError(
      `The extracted text is longer than ${MAX_RESUME_TEXT_LENGTH.toLocaleString()} characters. Shorten it in the text field before saving.`,
      "too-large",
    );
  }
  return text;
}

export async function extractResumeText(
  file: File,
  onProgress: (progress: ExtractionProgress) => void = () => undefined,
  signal?: AbortSignal,
): Promise<ResumeExtractionResult> {
  if (signal?.aborted) throw new ResumeExtractionError("Document extraction was canceled. You can select the file again or enter the résumé text manually.", "cancelled");
  if (file.size <= 0) throw new ResumeExtractionError("The selected file is empty.", "empty");
  if (file.size > MAX_RESUME_FILE_SIZE) {
    throw new ResumeExtractionError("Choose a résumé file that is 8 MB or smaller.", "too-large");
  }

  const extension = file.name.split(".").pop()?.toLowerCase();
  if (extension === "txt") {
    onProgress({ message: "Reading text file…" });
    try {
      return { text: validateText(await file.text()) };
    } catch (error) {
      if (error instanceof ResumeExtractionError) throw error;
      throw new ResumeExtractionError("The text file could not be read. Try saving it as UTF-8 and selecting it again.", "corrupt");
    }
  }

  if (extension === "docx") {
    onProgress({ message: "Reading Word document…" });
    return docxWorker(file, onProgress, signal);
  }

  if (extension !== "pdf") {
    throw new ResumeExtractionError("This file type is not supported. Choose a PDF, DOCX, or TXT résumé.", "unsupported");
  }

  let loadingTask: import("pdfjs-dist").PDFDocumentLoadingTask | undefined;
  let timedOut = false;
  let destroyPromise: Promise<unknown> | undefined;
  const destroyTask = () => {
    if (!loadingTask) return Promise.resolve();
    destroyPromise ??= loadingTask.destroy();
    return destroyPromise;
  };
  const timeout = setTimeout(() => {
    timedOut = true;
    void destroyTask().catch(() => undefined);
  }, PDF_EXTRACTION_TIMEOUT_MS);
  const abortPdf = () => { void destroyTask().catch(() => undefined); };
  signal?.addEventListener("abort", abortPdf, { once: true });
  try {
    onProgress({ message: "Opening PDF…" });
    const [pdfjs, worker] = await Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ]);
    if (timedOut) throw new ResumeExtractionError("PDF extraction took too long and was stopped. Try a simpler PDF or enter verified résumé text manually.", "timeout");
    if (signal?.aborted) throw new ResumeExtractionError("Document extraction was canceled. You can select the file again or enter the résumé text manually.", "cancelled");
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    // Text extraction does not need interactive forms or a viewer annotation layer.
    const bytes = await file.arrayBuffer();
    if (timedOut) throw new ResumeExtractionError("PDF extraction took too long and was stopped. Try a simpler PDF or enter verified résumé text manually.", "timeout");
    loadingTask = pdfjs.getDocument({ data: new Uint8Array(bytes), enableXfa: false });
    const document = await loadingTask.promise;
    if (document.numPages > MAX_PDF_PAGES) {
      throw new ResumeExtractionError(`This PDF has more than ${MAX_PDF_PAGES} pages. Split it into smaller documents and try again.`, "too-large");
    }

    const pages: string[] = [];
    const pagesWithoutText: number[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      if (timedOut) throw new ResumeExtractionError("PDF extraction took too long and was stopped. Try a simpler PDF or enter verified résumé text manually.", "timeout");
      if (signal?.aborted) throw new ResumeExtractionError("Document extraction was canceled. You can select the file again or enter the résumé text manually.", "cancelled");
      onProgress({ message: `Extracting PDF text · page ${pageNumber} of ${document.numPages}`, current: pageNumber, total: document.numPages });
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const pageText = content.items
        .flatMap((item) => "str" in item && item.str ? [`${item.str}${item.hasEOL ? "\n" : " "}`] : [])
        .join("")
        .replace(/[\t ]+/g, " ")
        .trim();
      if (pageText) pages.push(pageText);
      else pagesWithoutText.push(pageNumber);
      if (pages.join("\n\n").length > MAX_RESUME_TEXT_LENGTH) {
        throw new ResumeExtractionError(
          `The extracted text is longer than ${MAX_RESUME_TEXT_LENGTH.toLocaleString()} characters. Shorten it in the text field before saving.`,
          "too-large",
        );
      }
    }
    const text = validateText(pages.join("\n\n"));
    return {
      text,
      ...(pagesWithoutText.length ? {
        warning: `No selectable text was found on PDF page${pagesWithoutText.length === 1 ? "" : "s"} ${pagesWithoutText.join(", ")}. ${pagesWithoutText.length === 1 ? "It may be blank or scanned" : "They may be blank or scanned"}; compare the extracted text with the original and add any missing text before saving.`,
      } : {}),
    };
  } catch (error) {
    if (error instanceof ResumeExtractionError) throw error;
    if (timedOut) throw new ResumeExtractionError("PDF extraction took too long and was stopped. Try a simpler PDF or enter verified résumé text manually.", "timeout");
    if (signal?.aborted) throw new ResumeExtractionError("Document extraction was canceled. You can select the file again or enter the résumé text manually.", "cancelled");
    if (errorName(error) === "PasswordException") {
      throw new ResumeExtractionError("This PDF is password-protected. Unlock it and save an unprotected copy before extracting text.", "password");
    }
    throw new ResumeExtractionError("The PDF could not be read. It may be damaged or use an unsupported feature. Try exporting a fresh, unlocked PDF.", "corrupt");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abortPdf);
    try {
      await destroyTask();
    } catch {
      // Cleanup failures must not hide the extraction result or its user-facing error.
    }
  }
}
