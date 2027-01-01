// The 6-digit codes an authenticator app shows (TOTP, RFC 6238: SHA-1, 30 seconds).
import crypto from "crypto";

const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_MS = 30_000;

export function base32(b: Uint8Array): string {
  let bits = "", out = "";
  for (const x of b) bits += x.toString(2).padStart(8, "0");
  for (let i = 0; i < bits.length; i += 5) out += ABC[parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2)];
  return out;
}
function fromBase32(s: string): Buffer {
  const bits = [...s].map(c => ABC.indexOf(c).toString(2).padStart(5, "0")).join("");
  return Buffer.from(bits.match(/.{8}/g)?.map(b => parseInt(b, 2)) ?? []);
}

export const newTotpSecret = () => base32(crypto.randomBytes(20));

export function codeAt(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac("sha1", fromBase32(secret)).update(msg).digest();
  const at = h[19] & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/**
 * The time step this code belongs to, or null if it's wrong. One step early or late is fine, for clocks that are a
 * bit off. A step at or before `lastUsed` doesn't count, so a code works once.
 */
export function checkCode(secret: string, code: unknown, lastUsed: number, now = Date.now()): number | null {
  const c = typeof code === "string" ? code.replace(/\s/g, "") : "";
  if (!secret || !/^\d{6}$/.test(c)) return null;
  const t = Math.floor(now / STEP_MS);
  for (const step of [t, t - 1, t + 1]) {
    if (step > lastUsed && crypto.timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(c))) return step;
  }
  return null;
}

/** What the QR code holds. `host` tells two Amethysts apart in the authenticator app. */
export const totpUri = (secret: string, username: string, host: string) =>
  `otpauth://totp/${encodeURIComponent(`Amethyst (${host}):${username}`)}?${new URLSearchParams({ secret, issuer: `Amethyst (${host})` }).toString().replace(/\+/g, "%20")}`;
