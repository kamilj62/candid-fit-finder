import { afterEach, expect, it, vi } from "vitest";
import { openCoverLetterPrintView } from "@/lib/cover-letter-print";

afterEach(() => {
  document.querySelector("iframe")?.remove();
  vi.restoreAllMocks();
});

it("opens an isolated print view and preserves the exact draft text and per-line direction", async () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const preview = frame.contentWindow!;
  vi.spyOn(window, "open").mockReturnValue(preview);
  const print = vi.spyOn(preview, "print").mockImplementation(() => {});
  let finishLoadingFonts: () => void;
  const ready = new Promise<void>((resolve) => { finishLoadingFonts = resolve; });
  Object.defineProperty(preview.document, "fonts", { value: { ready } });
  const names = ["Ame\u0301lie O’Connor", "林小梅", "مريم الحسيني", "प्रज्ञा शर्मा"];
  const draft = `Dear Hiring Team,\r\n\r\nThe draft includes <img src="https://example.test/image"> as literal text.\r\n\r\nSincerely,\r\n${names.join("\r\n")}`;

  expect(openCoverLetterPrintView(draft)).toBe(true);
  expect(window.open).toHaveBeenCalledWith("", "_blank");
  expect(preview.opener).toBeNull();
  const page = preview.document;
  expect(page.title).toBe("Cover Letter");
  expect(page.querySelector("main")?.textContent).toBe(draft);
  expect(page.querySelector("img, script, nav")).toBeNull();
  expect(page.querySelectorAll("main p")).toHaveLength(3);
  expect(Array.from(page.querySelectorAll('main p:last-child [dir="auto"]'), (line) => line.textContent))
    .toEqual(["Sincerely,", ...names]);
  expect(page.head.querySelector("style")).not.toBeNull();
  const button = page.querySelector("button")!;
  button.click();
  expect(print).not.toHaveBeenCalled();
  finishLoadingFonts!();
  await ready;
  button.click();
  expect(print).toHaveBeenCalledOnce();
});

it("reports a blocked print preview", () => {
  vi.spyOn(window, "open").mockReturnValue(null);
  expect(openCoverLetterPrintView("Sincerely,\n林小梅")).toBe(false);
});
