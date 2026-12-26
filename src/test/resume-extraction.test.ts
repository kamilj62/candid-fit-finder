import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocxArchiveLimitError, preflightDocxArchive, validateDocxEntries } from "@/lib/docx-archive-preflight";
import { DOCX_EXTRACTION_TIMEOUT_MS, extractResumeText, MAX_RESUME_TEXT_LENGTH, PDF_EXTRACTION_TIMEOUT_MS, ResumeExtractionError } from "@/lib/resume-extraction";

const mocks = vi.hoisted(() => ({
  getDocument: vi.fn(),
  workerOptions: { workerSrc: "" },
}));

vi.mock("pdfjs-dist", () => ({ GlobalWorkerOptions: mocks.workerOptions, getDocument: mocks.getDocument }));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "/assets/pdf.worker.test.mjs" }));

type WorkerMessage = { id: number; type: "progress"; message: string } | { id: number; type: "success"; text: string; warning?: string } | { id: number; type: "error"; code: "archive" | "corrupt"; message: string };

class FakeWorker {
  static instances: FakeWorker[] = [];
  static respond: ((worker: FakeWorker, request: { id: number; buffer: ArrayBuffer }) => void) | null = null;
  onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null = null;
  onerror: (() => void) | null = null;
  terminate = vi.fn();
  request: { id: number; buffer: ArrayBuffer } | null = null;
  constructor(_url: URL, _options: WorkerOptions) { FakeWorker.instances.push(this); }
  postMessage(request: { id: number; buffer: ArrayBuffer }) {
    this.request = request;
    FakeWorker.respond?.(this, request);
  }
  send(data: WorkerMessage) { this.onmessage?.({ data } as MessageEvent<WorkerMessage>); }
}

function wordArchive(entries: Record<string, string>) {
  const zip = new JSZip();
  for (const [path, text] of Object.entries(entries)) zip.file(path, text, { compression: "DEFLATE" });
  return zip.generateAsync({ type: "arraybuffer" });
}

function streamedEntry(declaredCompressed: number, declaredExpanded: number, chunks: Uint8Array[]): JSZip.JSZipObject {
  const callbacks: { data?: (chunk: Uint8Array) => void; end?: () => void; error?: (error: Error) => void } = {};
  let paused = false;
  const stream = {
    on(event: "data" | "end" | "error", callback: (value?: never) => void) {
      callbacks[event] = callback as never;
      return this;
    },
    pause() { paused = true; return this; },
    resume() {
      paused = false;
      for (const chunk of chunks) {
        if (paused) break;
        callbacks.data?.(chunk);
      }
      if (!paused) callbacks.end?.();
      return this;
    },
  };
  return {
    name: "word/document.xml", dir: false,
    _data: { compressedSize: declaredCompressed, uncompressedSize: declaredExpanded },
    internalStream: () => stream,
  } as unknown as JSZip.JSZipObject;
}

function fakeFile(name: string, contents = "fixture bytes"): File {
  return {
    name,
    size: new TextEncoder().encode(contents).byteLength,
    text: async () => contents,
    arrayBuffer: async () => new TextEncoder().encode(contents).buffer,
  } as File;
}

function pdf(pages: string[]) {
  const getPage = vi.fn(async (pageNumber: number) => ({
    getTextContent: async () => ({
      items: pages[pageNumber - 1]
        ? [{ str: pages[pageNumber - 1], hasEOL: true }]
        : [],
    }),
  }));
  const destroy = vi.fn(async () => undefined);
  mocks.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: pages.length, getPage }), destroy });
  return { getPage, destroy };
}

