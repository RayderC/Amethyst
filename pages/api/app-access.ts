import type { NextApiRequest, NextApiResponse } from "next";
import db from "../../lib/db";
import { requireAdmin } from "../../lib/opsApi";
import { accessFor, saveAccess } from "../../lib/appAccess";

/** GET ?userId: what that person gets in each app. PUT { userId, app, access?, role?, appUsername? }: change one app. Admins only. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await requireAdmin(req, res))) return;
  const userId = Number(req.method === "GET" ? req.query.userId : req.body?.userId);
  if (!Number.isInteger(userId) || !db.prepare("SELECT 1 FROM users WHERE id = ?").get(userId)) {
    return res.status(404).json({ message: "User not found" });
  }
  if (req.method === "PUT") {
    const { app, access, role, appUsername } = req.body ?? {};
    const problem = saveAccess(userId, app, { access, role, appUsername });
    if (problem) return res.status(400).json({ message: problem });
  } else if (req.method !== "GET") return res.status(405).end();
  res.setHeader("Cache-Control", "no-store");
  res.json(accessFor(userId));
}
