import printStyles from "./cover-letter-print.css?inline";

export function openCoverLetterPrintView(draft: string): boolean {
  const preview = window.open("", "_blank");
  if (!preview) return false;
  preview.opener = null;

  const document = preview.document;
  document.title = "Cover Letter";
  document.documentElement.lang = "en";

  const viewport = document.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  const style = document.createElement("style");
  style.textContent = printStyles;
  document.head.append(viewport, style);

  const controls = document.createElement("header");
  controls.className = "print-controls";
  const heading = document.createElement("h1");
  heading.textContent = "Cover letter print preview";
  const instructions = document.createElement("p");
  instructions.textContent = "Choose Save as PDF in the print dialog. Turn off headers and footers for a letter-only PDF.";
  const printButton = document.createElement("button");
  printButton.type = "button";
  printButton.textContent = "Print / Save as PDF";
  printButton.addEventListener("click", () => preview.print());
  controls.append(heading, instructions, printButton);

  const letter = document.createElement("main");
  letter.className = "cover-letter";
  letter.setAttribute("aria-label", "Cover letter");
  // Preserve the draft's text while giving each line its own writing direction.
  const paragraphs = draft.split(/(\r?\n(?:[^\S\r\n]*\r?\n)+)/);
  paragraphs.forEach((text, index) => {
    if (index % 2 === 1) {
      letter.append(text);
      return;
    }
    const paragraph = document.createElement("p");
    text.split(/(\r\n|\r|\n)/).forEach((line, lineIndex) => {
      if (lineIndex % 2 === 1) {
        paragraph.append(line);
        return;
      }
      const span = document.createElement("span");
      span.dir = "auto";
      span.textContent = line;
      paragraph.append(span);
    });
    letter.append(paragraph);
  });

  document.body.replaceChildren(controls, letter);
  if (document.fonts) {
    printButton.disabled = true;
    void document.fonts.ready.then(() => { printButton.disabled = false; });
  }
  return true;
}
