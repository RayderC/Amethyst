// The other apps' accounts, managed from Amethyst's Users page. Each app answers signed requests at /api/amethyst
// (accountsCore.ts), so a change here reaches the app right away instead of at that person's next sign-in.
// If an app is down, the change waits in app_jobs and is sent when the app is back.
import bcrypt from "bcryptjs";
import crypto from "crypto";
import db, { getSiteConfig } from "./db";
import { accessForApp, instanceId, saveAccess } from "./appAccess";
import { signAccounts, type ManagedAccount } from "./accountsCore";
import { reachableUrl } from "./health";
import { getLinkedApps, isAppKey, KNOWN_APPS, type AppKey } from "./linkedApps";
import { hasSecondStep } from "./secondStep";
import { isGoodSecret } from "./ssoCore";

export type AppState = "on" | "off" | "down" | "old";
export type AppInfo = { key: AppKey; name: string; roles: readonly string[]; state: AppState; message: string };
/** `gone`: the Amethyst person it was linked to was deleted. */
export type OtherAccount = ManagedAccount & { app: AppKey; gone: boolean };
export type Outcome = { app: AppKey; name: string; ok: boolean; waiting?: boolean; message: string };
export type Job = { id: number; app: string; label: string; error: string; created_at: string };

type Reply = { ok: true; data: Record<string, unknown> } | { ok: false; state: "off" | "down" | "old" | "refused" | "missing"; message: string };
type Hashes = { bcrypt: string; scrypt?: string };

const nameOf = (app: AppKey) => KNOWN_APPS.find(a => a.key === app)!.name;
/** Every app that's in use: the ones shown on the Hub, and hidden ones that were given an address. */
const appsInUse = () => getLinkedApps().filter(a => !a.hidden || a.custom);
const extOf = (userId: number) => `${instanceId()}:${userId}`;

async function call(app: AppKey, body: Record<string, unknown>): Promise<Reply> {
  const name = nameOf(app);
  const secret = getSiteConfig().sso_secret;
  if (!isGoodSecret(secret)) return { ok: false, state: "off", message: "Shared login isn't set up yet (Dashboard → System)." };
  const url = getLinkedApps().find(a => a.key === app)!.url;
  const raw = JSON.stringify({ ...body, rid: crypto.randomUUID() });
  try {
    const r = await fetch(`${reachableUrl(url).replace(/\/+$/, "")}/api/amethyst`, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000), body: raw,
      headers: { "Content-Type": "application/json", "X-Amethyst": signAccounts(secret.trim(), app, raw), "User-Agent": "Amethyst" },
    });
    const j = await r.json().catch(() => null) as Record<string, unknown> | null;
    if (r.ok && j) return { ok: true, data: j };
    if (j?.amethyst === true) {
      const message = String(j.message);
      return { ok: false, message, state: r.status === 403 ? "off" : r.status === 404 ? "missing" : "refused" };
    }
    if (r.status >= 500) return { ok: false, state: "down", message: `${name} isn't answering.` };
    return { ok: false, state: "old", message: `${name} needs its latest update before Amethyst can manage its accounts.` };
  } catch { return { ok: false, state: "down", message: `Couldn't reach ${name}.` }; }
}

// ── Changes that wait for an app that's down ────────────────────────────────

const jobsFor = (app: AppKey) => db.prepare("SELECT id, body, label FROM app_jobs WHERE app = ? AND error = '' ORDER BY id").all(app) as { id: number; body: string; label: string }[];
const enqueue = (app: AppKey, body: Record<string, unknown>, label: string) =>
  db.prepare("INSERT INTO app_jobs (app, body, label) VALUES (?, ?, ?)").run(app, JSON.stringify(body), label);

