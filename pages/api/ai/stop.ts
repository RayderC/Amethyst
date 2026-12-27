import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "../../../lib/opsApi";
import { getChat } from "../../../lib/ai";
import { stopRun } from "../../../lib/aiRuns";

/** POST { chatId } stops the reply being written. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") { res.status(405).end(); return; }
  const session = await requireAdmin(req, res);
  if (!session) return;
  const id = Number(req.body?.chatId) || 0;
  if (!getChat(id, session.user!.id)) { res.status(404).json({ message: "Chat not found" }); return; }
  await stopRun(id);
  res.json({ ok: true });
}
