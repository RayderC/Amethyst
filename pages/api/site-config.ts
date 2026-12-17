import type { NextApiRequest, NextApiResponse } from "next";
import { getApiSession } from "../../lib/auth";
import { checkCsrf } from "../../lib/csrf";
import { setSiteConfigKey } from "../../lib/db";
import { readableSiteConfig } from "../../lib/siteMode";
import { linkOrEmpty } from "../../lib/url";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === "GET") {
    // Only the home page's own text: site_config also holds the SSO secret and push keys.
    const session = await getApiSession(req, res);
    res.setHeader("Cache-Control", "no-store");
    return res.json(readableSiteConfig(!!session.user));
  }

  if (req.method === "PUT") {
    if (!checkCsrf(req)) return res.status(403).json({ message: "Forbidden" });
    const session = await getApiSession(req, res);
    if (!session.user?.isAdmin) return res.status(403).json({ message: "Forbidden" });

    // Public or private site: its own switch, changes nothing else.
    if (req.body && "site_mode" in req.body) {
      if (req.body.site_mode !== "public" && req.body.site_mode !== "private") return res.status(400).json({ message: "Public or private" });
      setSiteConfigKey("site_mode", req.body.site_mode);
      return res.json(readableSiteConfig(true));
    }

    const { name, badge_title, hero_line1, hero_line2, bio, skills, email, github } = req.body ?? {};
    const text = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");

    // These two become links on the public home page.
    const githubUrl = linkOrEmpty(github);
    if (githubUrl === null) return res.status(400).json({ message: "GitHub must be an http or https address" });
    if (email && (typeof email !== "string" || !/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email))) {
      return res.status(400).json({ message: "That email address doesn't look right" });
    }

    const fields: Record<string, string> = {
      name: text(name),
      badge_title: text(badge_title),
      hero_line1: text(hero_line1),
      hero_line2: text(hero_line2),
      bio: text(bio, 5000),
      skills: JSON.stringify(Array.isArray(skills) ? skills.filter((s) => typeof s === "string").slice(0, 100) : []),
      email: text(email, 254),
      github: githubUrl,
    };

    for (const [key, value] of Object.entries(fields)) {
      setSiteConfigKey(key, value);
    }

    return res.json(readableSiteConfig(true));
  }

  res.status(405).end();
}
