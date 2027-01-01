import type { NextApiRequest, NextApiResponse } from "next";
import bcrypt from "bcryptjs";
import db from "../../lib/db";
import { distrustDevices } from "../../lib/devices";
import { passwordProblem, usernameProblem } from "../../lib/accountRules";
import { hashesOf, renameEverywhere, setPasswordEverywhere, type Outcome } from "../../lib/appAccounts";
import { requireUser } from "../../lib/opsApi";
import { checkRateLimit } from "../../lib/rateLimit";

/** PATCH { currentPassword, username?, password? }: change your own login, here and in your apps. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "PATCH") return res.status(405).end();
  const session = await requireUser(req, res);
  if (!session) return;
  const bad = (message: string) => res.status(400).json({ message });
  const { id } = session.user!;
  if (!checkRateLimit(`account:${id}`, 10, 10 * 60_000)) return res.status(429).json({ message: "Too many tries. Wait a few minutes." });

  const { currentPassword, username, password } = req.body ?? {};
  const me = db.prepare("SELECT username, password FROM users WHERE id = ?").get(id) as { username: string; password: string };
  if (typeof currentPassword !== "string" || !(await bcrypt.compare(currentPassword, me.password))) return bad("Your current password isn't right");

  const wanted = typeof username === "string" ? username.trim().toLowerCase() : "";
  const name = wanted && wanted !== me.username ? wanted : null;
  const problem = (name && usernameProblem(name)) || (password ? passwordProblem(password) : null);
  if (problem) return bad(problem);
  if (!name && !password) return bad("Nothing to change");

  const hash = password ? bcrypt.hashSync(password, 10) : null;
  try {
    db.transaction(() => {
      if (name) db.prepare("UPDATE users SET username = ?, given_name = CASE given_name WHEN '' THEN username ELSE given_name END WHERE id = ?").run(name, id);
      if (hash) db.prepare("UPDATE users SET password = ?, token_version = token_version + 1 WHERE id = ?").run(hash, id);
    })();
  } catch { return bad("That username is taken"); }

  // A new password signs out every other device, and they need the second step again. This one stays.
  if (hash) distrustDevices(id, session.user!.d);
  const row = db.prepare("SELECT username, token_version v FROM users WHERE id = ?").get(id) as { username: string; v: number };
  session.user = { ...session.user!, username: row.username, v: row.v };
  await session.save();

  const apps: Outcome[] = [];
  if (name) apps.push(...await renameEverywhere(id, me.username, name));
  if (hash) apps.push(...await setPasswordEverywhere(id, hashesOf(password, hash)));
  res.json({ ok: true, username: row.username, apps });
}
