import printStyles from "./cover-letter-print.css?inline";

function safePrintLink(value: string): string | null {
  try {
    const url = new URL(value);
    return ["https:", "http:", "mailto:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function appendTextWithLinks(container: HTMLElement | DocumentFragment, text: string) {
  const document = container.ownerDocument;
  let offset = 0;
  for (const match of text.matchAll(/(?<!\S)https?:\/\/[^\s<>"']+/gi)) {
    const label = match[0].replace(/[.,;:!?)]+$/, "");
    const href = safePrintLink(label);
    if (!href) continue;
    container.append(text.slice(offset, match.index));
    const link = document.createElement("a");
    link.href = href;
    link.textContent = label;
    container.append(link);
    offset = match.index + label.length;
  }
  container.append(text.slice(offset));
}

function openPrintView(title: string, makeDocument: (document: Document) => HTMLElement): boolean {
  const preview = window.open("", "_blank");
  if (!preview) return false;
  preview.opener = null;

  const document = preview.document;
  document.title = title;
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
  heading.textContent = `${title} print preview`;
  const instructions = document.createElement("p");
  instructions.textContent = "Choose Save as PDF in the print dialog. Turn off headers and footers for a document-only PDF.";
  const printButton = document.createElement("button");
  printButton.type = "button";
  printButton.textContent = "Print / Save as PDF";
  printButton.addEventListener("click", () => preview.print());
  controls.append(heading, instructions, printButton);

  document.body.replaceChildren(controls, makeDocument(document));
  if (document.fonts) {
    printButton.disabled = true;
    void document.fonts.ready.then(() => { printButton.disabled = false; });
  }
  return true;
}

export function openCoverLetterPrintView(draft: string): boolean {
  return openPrintView("Cover Letter", (document) => {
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
        appendTextWithLinks(span, line);
        paragraph.append(span);
      });
      letter.append(paragraph);
    });
    return letter;
  });
}

export function openResumePrintView(renderedMarkdown: HTMLElement): boolean {
  return openPrintView("Tailored Résumé", (document) => {
    const resume = document.createElement("main");
    resume.className = "resume-print";
    resume.setAttribute("aria-label", "Tailored résumé");
    // The résumé preview renders Markdown with raw HTML and remote images disabled.
    for (const child of renderedMarkdown.childNodes) resume.append(document.importNode(child, true));

    for (const element of resume.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,pre")) element.setAttribute("dir", "auto");
    for (const link of resume.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      const href = safePrintLink(link.getAttribute("href") ?? "");
      if (href) link.href = href;
      else link.removeAttribute("href");
    }
    const textNodes = document.createTreeWalker(resume, NodeFilter.SHOW_TEXT);
    const bareLinks: Text[] = [];
    while (textNodes.nextNode()) {
      const node = textNodes.currentNode as Text;
      if (/https?:\/\//i.test(node.data) && !node.parentElement?.closest("a,code")) bareLinks.push(node);
    }
    for (const node of bareLinks) {
      const linked = document.createDocumentFragment();
      appendTextWithLinks(linked, node.data);
      node.replaceWith(linked);
    }
    return resume;
  });
}