/** Sends what's waiting, oldest first. False if the app still isn't answering. */
const flushing = new Map<AppKey, Promise<boolean>>();
function flush(app: AppKey): Promise<boolean> {
  const going = flushing.get(app);
  if (going) return going;
  const p = (async () => {
    for (const j of jobsFor(app)) {
      const r = await call(app, JSON.parse(j.body));
      if (r.ok || r.state === "missing") db.prepare("DELETE FROM app_jobs WHERE id = ?").run(j.id);
      // The error stays on the Users page until someone dismisses it. The body can hold a password hash, so it goes.
      else if (r.state === "refused") db.prepare("UPDATE app_jobs SET error = ?, body = '{}' WHERE id = ?").run(r.message, j.id);
      else return false;
    }
    return true;
  })().finally(() => flushing.delete(app));
  flushing.set(app, p);
  return p;
}

export const listJobs = () => db.prepare("SELECT id, app, label, error, created_at FROM app_jobs ORDER BY id").all() as Job[];
export const dismissJob = (id: number) => { db.prepare("DELETE FROM app_jobs WHERE id = ? AND error != ''").run(id); };

/** Makes one change in one app, or saves it for later if the app is down. Null: nothing to do there. */
async function change(app: AppKey, body: Record<string, unknown>, label: string): Promise<Outcome | null> {
  const name = nameOf(app);
  const r: Reply = jobsFor(app).length && !(await flush(app)) ? { ok: false, state: "down", message: "" } : await call(app, body);
  if (r.ok) return { app, name, ok: true, message: "" };
  if (r.state === "missing" || r.state === "off") return null;
  if (r.state === "down") {
    enqueue(app, body, label);
    return { app, name, ok: true, waiting: true, message: `${name} isn't answering. It'll be done there when it's back.` };
  }
  return { app, name, ok: false, message: r.message };
}
const everywhere = async (body: Record<string, unknown>, label: string) =>
  (await Promise.all(appsInUse().map(a => change(a.key, body, label)))).filter((o): o is Outcome => !!o);

// ── Reading every app, and matching accounts to people ──────────────────────

type Listed = { info: AppInfo; accounts: ManagedAccount[] };
let syncing: Promise<Listed[]> | null = null;

/**
 * Reads every app's accounts. On the way: sends waiting changes, links an account to the person with the same name
 * (not ones people made themselves on an open sign-up page), and settles roles (the newest change wins).
 */
export function sync(): Promise<Listed[]> {
  return syncing ??= Promise.all(appsInUse().map(a => syncApp(a.key))).finally(() => { syncing = null; });
}

async function syncApp(app: AppKey): Promise<Listed> {
  const known = KNOWN_APPS.find(a => a.key === app)!;
  const info: AppInfo = { key: app, name: known.name, roles: known.roles, state: "on", message: "" };
  await flush(app);
  const r = await call(app, { action: "list" });
  if (!r.ok || !Array.isArray(r.data.accounts)) {
    const state = r.ok || r.state === "missing" || r.state === "refused" ? "old" : r.state;
    return { info: { ...info, state, message: r.ok ? `${known.name} sent something unexpected.` : r.message }, accounts: [] };
  }
  if (Array.isArray(r.data.roles)) info.roles = r.data.roles.filter((x): x is string => typeof x === "string");
  const accounts = r.data.accounts as ManagedAccount[];
  const people = db.prepare("SELECT id, username, given_name FROM users").all() as { id: number; username: string; given_name: string }[];
  const put = (a: ManagedAccount, res: Reply) => { if (res.ok && res.data.account) accounts[accounts.indexOf(a)] = res.data.account as ManagedAccount; };
  for (const p of people) {
    const access = accessForApp(p.id, app);
    let mine = accounts.find(a => a.ext === extOf(p.id));
    if (!mine && access.access !== "off") {
      const want = (access.appUsername || p.given_name || p.username).toLowerCase();
      const match = accounts.find(a => !a.ext && a.username.toLowerCase() === want && (!a.selfMade || !!access.appUsername));
      if (match) {
        const res = await call(app, { action: "update", id: match.id, was: match.username, link: extOf(p.id), ...(isLocked(p.id) ? withHash(app, unusable()) : {}) });
        put(match, res);
        mine = accounts.find(a => a.ext === extOf(p.id));
      }
    }
    if (!mine) continue;
    // Once linked, the link decides whose account it is, not a name.
    if (access.appUsername) saveAccess(p.id, app, { appUsername: "" });
    if (access.role && access.role !== mine.role) {
      if (access.roleAt > mine.roleAt) put(mine, await call(app, { action: "update", ext: extOf(p.id), role: access.role, roleAt: access.roleAt }));
      else if (mine.roleAt > access.roleAt) saveAccess(p.id, app, { role: mine.role, roleAt: mine.roleAt });
    }
  }
  return { info, accounts };
}

