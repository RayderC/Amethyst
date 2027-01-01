import type { NextApiRequest, NextApiResponse } from "next";
import db from "../../../lib/db";
import { requireUser } from "../../../lib/opsApi";
import { isPushEndpoint, vapidPublicKey } from "../../../lib/push";

export const config = { api: { bodyParser: { sizeLimit: "8kb" } } };

/** Alerts on this device: about your account, and about the server if you're an admin. GET ?endpoint=: the key to subscribe with, and whether this device is on. POST/DELETE: turn on/off. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await requireUser(req, res);
  if (!session) return;
  const uid = session.user!.id;
  if (req.method === "GET") {
    const ep = typeof req.query.endpoint === "string" ? req.query.endpoint : "";
    const on = !!ep && !!db.prepare("SELECT 1 FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").get(ep, uid);
    const devices = (db.prepare("SELECT COUNT(*) c FROM push_subscriptions WHERE user_id = ?").get(uid) as { c: number }).c;
    return res.json({ publicKey: vapidPublicKey(), on, devices });
  }
  const { endpoint, keys } = req.body ?? {};
  if (req.method === "POST") {
    if (!isPushEndpoint(endpoint)) return res.status(400).json({ message: "That browser's push service isn't supported" });
    if (typeof keys?.p256dh !== "string" || typeof keys?.auth !== "string" || keys.p256dh.length > 300 || keys.auth.length > 300) {
      return res.status(400).json({ message: "Invalid subscription" });
    }
    db.prepare("INSERT OR REPLACE INTO push_subscriptions (endpoint, user_id, p256dh, auth) VALUES (?, ?, ?, ?)").run(endpoint, uid, keys.p256dh, keys.auth);
    return res.json({ ok: true });
  }
  if (req.method === "DELETE") {
    if (typeof endpoint === "string") db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").run(endpoint, uid);
    return res.json({ ok: true });
  }
  res.status(405).end();
}
