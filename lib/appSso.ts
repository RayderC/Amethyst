// Whether each linked app has "Sign in with Amethyst" turned on, so its Hub tile can sign you straight in.
import type { LinkedApp } from "./linkedApps";
import { reachableUrl } from "./health";
import { signVia } from "./ssoCore";

const cache = new Map<string, { on: boolean; at: number }>();
const FRESH_MS = 5 * 60 * 1000;

async function ssoOn(url: string): Promise<boolean> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.on;
  let on = false;
  try {
    const r = await fetch(`${reachableUrl(url).replace(/\/+$/, "")}/api/sso`, { redirect: "manual", signal: AbortSignal.timeout(3000), headers: { Accept: "application/json" } });
    if (r.ok) on = (await r.json() as { enabled?: unknown })?.enabled === true;
    else await r.body?.cancel().catch(() => {});
  } catch { /* not reachable from here: just open the app */ }
  cache.set(url, { on, at: Date.now() });
  return on;
}

/**
 * The apps, each with `openUrl`: through the app's Amethyst sign-in when it has one, else the app itself.
 * `me` is the address Amethyst is being used at; signed with the shared secret, it tells each app where Amethyst
 * lives now, so moving Amethyst to a new domain needs no change in the apps.
 */
export async function withSignIn(apps: LinkedApp[], me?: { origin: string; secret: string }): Promise<(LinkedApp & { sso: boolean; openUrl: string })[]> {
  const via = me ? `&${new URLSearchParams({ via: me.origin, vsig: signVia(me.secret, me.origin) })}` : "";
  return Promise.all(apps.map(async a => {
    const sso = !a.hidden && await ssoOn(a.url);
    return { ...a, sso, openUrl: sso ? `${a.url.replace(/\/+$/, "")}/api/sso?start=1${via}` : a.url };
  }));
}
