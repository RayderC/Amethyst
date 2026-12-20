import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "../../../lib/opsApi";
import { MAX_ATTACHMENT_CHARS } from "../../../lib/ai";
import { pdfPagesToText } from "../../../lib/pdfText";

/** Biggest PDF accepted (bytes). */
const MAX_PDF_BYTES = 25 * 1024 * 1024;

export const config = { api: { bodyParser: false } };

/**
 * POST a PDF as the raw request body: returns { text, pages, usedPages } with as many whole pages as fit
 * in one Assistant message. Nothing is stored.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") { res.status(405).end(); return; }
  if (!(await requireAdmin(req, res))) return;

  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const c of req as AsyncIterable<Buffer>) {
      size += c.length;
      if (size > MAX_PDF_BYTES) { res.status(413).json({ message: "That PDF is over 25 MB." }); return; }
      chunks.push(c);
    }
  } catch {
    res.status(400).json({ message: "The upload was cut off." });
    return;
  }
  const buf = Buffer.concat(chunks);
  if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") { res.status(400).json({ message: "That file isn't a PDF." }); return; }

  try {
    const { getDocumentProxy, extractText } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    const out = pdfPagesToText(text as string[], MAX_ATTACHMENT_CHARS);
    if (!out.text.trim()) {
      res.status(422).json({ message: "This PDF has no text to read. It's probably scanned pictures of pages." });
      return;
    }
    res.json({ text: out.text, pages: totalPages, usedPages: out.usedPages });
  } catch (e) {
    const m = (e as Error).message || "";
    res.status(422).json({ message: /password/i.test(m) ? "That PDF is password-protected." : "Couldn't read that PDF." });
  }
}
