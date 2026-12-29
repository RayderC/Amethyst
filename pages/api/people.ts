import type { NextApiRequest, NextApiResponse } from "next";
import bcrypt from "bcryptjs";
import db from "../../lib/db";
import { requireAdmin } from "../../lib/opsApi";
import { addToApp, borrowHash, changeInApp, changeOther, dismissJob, hashesOf, linkOther, overview, readPick, removeFromApp, type Outcome, type Pick } from "../../lib/appAccounts";
import { saveAccess } from "../../lib/appAccess";
import { isAppKey } from "../../lib/linkedApps";
import { passwordProblem, usernameProblem } from "../../lib/accountRules";

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** GET: everyone, with their account in each app, and accounts that aren't linked to anyone. POST { action, … }: change one. Admins only. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await requireAdmin(req, res))) return;
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") return res.json(await overview());
  if (req.method !== "POST") return res.status(405).end();

  const b = req.body ?? {};
  const bad = (message: string) => res.status(400).json({ message });
  const done = (o: Outcome) => (o.ok ? res.json({ ok: true, message: o.message }) : bad(o.message));

  if (b.action === "dismiss") { dismissJob(Number(b.id)); return res.json({ ok: true }); }

  // One person's account in one app.
  if (["add", "remove", "change", "access", "link"].includes(b.action)) {
    const userId = Number(b.userId);
    if (!Number.isInteger(userId) || !db.prepare("SELECT 1 FROM users WHERE id = ?").get(userId)) return bad("That person isn't in Amethyst any more.");
    if (b.action === "link") {
      const pick = readPick(b.account);
      return pick ? done(await linkOther(userId, pick)) : bad("Pick an account to link");
    }
    if (!isAppKey(b.app)) return bad("Unknown app");
    const name = text(b.username).toLowerCase();
    if (name) { const p = usernameProblem(name); if (p) return bad(p); }
    if (b.action === "add") return done(await addToApp(userId, b.app, text(b.role) || "user", name || undefined));
    if (b.action === "remove") return done(await removeFromApp(userId, b.app));
    if (b.action === "change") return name || text(b.role) ? done(await changeInApp(userId, b.app, { role: text(b.role) || undefined, username: name || undefined })) : bad("Nothing to change");
    const problem = saveAccess(userId, b.app, { access: b.allowed === false ? "off" : "existing" });
    return problem ? bad(problem) : res.json({ ok: true });
  }

  // An account nobody in Amethyst has.
  if (b.action === "other") {
    const pick = readPick(b.account);
    if (!pick) return bad("Unknown account");
    if (b.do === "delete") return done(await changeOther(pick, { action: "delete" }));
    if (b.do === "signOut") return done(await changeOther(pick, { action: "update", signOut: true }));
    if (b.do !== "edit") return bad("Unknown action");
    const change: Record<string, unknown> = { action: "update" };
    const name = text(b.username).toLowerCase();
    if (name) { const p = usernameProblem(name); if (p) return bad(p); change.username = name; }
    if (text(b.role)) Object.assign(change, { role: text(b.role), roleAt: Date.now() });
    if (b.password) {
      const p = passwordProblem(b.password);
      if (p) return bad(p);
      const h = hashesOf(b.password, bcrypt.hashSync(b.password, 10));
      change.hash = pick.app === "voidbox" ? h.scrypt : h.bcrypt;
    }
    return Object.keys(change).length > 1 ? done(await changeOther(pick, change)) : bad("Nothing to change");
  }

  // Give someone who only has app accounts an Amethyst account, linked to them.
  if (b.action === "adopt") {
    const picks = (Array.isArray(b.accounts) ? b.accounts.map(readPick) : []) as (Pick | null)[];
    if (!picks.length || picks.length > 20 || picks.some(p => !p)) return bad("Unknown account");
    const name = text(b.username).toLowerCase();
    const p = usernameProblem(name) ?? (b.password ? passwordProblem(b.password) : null);
    if (p) return bad(p);
    if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(name)) return bad(`There's already someone called "${name}" in Amethyst. Link the account to them instead, or pick another username.`);
    const hash = b.password ? bcrypt.hashSync(b.password, 10) : await borrowHash(picks as Pick[]);
    if (!hash) return bad("Type a password for them: the one they use there can't be carried over.");
    let id: number;
    try { id = Number(db.prepare("INSERT INTO users (username, password, is_admin) VALUES (?, ?, 0)").run(name, hash).lastInsertRowid); }
    catch { return bad("That username is taken"); }
    const out = await Promise.all((picks as Pick[]).map(x => linkOther(id, x)));
    const failed = out.filter(o => !o.ok);
    if (failed.length === out.length) {
      db.prepare("DELETE FROM users WHERE id = ?").run(id);
      return bad(failed[0].message);
    }
    return res.json({ ok: true, id, message: failed.map(o => `${o.name}: ${o.message}`).join(" ") });
  }
  return bad("Unknown action");
}
