import type { NextApiRequest, NextApiResponse } from "next";
import db from "../../../../lib/db";
import { one, requireAdmin } from "../../../../lib/opsApi";
import { deleteChat, getChat } from "../../../../lib/ai";

/** GET a chat with its messages, PATCH { title } to rename it, DELETE to remove it. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await requireAdmin(req, res);
  if (!session) return;
  const id = Number(one(req.query.id));
  const chat = Number.isInteger(id) ? getChat(id, session.user!.id) : undefined;
  if (!chat) { res.status(404).json({ message: "Chat not found" }); return; }

  if (req.method === "GET") {
    const messages = db
      .prepare("SELECT id, role, content, attachment_name, created_at FROM ai_messages WHERE chat_id = ? ORDER BY id")
      .all(id);
    res.json({ chat, messages });
  } else if (req.method === "PATCH") {
    const title = String(req.body?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    if (!title) { res.status(400).json({ message: "Give the chat a name." }); return; }
    db.prepare("UPDATE ai_chats SET title = ? WHERE id = ?").run(title, id);
    res.json({ ok: true });
  } else if (req.method === "DELETE") {
    deleteChat(id);
    res.json({ ok: true });
  } else res.status(405).end();
}
