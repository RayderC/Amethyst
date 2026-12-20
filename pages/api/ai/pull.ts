import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "../../../lib/opsApi";
import { MODEL_NAME_RE, OLLAMA_URL } from "../../../lib/ai";

export const config = { api: { responseLimit: false } };

/**
 * POST { name }: downloads a model, or updates one already installed (only changed parts download).
 * Streams progress as one JSON object per line: { status, total?, completed? }, then { done: true } or { error }.
 * The download carries on in the AI server if this page is closed.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") { res.status(405).end(); return; }
  if (!(await requireAdmin(req, res))) return;
  const name = String(req.body?.name ?? "").trim();
  if (!MODEL_NAME_RE.test(name)) { res.status(400).json({ message: "That isn't a valid model name." }); return; }

  let upstream: Response;
  try {
    upstream = await fetch(`${OLLAMA_URL}/api/pull`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: name, stream: true }),
    });
  } catch {
    res.status(502).json({ message: "The AI server isn't answering." });
    return;
  }
  if (!upstream.ok || !upstream.body) {
    res.status(502).json({ message: (await upstream.text().catch(() => "")) || "The AI server refused the download." });
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Content-Encoding": "none",
    "X-Accel-Buffering": "no",
  });
  let open = true;
  req.on("close", () => { open = false; });
  const send = (o: object) => { if (open) res.write(JSON.stringify(o) + "\n"); };

  const decoder = new TextDecoder();
  let buf = "";
  let failed = false;
  let lastSent = 0;
  try {
    for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let j: { status?: string; total?: number; completed?: number; error?: string };
        try { j = JSON.parse(line); } catch { continue; }
        if (j.error) { failed = true; send({ error: j.error }); continue; }
        // Progress lines come many times a second; a few a second is plenty for the bar.
        const now = Date.now();
        if (j.completed != null && j.completed !== j.total && now - lastSent < 250) continue;
        lastSent = now;
        send({ status: j.status, total: j.total, completed: j.completed });
      }
    }
    if (!failed) send({ done: true });
  } catch (e) {
    send({ error: `Download stopped: ${(e as Error).message}` });
  }
  if (open) res.end();
}
