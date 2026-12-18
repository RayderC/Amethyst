import type { NextApiRequest, NextApiResponse } from "next";
import { getApiSession } from "../../../lib/auth";
import { checkCsrf } from "../../../lib/csrf";
import { getLinkedApps, isAppKey, saveLinkedApp } from "../../../lib/linkedApps";
import { httpUrl } from "../../../lib/url";
import { withSignIn } from "../../../lib/appSso";
import { accessFor } from "../../../lib/appAccess";
import { getSiteConfig } from "../../../lib/db";
import { amethystOrigin, isGoodSecret, originFrom } from "../../../lib/ssoCore";

/** GET: the linked apps (anyone signed in), each with the address that signs you in through Amethyst when the app can. PUT { key, url?, hidden? }: change one (admins). */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getApiSession(req, res);
  if (!session.user) return res.status(401).json({ message: "Unauthorized" });
  if (req.method === "GET") {
    // People other than admins don't see apps an admin turned off for them. Admins see everything, to manage it.
    const off = session.user.isAdmin ? new Set<string>() : new Set(accessFor(session.user.id).filter(a => a.access === "off").map(a => a.app));
    const secret = getSiteConfig().sso_secret, origin = amethystOrigin(originFrom(n => req.headers[n]));
    const me = origin && isGoodSecret(secret) ? { origin, secret } : undefined;
    return res.json(await withSignIn(getLinkedApps().filter(a => !off.has(a.key)), me));
  }
  if (req.method !== "PUT") return res.status(405).end();
  if (!checkCsrf(req)) return res.status(403).json({ message: "Forbidden" });
  if (!session.user.isAdmin) return res.status(403).json({ message: "Forbidden" });
  const { key, url, hidden } = req.body ?? {};
  if (!isAppKey(key)) return res.status(400).json({ message: "Unknown app" });
  let clean: string | undefined;
  if (url !== undefined) {
    if (url === "" || url === null) clean = "";
    else {
      const u = httpUrl(url);
      if (!u) return res.status(400).json({ message: "The address needs to start with http:// or https://" });
      clean = u.replace(/\/+$/, "");
    }
  }
  saveLinkedApp(key, { url: clean, hidden: typeof hidden === "boolean" ? hidden : undefined });
  res.json(getLinkedApps());
}
