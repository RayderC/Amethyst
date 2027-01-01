import type { NextApiRequest, NextApiResponse } from "next";
import { requireUser } from "../../lib/opsApi";
import { signOutApps } from "../../lib/appAccounts";
import { listSignIns, signOutEverywhere } from "../../lib/signIns";

/** GET: your recent sign-ins. POST: sign out every other device and keep this one. The apps are signed out on every device. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await requireUser(req, res);
  if (!session) return;
  const user = session.user!;
  if (req.method === "GET") { res.json(listSignIns(user.id)); return; }
  if (req.method === "POST") {
    session.user = { ...user, v: signOutEverywhere(user.id, user.d) };
    await session.save();
    res.json({ ok: true, apps: await signOutApps(user.id) });
    return;
  }
  res.status(405).end();
}
