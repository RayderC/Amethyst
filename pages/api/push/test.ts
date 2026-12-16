import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "../../../lib/opsApi";
import { alertAdmins } from "../../../lib/push";

/** POST: a test alert to your own devices. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  const session = await requireAdmin(req, res);
  if (!session) return;
  const sent = await alertAdmins({ title: "Amethyst test alert", body: "Server alerts reach this device.", url: "/dashboard/system#health", tag: "test" }, session.user!.id);
  res.json({ sent });
}
