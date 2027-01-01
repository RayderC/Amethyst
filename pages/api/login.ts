import type { NextApiRequest, NextApiResponse } from "next";
import db from "../../lib/db";
import bcrypt from "bcryptjs";
import { getApiSession } from "../../lib/auth";
import { checkCsrf } from "../../lib/csrf";
import { clientIp } from "../../lib/clientIp";
import { checkRateLimit } from "../../lib/rateLimit";
import { choices, hasSecondStep, startHalf } from "../../lib/secondStep";
import { isTrusted } from "../../lib/devices";
import { syncLock } from "../../lib/appAccounts";
import { recordSignIn, startSession } from "../../lib/signIns";

// Compared against when the username doesn't exist, so a miss takes as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);
const TOO_MANY = "Too many login attempts — try again in a minute";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.status(405).end();
    return;
  }
  if (!checkCsrf(req)) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }

  if (!checkRateLimit(`login:${clientIp(req)}`, 10, 60_000)) {
    res.status(429).json({ message: TOO_MANY });
    return;
  }

  const { username, password } = req.body ?? {};
  if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
    res.status(400).json({ message: "Missing field(s)" });
    return;
  }

  // Accounts are always stored lowercase, so "Admin" and "admin" should sign in the same.
  const name = username.trim().toLowerCase();
  // A per-account limit too, so guessing one password from many addresses still gets slowed down.
  if (!checkRateLimit(`login-user:${name}`, 30, 10 * 60_000)) {
    res.status(429).json({ message: TOO_MANY });
    return;
  }

  const user = db
    .prepare("SELECT id, password FROM users WHERE username = ?")
    .get(name) as { id: number; password: string } | undefined;

  const matches = await bcrypt.compare(password, user?.password ?? DUMMY_HASH);
  if (!user || !matches) {
    if (user) recordSignIn(user.id, req, "password");
    res.status(400).json({ message: "Invalid credentials" });
    return;
  }

  const session = await getApiSession(req, res);
  void syncLock(user.id, password).catch(e => console.warn("[accounts]", (e as Error).message));
  // Signed in only once the second step is done too, unless this browser did it before.
  if (hasSecondStep(user.id) && !isTrusted(user.id, req)) {
    session.half = startHalf(user.id);
    await session.save();
    res.json({ ok: true, second: choices(user.id, req) });
    return;
  }
  await startSession(req, res, session, user.id);
  res.json({ ok: true });
}
