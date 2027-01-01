// The optional second step at sign-in: a passkey (Face ID, Windows Hello, a phone) or a 6-digit code from an
// authenticator app. Anyone with at least one of them set up is asked on devices that haven't passed it before.
import crypto from "crypto";
import type { NextApiRequest } from "next";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import db from "./db";
import { distrustDevices } from "./devices";
import { passkeyDomain, passkeyHost, worksAt } from "./passkeyHost";
import { originFrom } from "./ssoCore";
import { checkCode } from "./totp";
import { describeAgent } from "./updateCore";

type PasskeyRow = { id: string; public_key: Buffer; counter: number; transports: string; rp_id: string; name: string; created_at: string; used_at: string | null };
type Registration = Parameters<typeof verifyRegistrationResponse>[0]["response"];
type Assertion = Parameters<typeof verifyAuthenticationResponse>[0]["response"];

// ── Sign-ins and setups that are half done. Only in memory: a restart means starting over. ──

type Half = { userId: number; v: number; until: number; tries: number; challenge?: string; rpId?: string; secret?: string };
const g = globalThis as unknown as { __amethystHalf?: Map<string, Half> };
const halves = () => {
  const m = (g.__amethystHalf ??= new Map());
  for (const [k, h] of m) if (h.until < Date.now()) m.delete(k);
  return m;
};
const HALF_MS = 10 * 60_000;
const MAX_TRIES = 5;

// ── What someone has set up ──

const passkeys = (userId: number) => db.prepare("SELECT * FROM passkeys WHERE user_id = ? ORDER BY COALESCE(used_at, created_at) DESC").all(userId) as PasskeyRow[];
const codes = (userId: number) => db.prepare("SELECT totp_secret secret, totp_last last, username, token_version v FROM users WHERE id = ?").get(userId) as { secret: string; last: number; username: string; v: number };
export const hasSecondStep = (userId: number) => !!codes(userId)?.secret || !!db.prepare("SELECT 1 FROM passkeys WHERE user_id = ?").get(userId);

export const originOf = (req: NextApiRequest) => originFrom(n => req.headers[n]);
export function describeSecondStep(userId: number, req: NextApiRequest) {
  const host = passkeyHost(originOf(req));
  return {
    passkeys: passkeys(userId).map(p => ({ id: p.id, name: p.name, domain: p.rp_id, here: worksAt(p.rp_id, host), createdAt: p.created_at, usedAt: p.used_at })),
    codes: !!codes(userId).secret,
    canPasskey: !!host,
  };
}

// ── Setting it up (the page asks for the current password first) ──

