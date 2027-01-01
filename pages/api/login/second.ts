import type { NextApiRequest, NextApiResponse } from "next";
import { getApiSession } from "../../../lib/auth";
import { checkCsrf } from "../../../lib/csrf";
import { checkRateLimit } from "../../../lib/rateLimit";
import { askPasskey, codeOk, endHalf, getHalf, missed, passkeyOk } from "../../../lib/secondStep";
import { recordSignIn, startSession } from "../../../lib/signIns";

/**
 * The second step, after /api/login said the password was right.
 * POST { ask: true }: what to hand the browser's passkey prompt. POST { passkey } or { code }: finish signing in.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  if (!checkCsrf(req)) return res.status(403).json({ message: "Forbidden" });
  const session = await getApiSession(req, res);
  const id = session.half, half = getHalf(id);
  if (!id || !half) return res.status(401).json({ message: "That took too long. Sign in again.", again: true });
  const { ask, passkey, code } = req.body ?? {};

  if (ask) {
    try { return res.json(await askPasskey(half, req)); }
    catch (e) { return res.status(400).json({ message: (e as Error).message }); }
  }
  // Per person, so starting over from the password doesn't give more guesses.
  if (!checkRateLimit(`second:${half.userId}`, 15, 10 * 60_000)) return res.status(429).json({ message: "Too many tries. Wait a few minutes." });
  if (!(passkey ? await passkeyOk(half, req, passkey) : codeOk(half.userId, code))) {
    recordSignIn(half.userId, req, passkey ? "passkey" : "code");
    const over = missed(id, half);
    return res.status(over ? 401 : 400).json({ message: over ? "Too many wrong tries. Sign in again." : passkey ? "That passkey didn't work. Try again." : "That code isn't right, or was already used. Try the next one.", again: over });
  }
  endHalf(id);
  await startSession(req, res, session, half.userId, { trust: true });
  res.json({ ok: true });
}
