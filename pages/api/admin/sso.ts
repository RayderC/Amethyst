import type { NextApiRequest, NextApiResponse } from "next";
import { getSiteConfig, setSiteConfigKey } from "../../../lib/db";
import { onlyThroughAmethyst, syncLocks } from "../../../lib/appAccounts";
import { requireAdmin } from "../../../lib/opsApi";
import { isGoodSecret, newSecret } from "../../../lib/ssoCore";

/**
 * GET: the shared secret (admins only, to paste into the other apps). POST: make a new one. DELETE: turn shared login off.
 * PUT { onlyAmethyst }: whether people with a second step can only sign in to the apps through here.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await requireAdmin(req, res))) return;
  const good = isGoodSecret(getSiteConfig().sso_secret);
  const only = async (on: boolean) => { setSiteConfigKey("apps_only_amethyst", on ? "1" : ""); await syncLocks(); };
  if (req.method === "POST") {
    // With a new secret the button stops working until it's pasted into each app, and for them it's the only way in.
    if (onlyThroughAmethyst()) return res.status(400).json({ message: "Turn off \"Apps only through Amethyst\" first, or people could be locked out of the apps." });
    setSiteConfigKey("sso_secret", newSecret());
  } else if (req.method === "DELETE") {
    // Passwords go back first, while the apps still listen.
    if (onlyThroughAmethyst()) await only(false);
    setSiteConfigKey("sso_secret", "");
  } else if (req.method === "PUT") {
    if (typeof req.body?.onlyAmethyst !== "boolean") return res.status(400).json({ message: "On or off" });
    if (req.body.onlyAmethyst && !good) return res.status(400).json({ message: "Turn on shared login first" });
    await only(req.body.onlyAmethyst);
  }
  else if (req.method !== "GET") return res.status(405).end();
  const s = getSiteConfig().sso_secret;
  res.setHeader("Cache-Control", "no-store");
  res.json({ enabled: isGoodSecret(s), secret: isGoodSecret(s) ? s : null, onlyAmethyst: onlyThroughAmethyst() });
}
