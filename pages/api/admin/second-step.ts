import type { NextApiRequest, NextApiResponse } from "next";
import { syncLock } from "../../../lib/appAccounts";
import db from "../../../lib/db";
import { requireAdmin } from "../../../lib/opsApi";
import { alertUser } from "../../../lib/push";
import { removeSecondStep } from "../../../lib/secondStep";

/** POST { userId }: turns someone's second step off, for when they've lost their phone. Your own is on the Account page. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  const session = await requireAdmin(req, res);
  if (!session) return;
  const id = Number(req.body?.userId);
  if (id === session.user!.id) return res.status(400).json({ message: "Turn your own off on your Account page" });
  if (!Number.isInteger(id) || !db.prepare("SELECT 1 FROM users WHERE id = ?").get(id)) return res.status(404).json({ message: "User not found" });
  removeSecondStep(id);
  void alertUser(id, { title: "Your second step is off", body: `${session.user!.username} turned it off for you. Set it up again on your Account page.`, url: "/account#second-step", tag: "second-step" });
  await syncLock(id);
  res.json({ ok: true });
}
