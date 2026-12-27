import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "../../../lib/opsApi";
import { serverCommandsOn, setServerCommands } from "../../../lib/ai";

/** GET the Assistant's switches, PUT { serverCommands } to change them. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await requireAdmin(req, res))) return;
  if (req.method === "PUT") {
    if (!String(req.headers["content-type"] ?? "").startsWith("application/json") || typeof req.body?.serverCommands !== "boolean") {
      res.status(400).json({ message: "Send serverCommands as true or false." });
      return;
    }
    setServerCommands(req.body.serverCommands);
  } else if (req.method !== "GET") { res.status(405).end(); return; }
  res.json({ serverCommands: serverCommandsOn() });
}
