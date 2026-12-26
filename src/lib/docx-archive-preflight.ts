import JSZip from "jszip";

const MiB = 1024 * 1024;

export const DOCX_ARCHIVE_LIMITS = {
  entries: 256,
  totalExpandedBytes: 32 * MiB,
  entryExpandedBytes: 8 * MiB,
  compressionRatio: 200,
} as const;

type ArchiveEntry = JSZip.JSZipObject & {
  // JSZip exposes these values from the ZIP central directory internally.
  // They are used for an early rejection only; streamed output is counted too.
  _data?: { compressedSize?: number; uncompressedSize?: number };
  internalStream?: (type: "uint8array") => JSZip.JSZipStreamHelper<Uint8Array>;
};

export class DocxArchiveLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocxArchiveLimitError";
  }
}

function fail(message: string): never {
  throw new DocxArchiveLimitError(message);
}

function declaredSizes(entry: ArchiveEntry) {
  const compressed = entry._data?.compressedSize;
  const expanded = entry._data?.uncompressedSize;
  if (!Number.isSafeInteger(compressed) || !Number.isSafeInteger(expanded) || compressed! < 0 || expanded! < 0) {
    fail("The Word document has invalid archive size information. Save a fresh .docx file and try again.");
  }
  return { compressed: compressed!, expanded: expanded! };
}

async function countActualExpandedBytes(
  entry: ArchiveEntry,
  remainingTotalBytes: number,
): Promise<number> {
  if (!entry.internalStream) fail("The Word document archive could not be safely inspected.");

  return new Promise<number>((resolve, reject) => {
    let actual = 0;
    let settled = false;
    const stream = entry.internalStream!("uint8array");
    const rejectOnce = (error: unknown) => {
      if (settled) return;
      settled = true;
      stream.pause();
      reject(error);
    };

    stream.on("data", (chunk) => {
      if (settled) return;
      actual += chunk.byteLength;
      if (actual > DOCX_ARCHIVE_LIMITS.entryExpandedBytes) {
        rejectOnce(new DocxArchiveLimitError("A Word document section expands beyond the safe 8 MB limit. Remove unusually large embedded content and try again."));
      } else if (actual > remainingTotalBytes) {
        rejectOnce(new DocxArchiveLimitError("The Word document expands beyond the safe 32 MB limit. Remove embedded content or choose a simpler résumé file."));
      }
    }).on("error", rejectOnce).on("end", () => {
      if (settled) return;
      settled = true;
      resolve(actual);
    });
    stream.resume();
  });
}

/**
 * Validate entries before Mammoth opens the document. ZIP metadata is used
 * only for early rejection: every non-directory entry is also streamed and
 * counted with hard per-entry and cumulative decompressed-byte limits.
 */
export async function validateDocxEntries(
  inputEntries: readonly JSZip.JSZipObject[],
  onProgress: (message: string) => void = () => undefined,
): Promise<void> {
  const entries = inputEntries as readonly ArchiveEntry[];
  if (entries.length === 0 || entries.length > DOCX_ARCHIVE_LIMITS.entries) {
    fail(`The Word document contains too many archive entries (maximum ${DOCX_ARCHIVE_LIMITS.entries}). Save a simpler .docx file and try again.`);
  }

  let declaredTotal = 0;
  const files = entries.filter((entry) => !entry.dir);
  if (files.length === 0) fail("The Word document archive contains no readable files.");
  for (const entry of files) {
    const { compressed, expanded } = declaredSizes(entry);
    if (expanded > DOCX_ARCHIVE_LIMITS.entryExpandedBytes) {
      fail("A Word document section is larger than the safe 8 MB limit. Remove unusually large embedded content and try again.");
    }
    declaredTotal += expanded;
    if (declaredTotal > DOCX_ARCHIVE_LIMITS.totalExpandedBytes) {
      fail("The Word document expands beyond the safe 32 MB limit. Remove embedded content or choose a simpler résumé file.");
    }
    if (expanded > 0 && (compressed === 0 || expanded / compressed > DOCX_ARCHIVE_LIMITS.compressionRatio)) {
      fail("The Word document uses an unusually high compression ratio and was rejected for safety. Save a fresh .docx file and try again.");
    }
  }

  onProgress("Checking expanded Word document content…");
  let actualTotal = 0;
  for (const entry of files) {
    const actual = await countActualExpandedBytes(entry, DOCX_ARCHIVE_LIMITS.totalExpandedBytes - actualTotal);
    actualTotal += actual;
  }
}

/**
 * Preflight a DOCX ZIP archive before Mammoth opens it. JSZip parses only the
 * archive directory here; actual decompressed bytes are then streamed under
 * hard limits by validateDocxEntries.
 */
export async function preflightDocxArchive(
  input: ArrayBuffer,
  onProgress: (message: string) => void = () => undefined,
): Promise<void> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(input, { checkCRC32: false, createFolders: false });
  } catch {
    fail("This Word document is damaged or is not a valid .docx archive. You can enter the résumé text manually.");
  }
  await validateDocxEntries(Object.values(zip.files), onProgress);
}