/** What the Users page shows. */
export async function overview() {
  const all = await sync();
  const people = db.prepare("SELECT id, username, is_admin, created_at FROM users ORDER BY created_at, id").all() as { id: number; username: string; is_admin: number; created_at: string }[];
  const mine = `${instanceId()}:`;
  const ids = new Set(people.map(p => extOf(p.id)));
  return {
    apps: all.map(l => l.info),
    people: people.map(p => ({
      ...p,
      accounts: Object.fromEntries(all.flatMap(l => { const a = l.accounts.find(x => x.ext === extOf(p.id)); return a ? [[l.info.key, a]] : []; })) as Partial<Record<AppKey, ManagedAccount>>,
      second: hasSecondStep(p.id),
      blocked: all.map(l => l.info.key).filter(k => accessForApp(p.id, k).access === "off"),
    })),
    others: all.flatMap(l => l.accounts.filter(a => !a.ext || !ids.has(a.ext)).map((a): OtherAccount => ({ ...a, app: l.info.key, gone: !!a.ext?.startsWith(mine) }))),
    jobs: listJobs(),
  };
}

// ── Changes to one person ───────────────────────────────────────────────────

export type NewApp = { app: AppKey; role: string };

/** VoidBox hashes passwords its own way, so it gets one of its own kind. Needs the password itself. */
export function hashesOf(password: string, bcrypt: string): Hashes {
  const salt = crypto.randomBytes(16);
  return { bcrypt, scrypt: `scrypt$${salt.toString("hex")}$${crypto.scryptSync(password, salt, 32, { N: 2 ** 14, r: 8, p: 1 }).toString("hex")}` };
}
const hashFor = (app: AppKey, h: Hashes) => (app === "voidbox" ? h.scrypt : h.bcrypt);
const withHash = (app: AppKey, h: Hashes) => { const x = hashFor(app, h); return x ? { hash: x } : {}; };

const person = (id: number) => {
  const p = db.prepare("SELECT id, username, password FROM users WHERE id = ?").get(id) as { id: number; username: string; password: string } | undefined;
  if (!p) throw new Error("That person isn't in Amethyst any more.");
  return p;
};

/** Makes their account in an app (or finds the one they have). `hashes`: when their password was just typed. */
export async function addToApp(userId: number, app: AppKey, role: string, username?: string, hashes?: Hashes): Promise<Outcome> {
  const p = person(userId), name = (username || p.username).trim().toLowerCase();
  const problem = saveAccess(userId, app, { access: "make", role, appUsername: "" });
  if (problem) return { app, name: nameOf(app), ok: false, message: problem };
  const out = await change(app, { action: "create", ext: extOf(userId), username: name, role, roleAt: accessForApp(userId, app).roleAt, ...withHash(app, isLocked(userId) ? unusable() : hashes ?? { bcrypt: p.password }) }, `Make ${name}'s account`);
  if (out && !out.ok) saveAccess(userId, app, { access: "existing", role: "" });
  return out ?? { app, name: nameOf(app), ok: false, message: `${nameOf(app)} isn't linked to Amethyst. Turn on Sign in with Amethyst on its Admin page.` };
}

export async function removeFromApp(userId: number, app: AppKey): Promise<Outcome> {
  const p = person(userId);
  const out = await change(app, { action: "delete", ext: extOf(userId) }, `Delete ${p.username}'s account`);
  // Otherwise their next sign-in there would make the account again.
  if (!out || out.ok) saveAccess(userId, app, { access: "existing", role: "", appUsername: "" });
  return out ?? { app, name: nameOf(app), ok: true, message: "" };
}

