// Public or private site. Public: the home page and projects are for everyone. Private: people who aren't
// signed in only get the sign-in page; everything else (home, projects, their pictures, the hub) needs an
// account. Also: which site settings anyone may read (never the SSO secret or push keys).
import { cookies, headers } from "next/headers";
import { getIronSession } from "iron-session";
import { currentUser } from "./currentUser";
import { getSiteConfig } from "./db";
import { sessionOptionsFor, type User } from "./session";
import type { SessionData } from "./auth";

export type SiteMode = "public" | "private";
export const siteMode = (): SiteMode => (getSiteConfig().site_mode === "private" ? "private" : "public");
export const isPrivate = () => siteMode() === "private";

/** The settings the home page shows. Everything else in site_config (secrets, keys, health) stays on the server. */
const PUBLIC_KEYS = ["name", "badge_title", "hero_line1", "hero_line2", "bio", "skills", "email", "github"] as const;

export function readableSiteConfig(signedIn: boolean): Record<string, string> {
  const cfg = getSiteConfig();
  const mode = siteMode();
  if (mode === "private" && !signedIn) return { name: cfg.name ?? "", site_mode: mode };
  const out: Record<string, string> = { site_mode: mode };
  for (const k of PUBLIC_KEYS) if (cfg[k] != null) out[k] = cfg[k];
  return out;
}

/**
 * The signed-in person for a page or route handler, checked against the account like lib/auth's verify, but
 * without changing the cookie (pages can't).
 */
export async function pageUser(): Promise<User | null> {
  const h = await headers();
  const s = await getIronSession<SessionData>(await cookies(), sessionOptionsFor(h.get("x-forwarded-proto")));
  return s.user ? currentUser(s.user) : null;
}