export async function startPasskey(userId: number, req: NextApiRequest, exact: boolean) {
  const host = passkeyHost(originOf(req));
  if (!host) throw new Error("Passkeys only work when you open Amethyst at its https address.");
  const rpId = passkeyDomain(host, exact), me = codes(userId);
  const options = await generateRegistrationOptions({
    rpName: "Amethyst", rpID: rpId, userName: me.username, userID: new TextEncoder().encode(`amethyst-${userId}`), attestationType: "none",
    excludeCredentials: passkeys(userId).filter(p => p.rp_id === rpId).map(p => ({ id: p.id, transports: JSON.parse(p.transports) as string[] })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
  });
  halves().set(`passkey:${userId}`, { userId, v: me.v, until: Date.now() + HALF_MS, tries: 0, challenge: options.challenge, rpId });
  return options;
}

export async function finishPasskey(userId: number, req: NextApiRequest, response: unknown) {
  const key = `passkey:${userId}`, half = halves().get(key);
  halves().delete(key); // each challenge works once
  if (!half?.challenge || half.v !== codes(userId).v) throw new Error("That took too long. Try again.");
  const r = await verifyRegistrationResponse({
    response: response as Registration, expectedChallenge: half.challenge, expectedOrigin: originOf(req), expectedRPID: half.rpId!, requireUserVerification: false,
  }).catch(() => null);
  if (!r?.verified) throw new Error("That passkey didn't check out. Try again.");
  const c = r.registrationInfo.credential;
  const added = db.prepare("INSERT OR IGNORE INTO passkeys (id, user_id, public_key, counter, transports, rp_id, name) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(c.id, userId, Buffer.from(c.publicKey), c.counter, JSON.stringify(c.transports ?? []), half.rpId, describeAgent(req.headers["user-agent"])).changes;
  if (!added) throw new Error("That passkey is already in use.");
}

/** A new secret for the authenticator app. Nothing changes until a code from it is typed in. */
export function startCodes(userId: number, secret: string) {
  const me = codes(userId);
  halves().set(`codes:${userId}`, { userId, v: me.v, until: Date.now() + HALF_MS, tries: 0, secret });
  return me.username;
}
export function finishCodes(userId: number, code: unknown) {
  const key = `codes:${userId}`, half = halves().get(key);
  if (!half?.secret || half.v !== codes(userId).v) throw new Error("That took too long. Start again.");
  const step = checkCode(half.secret, code, 0);
  if (step === null) {
    if (++half.tries >= 10) halves().delete(key);
    throw new Error("That code isn't right. Type the one showing now. If it keeps failing, check that your phone's clock is set automatically.");
  }
  halves().delete(key);
  db.prepare("UPDATE users SET totp_secret = ?, totp_last = ? WHERE id = ?").run(half.secret, step, userId);
}

/** Nothing left set up? Then no device counts as having passed it, in case it's turned on again. */
const tidy = (userId: number) => { if (!hasSecondStep(userId)) distrustDevices(userId); };
export function removePasskey(userId: number, id: string): boolean {
  const gone = db.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
  tidy(userId);
  return gone;
}
export function removeCodes(userId: number) {
  db.prepare("UPDATE users SET totp_secret = '', totp_last = 0 WHERE id = ?").run(userId);
  tidy(userId);
}
export function removeSecondStep(userId: number) {
  db.transaction(() => { db.prepare("DELETE FROM passkeys WHERE user_id = ?").run(userId); removeCodes(userId); })();
}

// ── Signing in: the password was right, and this device hasn't passed the second step yet ──

/** The id goes in the session cookie. It isn't a sign-in: it only lets this browser try the second step. */
export function startHalf(userId: number): string {
  const id = crypto.randomBytes(24).toString("base64url");
  halves().set(`login:${id}`, { userId, v: codes(userId).v, until: Date.now() + HALF_MS, tries: 0 });
  return id;
}
export function getHalf(id: string | undefined): Half | null {
  const h = id ? halves().get(`login:${id}`) : undefined;
  return h && codes(h.userId)?.v === h.v ? h : null;
}
export const endHalf = (id: string) => { halves().delete(`login:${id}`); };
/** Counts a wrong try. True when that was the last one allowed. */
export function missed(id: string, h: Half): boolean {
  if (++h.tries < MAX_TRIES) return false;
  endHalf(id);
  return true;
}

/** What the sign-in page can offer here. `elsewhere`: they only have passkeys, for another address. */
export function choices(userId: number, req: NextApiRequest) {
  const host = passkeyHost(originOf(req)), keys = passkeys(userId);
  const passkey = keys.some(k => worksAt(k.rp_id, host)), code = !!codes(userId).secret;
  return { passkey, code, elsewhere: !passkey && !code ? keys[0]?.rp_id ?? null : null };
}

export async function askPasskey(h: Half, req: NextApiRequest) {
  const host = passkeyHost(originOf(req));
  const usable = passkeys(h.userId).filter(k => worksAt(k.rp_id, host));
  if (!usable.length) throw new Error("None of your passkeys work at this address.");
  // One request can only be for one domain: the one used last.
  const rpId = usable[0].rp_id;
  const options = await generateAuthenticationOptions({
    rpID: rpId, userVerification: "preferred",
    allowCredentials: usable.filter(k => k.rp_id === rpId).map(k => ({ id: k.id, transports: JSON.parse(k.transports) as string[] })),
  });
  Object.assign(h, { challenge: options.challenge, rpId });
  return options;
}

export async function passkeyOk(h: Half, req: NextApiRequest, response: unknown): Promise<boolean> {
  const { challenge, rpId } = h;
  delete h.challenge; // each challenge works once
  const id = (response as { id?: unknown } | null)?.id;
  const k = typeof id === "string" ? passkeys(h.userId).find(p => p.id === id) : undefined;
  if (!challenge || !rpId || !k || k.rp_id !== rpId) return false;
  const r = await verifyAuthenticationResponse({
    response: response as Assertion, expectedChallenge: challenge, expectedOrigin: originOf(req), expectedRPID: rpId, requireUserVerification: false,
    credential: { id: k.id, publicKey: new Uint8Array(k.public_key), counter: k.counter, transports: JSON.parse(k.transports) as string[] },
  }).catch(() => null);
  if (!r?.verified) return false;
  db.prepare("UPDATE passkeys SET counter = ?, used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(r.authenticationInfo.newCounter, k.id);
  return true;
}

export function codeOk(userId: number, code: unknown): boolean {
  const me = codes(userId), step = checkCode(me.secret, code, me.last);
  // The condition is checked again in the update, so the same code sent twice at once works once.
  return step !== null && db.prepare("UPDATE users SET totp_last = ? WHERE id = ? AND totp_last < ?").run(step, userId, step).changes === 1;
}