export async function changeInApp(userId: number, app: AppKey, c: { role?: string; username?: string }): Promise<Outcome> {
  const p = person(userId), body: Record<string, unknown> = { action: "update", ext: extOf(userId) };
  const before = accessForApp(userId, app);
  if (c.username) body.username = c.username;
  if (c.role) {
    // Even when it's the role saved here already: the app may have been changed since.
    const problem = saveAccess(userId, app, { role: c.role, roleAt: Date.now() });
    if (problem) return { app, name: nameOf(app), ok: false, message: problem };
    Object.assign(body, { role: c.role, roleAt: accessForApp(userId, app).roleAt });
  }
  const out = await change(app, body, `Change ${p.username}'s account`);
  if (c.role && out && !out.ok) saveAccess(userId, app, { role: before.role, roleAt: before.roleAt });
  return out ?? { app, name: nameOf(app), ok: false, message: `${p.username} has no account in ${nameOf(app)}.` };
}

export const renameEverywhere = (userId: number, from: string, to: string) => everywhere({ action: "update", ext: extOf(userId), username: to, ifName: from }, `Rename ${from} to ${to}`);
export const signOutApps = (userId: number) => everywhere({ action: "update", ext: extOf(userId), signOut: true }, `Sign out ${person(userId).username}`);
export async function setPasswordEverywhere(userId: number, h: Hashes): Promise<Outcome[]> {
  // Their app passwords stay off; a new one here still signs them out there.
  if (isLocked(userId)) return signOutApps(userId);
  const label = `Set ${person(userId).username}'s password`;
  return (await Promise.all(appsInUse().map(a => change(a.key, { action: "update", ext: extOf(userId), ...withHash(a.key, h) }, label)))).filter((o): o is Outcome => !!o);
}

// ── "Apps only through Amethyst", for people with a second step (System page, off unless an admin turns it on) ──
// The apps' own sign-in pages only ask for a password, which would be a way around the second step. With this on,
// those people's passwords in the apps are replaced by random ones, so the Amethyst button is the only way in.

const UNLOCKED = 0, LOCKED = 1, VOIDBOX_LEFT = 2;
const lockOf = (userId: number) => (db.prepare("SELECT apps_locked l FROM users WHERE id = ?").get(userId) as { l: number } | undefined)?.l ?? UNLOCKED;
const isLocked = (userId: number) => lockOf(userId) === LOCKED;
const setLock = (userId: number, l: number) => { db.prepare("UPDATE users SET apps_locked = ? WHERE id = ?").run(l, userId); };
/** Real hashes, of a password nobody has ever seen. */
function unusable(): Hashes {
  const p = crypto.randomBytes(32).toString("base64url");
  return hashesOf(p, bcrypt.hashSync(p, 10));
}
export const onlyThroughAmethyst = () => getSiteConfig().apps_only_amethyst === "1";

/**
 * Makes the apps match the switch and this person's second step. Their Amethyst password goes back into the apps
 * when it no longer applies. VoidBox hashes its own way, so it needs `password` as typed: without it, that waits
 * for their next sign-in here.
 */
export async function syncLock(userId: number, password?: string): Promise<void> {
  const lock = lockOf(userId), want = onlyThroughAmethyst() && hasSecondStep(userId);
  const name = person(userId).username;
  const push = (h: Hashes, label: string, apps: AppKey[]) =>
    Promise.all(apps.map(app => change(app, { action: "update", ext: extOf(userId), ...withHash(app, h) }, label)));
  const all = appsInUse().map(a => a.key);
  if (want && lock !== LOCKED) {
    setLock(userId, LOCKED);
    await push(unusable(), `Turn off ${name}'s password`, all);
  } else if (!want && lock !== UNLOCKED && (lock === LOCKED || password)) {
    const h = password ? hashesOf(password, person(userId).password) : { bcrypt: person(userId).password };
    setLock(userId, password ? UNLOCKED : VOIDBOX_LEFT);
    await push(h, `Turn ${name}'s password back on`, lock === LOCKED ? all.filter(a => a !== "voidbox" || password) : all.filter(a => a === "voidbox"));
  }
}
export async function syncLocks() {
  for (const { id } of db.prepare("SELECT id FROM users").all() as { id: number }[]) await syncLock(id);
}

