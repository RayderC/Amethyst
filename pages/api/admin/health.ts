import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "../../../lib/opsApi";
import { healthSummary, runHealthCheck } from "../../../lib/health";

/** GET: apps up or down, disk health and recent changes. POST: check again now. Admins only. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await requireAdmin(req, res))) return;
  if (req.method === "POST") await runHealthCheck();
  else if (req.method !== "GET") return res.status(405).end();
  res.setHeader("Cache-Control", "no-store");
  res.json(healthSummary());
}