describe("client-side résumé text extraction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workerOptions.workerSrc = "";
    FakeWorker.instances = [];
    FakeWorker.respond = null;
    vi.stubGlobal("Worker", FakeWorker);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reads a TXT file locally and rejects empty text", async () => {
    await expect(extractResumeText(fakeFile("resume.txt", "  Python engineer  "))).resolves.toEqual({ text: "Python engineer" });
    await expect(extractResumeText(fakeFile("empty.txt", "  "))).rejects.toMatchObject({ code: "empty" });
  });

  it("extracts a normal DOCX upload in an isolated module worker", async () => {
    await expect(preflightDocxArchive(await wordArchive({
      "[Content_Types].xml": "<Types><Default Extension=\"xml\"/></Types>",
      "word/document.xml": "Joseph · Software Engineer · Python, React, and FastAPI projects",
    }))).resolves.toBeUndefined();
    FakeWorker.respond = (worker, request) => worker.send({ id: request.id, type: "success", text: "  Built APIs\nUsed Python  " });
    await expect(extractResumeText(fakeFile("resume.docx"))).resolves.toEqual({ text: "Built APIs\nUsed Python" });
    expect(FakeWorker.instances).toHaveLength(1);
    expect(FakeWorker.instances[0]?.request?.buffer.byteLength).toBeGreaterThan(0);
    expect(FakeWorker.instances[0]?.terminate).toHaveBeenCalledOnce();
  });

  it("rejects malformed Word archives with a recoverable error", async () => {
    await expect(preflightDocxArchive(new Uint8Array([1, 2, 3]).buffer)).rejects.toBeInstanceOf(DocxArchiveLimitError);
    FakeWorker.respond = (worker, request) => worker.send({ id: request.id, type: "error", code: "corrupt", message: "This Word document is damaged. Enter the text manually." });
    await expect(extractResumeText(fakeFile("broken.docx"))).rejects.toMatchObject({ code: "corrupt", message: expect.stringContaining("manually") });
    expect(FakeWorker.instances[0]?.terminate).toHaveBeenCalledOnce();
  });

  it("rejects excess DOCX entry counts, expanded entries, and compression ratios", async () => {
    const many = new JSZip();
    for (let index = 0; index < 257; index += 1) many.file(`word/part-${index}.xml`, "x");
    await expect(preflightDocxArchive(await many.generateAsync({ type: "arraybuffer" }))).rejects.toThrow("too many archive entries");

    await expect(validateDocxEntries([streamedEntry(1, 9 * 1024 * 1024, [])])).rejects.toThrow("8 MB limit");
    await expect(validateDocxEntries(Array.from({ length: 5 }, () => streamedEntry(100_000, 7 * 1024 * 1024, [])))).rejects.toThrow("32 MB limit");
    await expect(preflightDocxArchive(await wordArchive({ "word/document.xml": "x".repeat(100_000) }))).rejects.toThrow("compression ratio");
  });

  it("enforces actual streamed decompression limits even when declared sizes are small", async () => {
    const entry = streamedEntry(1, 1, [new Uint8Array(4 * 1024 * 1024), new Uint8Array(5 * 1024 * 1024)]);
    await expect(validateDocxEntries([entry])).rejects.toThrow("8 MB limit");

    const eightMb = new Uint8Array(8 * 1024 * 1024);
    const oneMb = new Uint8Array(1024 * 1024);
    const archive = [
      ...Array.from({ length: 4 }, () => streamedEntry(100_000, 1, [eightMb])),
      streamedEntry(100_000, 1, [oneMb]),
    ];
    await expect(validateDocxEntries(archive)).rejects.toThrow("32 MB limit");
  });

  it("terminates timed-out and canceled DOCX workers", async () => {
    vi.useFakeTimers();
    const pending = extractResumeText(fakeFile("stalled.docx"));
    const timeoutAssertion = expect(pending).rejects.toMatchObject({ code: "timeout", message: expect.stringContaining("manually") });
    const worker = FakeWorker.instances[0]!;
    await vi.advanceTimersByTimeAsync(DOCX_EXTRACTION_TIMEOUT_MS);
    await timeoutAssertion;
    expect(worker.terminate).toHaveBeenCalledOnce();

    const controller = new AbortController();
    const canceled = extractResumeText(fakeFile("cancel.docx"), () => undefined, controller.signal);
    const canceledWorker = FakeWorker.instances[1]!;
    controller.abort();
    await expect(canceled).rejects.toMatchObject({ code: "cancelled" });
    expect(canceledWorker.terminate).toHaveBeenCalledOnce();
  });

  it("destroys a stalled PDF.js task when its extraction deadline expires", async () => {
    vi.useFakeTimers();
    let rejectLoad: ((reason: Error) => void) | undefined;
    const destroy = vi.fn(async () => rejectLoad?.(new Error("PDF task stopped")));
    mocks.getDocument.mockReturnValue({ promise: new Promise((_resolve, reject) => { rejectLoad = reject; }), destroy });
    const pending = extractResumeText(fakeFile("stalled.pdf"));
    const timeoutAssertion = expect(pending).rejects.toMatchObject({ code: "timeout", message: expect.stringContaining("manually") });
    for (let tick = 0; tick < 6 && !mocks.getDocument.mock.calls.length; tick += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(PDF_EXTRACTION_TIMEOUT_MS);
    await timeoutAssertion;
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("extracts all PDF pages, reports page progress, and destroys the PDF worker task", async () => {
    const task = pdf(["Page one", "Page two"]);
    const progress = vi.fn();
    await expect(extractResumeText(fakeFile("resume.pdf"), progress)).resolves.toEqual({ text: "Page one\n\nPage two" });
    expect(task.getPage).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ current: 2, total: 2 }));
    expect(mocks.workerOptions.workerSrc).toBe("/assets/pdf.worker.test.mjs");
    expect(task.destroy).toHaveBeenCalledOnce();
  });

  it("preserves second-page education and project sections after a first-page skills list", async () => {
    const pageOne = "TECHNICAL SKILLS\nPython, Machine Learning, XGBoost, Random Forest, LSTM,";
    const pageTwo = "EDUCATION\nExample University — BS Computer Science.\n\nPROJECTS\nIndependent project: Example Vision App built with Python and OpenCV.";
    const task = pdf([pageOne, pageTwo]);
    const result = await extractResumeText(fakeFile("synthetic-two-page.pdf"));

    expect(task.getPage).toHaveBeenCalledTimes(2);
    expect(result.text).toContain("LSTM,\n\nEDUCATION");
    expect(result.text).toContain("Example University — BS Computer Science.");
    expect(result.text).toContain("Independent project: Example Vision App built with Python and OpenCV.");
    expect(result.text).toBe(`${pageOne}\n\n${pageTwo}`);
  });

  it("identifies scanned PDFs with no text instead of saving empty searchable content", async () => {
    const task = pdf([""]);
    await expect(extractResumeText(fakeFile("scan.pdf"))).rejects.toMatchObject({ code: "empty", message: expect.stringContaining("scanned") });
    expect(task.destroy).toHaveBeenCalledOnce();
  });

  it("requires explicit review when a PDF includes pages without selectable text", async () => {
    pdf(["Page one", "", "Page three"]);
    await expect(extractResumeText(fakeFile("mixed.pdf"))).resolves.toEqual({
      text: "Page one\n\nPage three",
      warning: expect.stringContaining("PDF page 2"),
    });
  });

  it("surfaces DOCX extraction warnings so unsupported features are reviewed", async () => {
    FakeWorker.respond = (worker, request) => worker.send({ id: request.id, type: "success", text: "Verified paragraph", warning: "Word reported document features that may not be included in extracted text." });
    await expect(extractResumeText(fakeFile("warning.docx"))).resolves.toEqual({
      text: "Verified paragraph",
      warning: expect.stringContaining("document features"),
    });
  });

  it("stops PDFs with excessive page counts before extracting their contents", async () => {
    const getPage = vi.fn();
    const destroy = vi.fn(async () => undefined);
    mocks.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 251, getPage }), destroy });
    await expect(extractResumeText(fakeFile("very-long.pdf"))).rejects.toMatchObject({ code: "too-large" });
    expect(getPage).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("explains that password-protected PDFs must be unlocked first", async () => {
    const error = Object.assign(new Error("password required"), { name: "PasswordException" });
    mocks.getDocument.mockReturnValue({ promise: Promise.reject(error), destroy: vi.fn(async () => undefined) });
    await expect(extractResumeText(fakeFile("locked.pdf"))).rejects.toMatchObject({ code: "password", message: expect.stringContaining("password-protected") });
  });

  it("reports damaged PDFs and DOCX files without losing their original selection", async () => {
    mocks.getDocument.mockReturnValue({ promise: Promise.reject(new Error("bad xref")), destroy: vi.fn(async () => undefined) });
    await expect(extractResumeText(fakeFile("damaged.pdf"))).rejects.toMatchObject({ code: "corrupt" });
    FakeWorker.respond = (worker, request) => worker.send({ id: request.id, type: "error", code: "corrupt", message: "The Word document could not be read." });
    await expect(extractResumeText(fakeFile("damaged.docx"))).rejects.toMatchObject({ code: "corrupt" });
  });

  it("rejects unsupported, empty, oversized, and too-long documents explicitly", async () => {
    await expect(extractResumeText(fakeFile("resume.doc"))).rejects.toMatchObject({ code: "unsupported" });
    await expect(extractResumeText(fakeFile("empty.pdf", ""))).rejects.toMatchObject({ code: "empty" });
    await expect(extractResumeText({ ...fakeFile("large.txt"), size: 8 * 1024 * 1024 + 1 } as File)).rejects.toMatchObject({ code: "too-large" });
    FakeWorker.respond = (worker, request) => worker.send({ id: request.id, type: "success", text: "x".repeat(MAX_RESUME_TEXT_LENGTH + 1) });
    await expect(extractResumeText(fakeFile("long.docx"))).rejects.toBeInstanceOf(ResumeExtractionError);
    await expect(extractResumeText(fakeFile("long-again.docx"))).rejects.toMatchObject({ code: "too-large" });
  });
});
