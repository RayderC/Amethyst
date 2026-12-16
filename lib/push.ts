// Alerts to admins' phones and browsers (Web Push). The keys are made once and kept in site_config.
import webpush from "web-push";
import db, { getSiteConfig, setSiteConfigKey } from "./db";

export function vapidPublicKey(): string {
  const cfg = getSiteConfig();
  let pub = cfg.VAPID_PUBLIC_KEY, priv = cfg.VAPID_PRIVATE_KEY;
  if (!pub || !priv) {
    const keys = webpush.generateVAPIDKeys();
    pub = keys.publicKey; priv = keys.privateKey;
    setSiteConfigKey("VAPID_PUBLIC_KEY", pub);
    setSiteConfigKey("VAPID_PRIVATE_KEY", priv);
  }
  webpush.setVapidDetails("mailto:alerts@amethyst.invalid", pub, priv);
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

/** Sends to every device an admin turned alerts on for. Devices the push service says are gone are forgotten. */
export async function alertAdmins(a: Alert, onlyUserId?: number): Promise<number> {
  const subs = db.prepare(`
    SELECT p.endpoint, p.p256dh, p.auth FROM push_subscriptions p JOIN users u ON u.id = p.user_id
    WHERE u.is_admin = 1 AND (? IS NULL OR u.id = ?)
  `).all(onlyUserId ?? null, onlyUserId ?? null) as { endpoint: string; p256dh: string; auth: string }[];
  if (!subs.length) return 0;
  vapidPublicKey();
  let sent = 0;
  await Promise.all(subs.map(async s => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(a), { TTL: 24 * 3600, urgency: "high" });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(s.endpoint);
      else console.warn(`[alerts] push failed (${code ?? "no answer"}): ${(e as Error).message}`);
    }
  }));
  return sent;
}
