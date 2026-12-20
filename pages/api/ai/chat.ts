import type { NextApiRequest, NextApiResponse } from "next";
import db from "../../../lib/db";
import { requireAdmin } from "../../../lib/opsApi";
import {
  currentModel, getChat, MAX_ATTACHMENT_CHARS, MAX_MESSAGE_CHARS, NUM_CTX, OLLAMA_URL, titleFrom, trimHistory, type ChatMsg,
} from "../../../lib/ai";

export const config = { api: { responseLimit: false, bodyParser: { sizeLimit: "1mb" } } };

type Body = { chatId?: number; message?: string; attachment?: { name?: string; text?: string }; think?: boolean };

/**
 * POST { chatId?, message, attachment?: { name, text }, think? }: saves the message, asks the model and streams the answer
 * as one JSON object per line: { type: "chat", id, title } first, then { type: "think" | "text", t }, then
 * { type: "done" } or { type: "error", message }. The answer is saved, also when the person presses Stop.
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
  if (!message && !attText) { res.status(400).json({ message: "Type a message." }); return; }
  if (message.length > MAX_MESSAGE_CHARS) { res.status(400).json({ message: "That message is too long." }); return; }
  if (attText.length > MAX_ATTACHMENT_CHARS) {
    res.status(400).json({ message: `That file is too long (over ${MAX_ATTACHMENT_CHARS.toLocaleString()} characters). Paste the part you need.` });
    return;
  }

  let chatId = Number(body.chatId) || 0;
  if (chatId && !getChat(chatId, userId)) { res.status(404).json({ message: "Chat not found" }); return; }

  const model = currentModel();
  const content = attText
    ? `${message || "Summarize this file."}\n\n<file name="${attName || "file"}">\n${attText}\n</file>`
    : message;

  if (!chatId) {
    chatId = Number(db.prepare("INSERT INTO ai_chats (user_id, title, model) VALUES (?, ?, ?)").run(userId, titleFrom(message || attName), model).lastInsertRowid);
  }
  db.prepare("INSERT INTO ai_messages (chat_id, role, content, attachment_name) VALUES (?, 'user', ?, ?)").run(chatId, content, attText ? attName || "file" : "");
  db.prepare("UPDATE ai_chats SET updated_at = datetime('now'), model = ? WHERE id = ?").run(model, chatId);
  const chat = getChat(chatId, userId)!;

  const history = db.prepare("SELECT role, content FROM ai_messages WHERE chat_id = ? ORDER BY id").all(chatId) as ChatMsg[];
  const messages = trimHistory(history);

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
  send({ type: "chat", id: chatId, title: chat.title });

  const ask = (withThink: boolean) =>
    fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: abort.signal,
      body: JSON.stringify({
        model, messages, stream: true,
        // Thinking is slow on the CPU, so it is off unless asked for.
        ...(withThink ? { think: !!body.think } : {}),
        options: { num_ctx: NUM_CTX },
      }),
    });

  let answer = "";
  try {
    let upstream = await ask(true);
    if (upstream.status === 400) {
      // Models without a thinking mode refuse the think option: ask again without it.
      const err = await upstream.text();
      if (/think/i.test(err)) upstream = await ask(false);
      else throw new Error(err);
    }
    if (upstream.status === 404) throw new Error(`The model "${model}" isn't downloaded. Open Models to get it.`);
    if (!upstream.ok || !upstream.body) throw new Error((await upstream.text().catch(() => "")) || `AI server answered ${upstream.status}`);

    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let j: { message?: { content?: string; thinking?: string }; error?: string };
        try { j = JSON.parse(line); } catch { continue; }
        if (j.error) throw new Error(j.error);
        if (j.message?.thinking) send({ type: "think", t: j.message.thinking });
        if (j.message?.content) { answer += j.message.content; send({ type: "text", t: j.message.content }); }
      }
    }
    send({ type: "done" });
  } catch (e) {
    if (!abort.signal.aborted) {
      const msg = (e as Error).message || "Something went wrong.";
      send({ type: "error", message: /fetch failed|ECONNREFUSED|ENOTFOUND/i.test(msg) ? "The AI server isn't answering." : msg });
    }
  } finally {
    if (answer.trim()) {
      db.prepare("INSERT INTO ai_messages (chat_id, role, content) VALUES (?, 'assistant', ?)").run(chatId, answer);
      db.prepare("UPDATE ai_chats SET updated_at = datetime('now') WHERE id = ?").run(chatId);
    }
    if (open) res.end();
  }
}
