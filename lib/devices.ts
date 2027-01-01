// The browsers each person has signed in with. A long random cookie tells them apart; only its hash is kept here.
// A device that passed the second step isn't asked for it again until it's removed or signed out from elsewhere.
import crypto from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { clientIp } from "./clientIp";
import db from "./db";
import { describeAgent } from "./updateCore";

const COOKIE = "amethyst_device";
/** As long as browsers keep a cookie. Renewed at each sign-in. */
const DAYS = 400;
const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
const tokenOf = (req: NextApiRequest) => { const t = req.cookies[COOKIE]; return t && /^[\w-]{43}$/.test(t) ? t : null; };

export type Device = { id: number; name: string; ip: string | null; at: string; trusted: boolean };

/** Whether this browser already passed this person's second step. */
export function isTrusted(userId: number, req: NextApiRequest): boolean {
  const t = tokenOf(req);
  return !!t && !!db.prepare("SELECT 1 FROM devices WHERE user_id = ? AND token = ? AND trusted = 1").get(userId, hash(t));
}

/** Notes that this browser signed in as this person. `trust`: it just passed the second step, or is setting it up. */
export function rememberDevice(userId: number, req: NextApiRequest, res: NextApiResponse, trust = false): { id: number; name: string; ip: string | null; isNew: boolean } {
  const had = tokenOf(req), token = had ?? crypto.randomBytes(32).toString("base64url");
  const raw = clientIp(req), ip = raw === "local" || raw === "unknown" ? null : raw;
  const name = describeAgent(req.headers["user-agent"]), h = hash(token);
  const isNew = !db.prepare("SELECT 1 FROM devices WHERE user_id = ? AND token = ?").get(userId, h);
  db.prepare(`
    INSERT INTO devices (user_id, token, name, ip, trusted) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, token) DO UPDATE SET name = excluded.name, ip = excluded.ip, trusted = MAX(trusted, excluded.trusted), at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  `).run(userId, h, name, ip, trust ? 1 : 0);
  db.prepare("DELETE FROM devices WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ','now', ?)").run(`-${DAYS} days`);
  const { id } = db.prepare("SELECT id FROM devices WHERE user_id = ? AND token = ?").get(userId, h) as { id: number };
  const https = process.env.SESSION_COOKIE_SECURE === "true" || String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() === "https";
  const before = res.getHeader("set-cookie");
  res.setHeader("set-cookie", [...(Array.isArray(before) ? before : before ? [String(before)] : []),
    `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${https ? "; Secure" : ""}`]);
  return { id, name, ip, isNew };
}

export const listDevices = (userId: number): Device[] =>
  (db.prepare("SELECT id, name, ip, at, trusted FROM devices WHERE user_id = ? ORDER BY at DESC").all(userId) as (Omit<Device, "trusted"> & { trusted: number })[]).map(d => ({ ...d, trusted: !!d.trusted }));

/** Signs the device out, and makes it a new one if it comes back. */
export const removeDevice = (userId: number, id: number) => db.prepare("DELETE FROM devices WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;

/** Ask every device but `except` for the second step again. They stay known, so signing back in isn't a "new device". */
export const distrustDevices = (userId: number, except?: number) => { db.prepare("UPDATE devices SET trusted = 0 WHERE user_id = ? AND id IS NOT ?").run(userId, except ?? null); };
