// Signing someone in, sign-in history, alerts about odd sign-ins, and "sign out everywhere".
import type { IronSession } from "iron-session";
import type { NextApiRequest, NextApiResponse } from "next";
import { clientIp } from "./clientIp";
import db from "./db";
import { distrustDevices, rememberDevice } from "./devices";
import { alertAdmins, alertUser } from "./push";
import type { SessionData } from "./auth";
import { describeAgent } from "./updateCore";

/** What went wrong, or "" for a sign-in that worked. */
export type Miss = "password" | "code" | "passkey";
export type SignIn = { at: string; ip: string | null; device: string; ok: boolean; why: string };

/** Wrong tries in a row that set off an alert. The second number is for someone who keeps going. */
const ALERT_AT = [5, 25];

/** Kept to the last 50 per person. Failed tries are recorded too, so you can spot someone guessing. */
export function recordSignIn(userId: number, req: NextApiRequest, miss: Miss | "" = "") {
  try {
    const ip = clientIp(req), device = describeAgent(req.headers["user-agent"]);
    db.prepare("INSERT INTO sign_ins (user_id, ip, device, ok, why) VALUES (?, ?, ?, ?, ?)")
      .run(userId, ip && ip !== "local" && ip !== "unknown" ? ip : null, device, miss ? 0 : 1, miss);
    db.prepare("DELETE FROM sign_ins WHERE user_id = ? AND id NOT IN (SELECT id FROM sign_ins WHERE user_id = ? ORDER BY id DESC LIMIT 50)").run(userId, userId);
    if (miss) warn(userId, miss, device, ip);
  } catch (e) {
    console.warn("[sign-ins]", (e as Error).message);
  }
}

function warn(userId: number, miss: Miss, device: string, ip: string) {
  const { n } = db.prepare(`
    SELECT COUNT(*) n FROM sign_ins WHERE user_id = @id AND ok = 0 AND at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')
      AND id > COALESCE((SELECT MAX(id) FROM sign_ins WHERE user_id = @id AND ok = 1), 0)
  `).get({ id: userId }) as { n: number };
  if (!ALERT_AT.includes(n)) return;
  const { username, is_admin } = db.prepare("SELECT username, is_admin FROM users WHERE id = ?").get(userId) as { username: string; is_admin: number };
  const from = `The last one was from ${device} (${ip}).`;
  // Past the password already: that's worse than someone guessing.
  const body = miss === "password" ? `${n} wrong passwords in a row. ${from}` : `Someone has the right password but not the second step. ${from} If it isn't you, change your password.`;
  void alertUser(userId, { title: "Someone is trying to sign in as you", body, url: "/account#sign-ins", tag: "sign-in-tries" });
  if (!is_admin) void alertAdmins({ title: `Someone is trying to sign in as ${username}`, body: `${n} wrong tries in a row. ${from}`, url: "/dashboard/users", tag: `sign-in-tries-${userId}` });
}

/** Signs this browser in. `trust`: it passed the second step. `quiet`: a brand new account, so nothing to warn about. */
export async function startSession(req: NextApiRequest, res: NextApiResponse, session: IronSession<SessionData>, userId: number, o: { trust?: boolean; quiet?: boolean } = {}) {
  const u = db.prepare("SELECT id, username, is_admin, token_version v FROM users WHERE id = ?").get(userId) as { id: number; username: string; is_admin: number; v: number };
  const d = rememberDevice(userId, req, res, o.trust);
  session.user = { id: u.id, username: u.username, isAdmin: u.is_admin === 1, v: u.v, d: d.id };
  delete session.half;
  await session.save();
  recordSignIn(userId, req);
  if (d.isNew && !o.quiet) {
    void alertUser(userId, { title: "New device signed in", body: `${d.name}${d.ip ? ` (${d.ip})` : ""} signed in to your account. If it wasn't you, remove it and change your password.`, url: "/account#devices", tag: `device-${d.id}` });
  }
}

export function listSignIns(userId: number, limit = 20): SignIn[] {
  return (db.prepare("SELECT at, ip, device, ok, why FROM sign_ins WHERE user_id = ? ORDER BY id DESC LIMIT ?").all(userId, limit) as { at: string; ip: string | null; device: string; ok: number; why: string }[])
    .map(r => ({ ...r, ok: !!r.ok }));
}

/** Ends every session this person has. Returns the new version, so the caller can keep its own session and device. */
export function signOutEverywhere(userId: number, keepDevice?: number): number {
  db.prepare("UPDATE users SET token_version = token_version + 1 WHERE id = ?").run(userId);
  distrustDevices(userId, keepDevice);
  return (db.prepare("SELECT token_version v FROM users WHERE id = ?").get(userId) as { v: number }).v;
}
