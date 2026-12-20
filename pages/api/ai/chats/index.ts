import type { NextApiRequest, NextApiResponse } from "next";
import db from "../../../../lib/db";
import { requireAdmin } from "../../../../lib/opsApi";

/** The signed-in admin's saved Assistant chats, newest first. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") { res.status(405).end(); return; }
  const session = await requireAdmin(req, res);
  if (!session) return;
  const chats = db
    .prepare("SELECT id, title, model, updated_at FROM ai_chats WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 500")
    .all(session.user!.id);
  res.json({ chats });
}
