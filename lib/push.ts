// Alerts to people's phones and browsers (Web Push): about the server to admins, about their own account to anyone. The keys are made once and kept in site_config.
import webpush from "web-push";
import db, { getSiteConfig, setSiteConfigKey } from "./db";

/** Push services want a contact address. Apple refuses ones ending in .invalid (403 BadJwtToken), so iPhones get nothing. */
const CONTACT = "mailto:alerts@example.com";

export function vapidPublicKey(): string {
  const cfg = getSiteConfig();
  let pub = cfg.VAPID_PUBLIC_KEY, priv = cfg.VAPID_PRIVATE_KEY;
  if (!pub || !priv) {
    const keys = webpush.generateVAPIDKeys();
    pub = keys.publicKey; priv = keys.privateKey;
    setSiteConfigKey("VAPID_PUBLIC_KEY", pub);
    setSiteConfigKey("VAPID_PRIVATE_KEY", priv);
  }
  webpush.setVapidDetails(CONTACT, pub, priv);
  return pub;
}

// Only real browser push services, so nobody can make this server send signed requests elsewhere.
const PUSH_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", "push.services.mozilla.com", "notify.windows.com", "push.apple.com"];
export function isPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length > 2000) return false;
  try {
    const u = new URL(endpoint);
    const h = u.hostname.toLowerCase();
    return u.protocol === "https:" && PUSH_HOSTS.some(p => h === p || h.endsWith(`.${p}`));
  } catch { return false; }
}

export type Alert = { title: string; body: string; url?: string; tag?: string };

type Sub = { endpoint: string; p256dh: string; auth: string };

/** To every device an admin turned alerts on for. */
export const alertAdmins = (a: Alert) =>
  send(a, db.prepare("SELECT p.endpoint, p.p256dh, p.auth FROM push_subscriptions p JOIN users u ON u.id = p.user_id WHERE u.is_admin = 1").all() as Sub[]);

/** To one person's own devices. */
export const alertUser = (userId: number, a: Alert) =>
  send(a, db.prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?").all(userId) as Sub[]);

/** Devices the push service says are gone are forgotten. Returns how many were reached. */
async function send(a: Alert, subs: Sub[]): Promise<number> {
  if (!subs.length) return 0;
  vapidPublicKey();
  let sent = 0;
  await Promise.all(subs.map(async s => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(a), { TTL: 24 * 3600, urgency: "high" });
      sent++;
    } catch (e) {
      const { statusCode: code, body } = e as { statusCode?: number; body?: string };
      if (code === 404 || code === 410) db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(s.endpoint);
      else console.warn(`[alerts] push failed (${code ?? "no answer"}): ${(body || (e as Error).message).slice(0, 200)}`);
    }
  }));
  return sent;
}