/** Call before the person is removed here. Links anything unlinked with their name first, so it isn't missed. */
export async function deleteEverywhere(userId: number): Promise<Outcome[]> {
  const label = `Delete ${person(userId).username}'s account`;
  await sync();
  return everywhere({ action: "delete", ext: extOf(userId) }, label);
}

// ── Accounts that aren't linked to anyone in Amethyst ───────────────────────

export type Pick = { app: AppKey; id: number; was: string };
export function readPick(v: unknown): Pick | null {
  const p = v as Partial<Pick> | null;
  return p && isAppKey(p.app) && Number.isInteger(p.id) && typeof p.was === "string" ? { app: p.app, id: p.id!, was: p.was } : null;
}

/** Never touches an account that belongs to someone here: those are changed through the person. */
async function findOther(p: Pick): Promise<{ account: ManagedAccount; relink: boolean } | string> {
  const r = await call(p.app, { action: "list" });
  if (!r.ok) return r.message;
  const account = (r.data.accounts as ManagedAccount[]).find(a => a.id === p.id && a.username.toLowerCase() === p.was.toLowerCase());
  if (!account) return `That account isn't in ${nameOf(p.app)} any more.`;
  if (!account.ext) return { account, relink: false };
  const [inst, id] = account.ext.split(":");
  if (inst !== instanceId()) return { account, relink: true };
  if (db.prepare("SELECT 1 FROM users WHERE id = ?").get(Number(id))) return `"${account.username}" already belongs to someone in Amethyst. Reload the page.`;
  return { account, relink: true };
}

/** One change to an unlinked account, right now: with nobody to tie it to, it isn't saved for later. */
export async function changeOther(p: Pick, body: Record<string, unknown>): Promise<Outcome> {
  const fail = (message: string): Outcome => ({ app: p.app, name: nameOf(p.app), ok: false, message });
  const o = await findOther(p);
  if (typeof o === "string") return fail(o);
  const r = await call(p.app, { ...body, id: p.id, was: p.was });
  return r.ok ? { app: p.app, name: nameOf(p.app), ok: true, message: "" } : fail(r.message);
}

export async function linkOther(userId: number, p: Pick): Promise<Outcome> {
  const fail = (message: string): Outcome => ({ app: p.app, name: nameOf(p.app), ok: false, message });
  person(userId);
  const o = await findOther(p);
  if (typeof o === "string") return fail(o);
  const list = await call(p.app, { action: "list" });
  if (list.ok && (list.data.accounts as ManagedAccount[]).some(a => a.ext === extOf(userId))) return fail(`They already have an account in ${nameOf(p.app)}.`);
  const r = await call(p.app, { action: "update", id: p.id, was: p.was, link: extOf(userId), relink: o.relink, ...(isLocked(userId) ? withHash(p.app, unusable()) : {}) });
  if (!r.ok) return fail(r.message);
  // Its role there stays as it is, whatever was saved here before.
  saveAccess(userId, p.app, { access: "existing", role: "", appUsername: "" });
  return { app: p.app, name: nameOf(p.app), ok: true, message: "" };
}

/** The password hash they use in one of these apps, so their new Amethyst account can have the same password. */
export async function borrowHash(picks: Pick[]): Promise<string | null> {
  for (const p of picks) {
    const o = await findOther(p);
    if (typeof o === "string" || !o.account.hasPassword) continue;
    const r = await call(p.app, { action: "hash", id: p.id, was: p.was });
    if (r.ok && typeof r.data.hash === "string") return r.data.hash;
  }
  return null;
}
