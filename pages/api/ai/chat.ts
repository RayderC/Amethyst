import type { NextApiRequest, NextApiResponse } from "next";
import db from "../../../lib/db";
import { requireAdmin } from "../../../lib/opsApi";
import { currentModel, getChat, MAX_ATTACHMENT_CHARS, MAX_MESSAGE_CHARS, titleFrom } from "../../../lib/ai";
import { getPending, resolvePending, runAgent } from "../../../lib/aiAgent";

export const config = { api: { responseLimit: false, bodyParser: { sizeLimit: "1mb" } } };

type Body = {
  chatId?: number; message?: string; attachment?: { name?: string; text?: string }; think?: boolean;
  /** Answers what the chat is waiting on: an approval (allow) or a question (answer). */
  decision?: { allow?: boolean; answer?: string };
};

/**
 * POST a message, or a decision on a waiting approval/question. Streams one JSON object per line:
 * chat, assistant_start, think, text, tool, pending, then done or error.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") { res.status(405).end(); return; }
  const session = await requireAdmin(req, res);
  if (!session) return;
  const userId = session.user!.id;
  const body = (req.body ?? {}) as Body;

  const message = String(body.message ?? "").trim();
  const attName = String(body.attachment?.name ?? "").replace(/[<>"\r\n]/g, "").slice(0, 120);
  const attText = String(body.attachment?.text ?? "");
  const decision = body.decision && typeof body.decision === "object" ? body.decision : null;
  if (!decision && !message && !attText) { res.status(400).json({ message: "Type a message." }); return; }
  if (message.length > MAX_MESSAGE_CHARS) { res.status(400).json({ message: "That message is too long." }); return; }
  if (attText.length > MAX_ATTACHMENT_CHARS) { res.status(400).json({ message: `That file is too long (over ${MAX_ATTACHMENT_CHARS.toLocaleString()} characters).` }); return; }

  let chatId = Number(body.chatId) || 0;
  if (chatId && !getChat(chatId, userId)) { res.status(404).json({ message: "Chat not found" }); return; }
  if (decision && (!chatId || !getPending(chatId))) { res.status(409).json({ message: "Nothing is waiting for an answer in this chat." }); return; }

  const model = currentModel();
  if (!chatId) {
    chatId = Number(db.prepare("INSERT INTO ai_chats (user_id, title, model) VALUES (?, ?, ?)").run(userId, titleFrom(message || attName), model).lastInsertRowid);
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Content-Encoding": "none",
    "X-Accel-Buffering": "no",
  });
  const abort = new AbortController();
  let open = true;
  res.on("close", () => { open = false; abort.abort(); });
  const send = (o: object) => { if (open) res.write(JSON.stringify(o) + "\n"); };
  send({ type: "chat", id: chatId, title: getChat(chatId, userId)!.title });

  try {
    let goOn = true;
    if (decision) {
      goOn = await resolvePending(chatId, send, { allow: !!decision.allow, answer: decision.answer });
    } else {
      // A new message while something waits: that approval or question is set aside.
      await resolvePending(chatId, send, { skipped: true });
      const content = attText ? `${message || "Summarize this file."}\n\n<file name="${attName || "file"}">\n${attText}\n</file>` : message;
      db.prepare("INSERT INTO ai_messages (chat_id, role, content, attachment_name) VALUES (?, 'user', ?, ?)").run(chatId, content, attText ? attName || "file" : "");
      db.prepare("UPDATE ai_chats SET updated_at = datetime('now'), model = ? WHERE id = ?").run(model, chatId);
    }
    if (goOn) await runAgent(chatId, send, abort.signal, !!body.think);
    send({ type: "done" });
  } catch (e) {
    if (!abort.signal.aborted) {
      const msg = (e as Error).message || "Something went wrong.";
      send({ type: "error", message: /fetch failed|ECONNREFUSED|ENOTFOUND/i.test(msg) ? "The AI server isn't answering." : msg });
    }
  } finally {
    if (open) res.end();
  }
}
