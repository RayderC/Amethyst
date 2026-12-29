// What each person gets in the other apps when they sign in through Amethyst:
// whether they may, whether Amethyst may make their account there, their role there, and their username there.
import crypto from "crypto";
import db, { getSiteConfig, setSiteConfigKey } from "./db";
import { KNOWN_APPS, type AppKey, isAppKey } from "./linkedApps";

/** existing: allowed if they already have an account there (the default). make: Amethyst makes one if needed. off: not allowed. */
export type Access = "existing" | "make" | "off";
export const ACCESS: readonly Access[] = ["existing", "make", "off"];

export type AppAccess = {
  app: AppKey; name: string; roles: readonly string[];
  access: Access;
  /** "" = leave it to the app. */
  role: string;
  /** When `role` was last changed here (ms). */
  roleAt: number;
  /** "" = the same as their Amethyst username. */
  appUsername: string;
};

type Row = { app: string; access: string; role: string; role_at: number; app_username: string };

export function accessFor(userId: number): AppAccess[] {
  const rows = db.prepare("SELECT app, access, role, role_at, app_username FROM app_access WHERE user_id = ?").all(userId) as Row[];
  return KNOWN_APPS.map(a => {
    const r = rows.find(x => x.app === a.key);
    return {
      app: a.key, name: a.name, roles: a.roles,
      access: (ACCESS as readonly string[]).includes(r?.access ?? "") ? r!.access as Access : "existing",
      role: r && (a.roles as readonly string[]).includes(r.role) ? r.role : "",
      roleAt: r?.role_at ?? 0,
      appUsername: r?.app_username ?? "",
    };
  });
}

export function accessForApp(userId: number, app: AppKey): AppAccess {
  return accessFor(userId).find(a => a.app === app)!;
}

/** A username another app will take: 2–40 of a-z 0-9 . _ - (the strictest of the apps). */
export function appUsernameProblem(name: string): string | null {
  if (name === "") return null;
  return /^[a-z0-9_.-]{2,40}$/.test(name) ? null : "A username in an app must be 2–40 lowercase letters, numbers, dots, dashes or underscores";
}

/** Saves one app's settings for a person. Returns an error message, or null. */
export function saveAccess(userId: number, app: unknown, change: { access?: unknown; role?: unknown; appUsername?: unknown; roleAt?: number }): string | null {
  if (!isAppKey(app)) return "Unknown app";
  const known = KNOWN_APPS.find(a => a.key === app)!;
  const cur = accessForApp(userId, app);
  const next = { ...cur };
  if (change.access !== undefined) {
    if (!(ACCESS as readonly unknown[]).includes(change.access)) return "Unknown access setting";
    next.access = change.access as Access;
  }
  if (change.role !== undefined) {
    if (change.role !== "" && !(known.roles as readonly unknown[]).includes(change.role)) return `${known.name} has no role "${String(change.role)}"`;
    next.role = change.role as string;
  }
  if (change.appUsername !== undefined) {
    const n = typeof change.appUsername === "string" ? change.appUsername.trim().toLowerCase() : null;
    if (n === null) return "Bad username";
    const problem = appUsernameProblem(n);
    if (problem) return problem;
    next.appUsername = n;
  }
  // The time decides who wins against a role change made in the app itself, so it only moves when the role does.
  if (change.roleAt !== undefined) next.roleAt = change.roleAt;
  else if (next.role !== cur.role) next.roleAt = Date.now();
  db.prepare(`INSERT INTO app_access (user_id, app, access, role, role_at, app_username) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, app) DO UPDATE SET access = excluded.access, role = excluded.role, role_at = excluded.role_at, app_username = excluded.app_username`)
    .run(userId, app, next.access, next.role, next.roleAt, next.appUsername);
  return null;
}

export function forgetAccess(userId: number) {
  db.prepare("DELETE FROM app_access WHERE user_id = ?").run(userId);
}

/** A random id for this Amethyst, so the apps can tell its user 7 from another Amethyst's user 7. */
export function instanceId(): string {
  const id = getSiteConfig().sso_instance;
  if (id && /^[\w-]{1,64}$/.test(id)) return id;
  if (id) setSiteConfigKey("sso_instance", "");
  // Only the first writer's id sticks, so two sign-ins at once agree.
  db.prepare("INSERT INTO site_config (key, value) VALUES ('sso_instance', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE value = ''")
    .run(crypto.randomBytes(9).toString("base64url"));
  return getSiteConfig().sso_instance;
}
