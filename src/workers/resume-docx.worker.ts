import { preflightDocxArchive, DocxArchiveLimitError } from "@/lib/docx-archive-preflight";

type Request = { id: number; buffer: ArrayBuffer };
type Response =
  | { id: number; type: "progress"; message: string }
  | { id: number; type: "success"; text: string; warning?: string }
  | { id: number; type: "error"; code: "archive" | "corrupt"; message: string };

type WorkerScope = {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(message: Response): void;
};

const scope = self as unknown as WorkerScope;

scope.onmessage = async ({ data }) => {
  try {
    scope.postMessage({ id: data.id, type: "progress", message: "Checking Word document archive…" });
    await preflightDocxArchive(data.buffer, (message) => scope.postMessage({ id: data.id, type: "progress", message }));
    scope.postMessage({ id: data.id, type: "progress", message: "Extracting Word document text…" });
    const mammoth = await import("mammoth");
    const result = await mammoth.extractRawText({ arrayBuffer: data.buffer });
    scope.postMessage({
      id: data.id,
      type: "success",
      text: result.value,
      ...(result.messages.length ? { warning: "Word reported document features that may not be included in extracted text. Review the result against the original before saving." } : {}),
    });
  } catch (error) {
    const limited = error instanceof DocxArchiveLimitError;
    scope.postMessage({
      id: data.id,
      type: "error",
      code: limited ? "archive" : "corrupt",
      message: `${error instanceof Error ? error.message : "The Word document could not be safely read."} You can enter verified résumé text manually.`,
    });
  }
};
