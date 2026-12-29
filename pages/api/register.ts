import type { NextApiRequest, NextApiResponse } from "next";
import db from "../../lib/db";
import bcrypt from "bcryptjs";
import { getApiSession } from "../../lib/auth";
import { checkCsrf } from "../../lib/csrf";
import { passwordProblem, usernameProblem } from "../../lib/accountRules";
import { addToApp, hashesOf } from "../../lib/appAccounts";
import { isAppKey } from "../../lib/linkedApps";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.status(405).end();
    return;
  }

  if (!checkCsrf(req)) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const session = await getApiSession(req, res);
  if (!session.user?.isAdmin) {
    res.status(403).json({ message: "Only an administrator may create accounts" });
    return;
  }

  // apps: [{ app, role }], the apps to make accounts in too.
  const { username, password, isAdmin, apps } = req.body ?? {};
  if (typeof username !== "string" || !username.trim() || !password) {
    res.status(400).json({ message: "Missing field(s)" });
    return;
  }
  const name = username.trim().toLowerCase();
  const problem = usernameProblem(name) ?? passwordProblem(password);
  if (problem) { res.status(400).json({ message: problem }); return; }
  const wanted = (Array.isArray(apps) ? apps : []) as { app?: unknown; role?: unknown }[];

  const hash = bcrypt.hashSync(password, 10);
  let id: number;
  try {
    const stmt = db.prepare("INSERT INTO users (username, password, is_admin) VALUES (?, ?, ?)");
    id = Number(stmt.run(name, hash, isAdmin ? 1 : 0).lastInsertRowid);
  } catch {
    res.status(400).json({ message: "Username already exists" });
    return;
  }
  const hashes = hashesOf(password, hash);
  const out = await Promise.all(wanted.flatMap(w => isAppKey(w?.app) ? [addToApp(id, w.app, typeof w.role === "string" && w.role ? w.role : "user", undefined, hashes)] : []));
  res.json({ ok: true, id, apps: out });
}
