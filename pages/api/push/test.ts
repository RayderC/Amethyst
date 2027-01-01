import type { NextApiRequest, NextApiResponse } from "next";
import { requireUser } from "../../../lib/opsApi";
import { alertUser } from "../../../lib/push";

/** POST: a test alert to your own devices. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  const session = await requireUser(req, res);
  if (!session) return;
  const sent = await alertUser(session.user!.id, { title: "Amethyst test alert", body: "Alerts reach this device.", url: session.user!.isAdmin ? "/dashboard/system#health" : "/account", tag: "test" });
  res.json({ sent });
}
