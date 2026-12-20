/**
 * Joins PDF pages into one text with page markers, keeping whole pages until `limit` characters.
 * Tidies the spacing PDF text often comes with.
 */
export function pdfPagesToText(pages: string[], limit: number): { text: string; usedPages: number } {
  let text = "";
  let usedPages = 0;
  for (let i = 0; i < pages.length; i++) {
    const clean = pages[i].replace(/[ \t\u00a0]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    const part = `${text ? "\n\n" : ""}[Page ${i + 1}]\n${clean}`;
    if (text.length + part.length > limit) {
      // A single first page longer than the limit still gives its beginning.
      if (usedPages === 0) { text = part.slice(0, limit).trimStart(); usedPages = 1; }
      break;
    }
    text += part;
    usedPages++;
  }
  // Pages without any words (cover images, scans) leave only markers.
  if (!text.replace(/\[Page \d+\]/g, "").trim()) return { text: "", usedPages: 0 };
  return { text, usedPages };
}
