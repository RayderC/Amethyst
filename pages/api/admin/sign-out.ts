import type { NextApiRequest, NextApiResponse } from "next";
import db from "../../../lib/db";
import { requireAdmin } from "../../../lib/opsApi";
import { signOutApps } from "../../../lib/appAccounts";
import { signOutEverywhere } from "../../../lib/signIns";

/** POST { userId }: signs that person out of every device, here and in every app. Yourself: this device stays signed in here. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") { res.status(405).end(); return; }
  const session = await requireAdmin(req, res);
  if (!session) return;
  const id = Number(req.body?.userId);
  if (!Number.isInteger(id)) { res.status(400).json({ message: "Invalid user" }); return; }
  if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(id)) { res.status(404).json({ message: "User not found" }); return; }
  const v = signOutEverywhere(id, id === session.user!.id ? session.user!.d : undefined);
  if (id === session.user!.id) {
    session.user = { ...session.user!, v };
    await session.save();
  }
  res.json({ ok: true, apps: await signOutApps(id) });
}
