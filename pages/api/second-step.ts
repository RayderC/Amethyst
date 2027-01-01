import type { NextApiRequest, NextApiResponse } from "next";
import bcrypt from "bcryptjs";
import { syncLock } from "../../lib/appAccounts";
import db from "../../lib/db";
import { listDevices, rememberDevice, removeDevice } from "../../lib/devices";
import { requireUser } from "../../lib/opsApi";
import { qr, qrPath } from "../../lib/qr";
import { checkRateLimit } from "../../lib/rateLimit";
import { describeSecondStep, finishCodes, finishPasskey, originOf, removeCodes, removePasskey, startCodes, startPasskey } from "../../lib/secondStep";
import { newTotpSecret, totpUri } from "../../lib/totp";

/** Your own second step and devices. GET: what's set up. POST { action, … }: change it. Most changes need your password. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await requireUser(req, res);
  if (!session) return;
  const { id, d } = session.user!;
  res.setHeader("Cache-Control", "no-store");
  const show = () => res.json({ ...describeSecondStep(id, req), devices: listDevices(id).map(x => ({ ...x, current: x.id === session.user!.d })) });
  if (req.method === "GET") return show();
  if (req.method !== "POST") return res.status(405).end();
  const bad = (message: string, status = 400) => res.status(status).json({ message });
  const b = req.body ?? {};

  if (b.action === "remove-device") {
    if (Number(b.id) === d) return bad("That's this device. Use Log out instead.");
    return removeDevice(id, Number(b.id)) ? show() : bad("That device isn't on your list any more.");
  }

  const needsPassword = ["passkey-start", "codes-start", "remove-passkey", "remove-codes"].includes(b.action);
  if (needsPassword) {
    if (!checkRateLimit(`account:${id}`, 10, 10 * 60_000)) return bad("Too many tries. Wait a few minutes.", 429);
    const me = db.prepare("SELECT password FROM users WHERE id = ?").get(id) as { password: string };
    if (typeof b.currentPassword !== "string" || !(await bcrypt.compare(b.currentPassword, me.password))) return bad("Your password isn't right");
  }
  /** This device just proved who it is, so it counts as having passed the second step. */
  const trustThis = async () => {
    session.user = { ...session.user!, d: rememberDevice(id, req, res, true).id };
    await session.save();
  };
  try {
    switch (b.action) {
      case "passkey-start": return res.json(await startPasskey(id, req, b.exact === true));
      case "passkey-finish": await finishPasskey(id, req, b.passkey); await trustThis(); break;
      case "codes-start": {
        const secret = newTotpSecret(), uri = totpUri(secret, startCodes(id, secret), new URL(originOf(req)).hostname), m = qr(uri);
        return res.json({ secret, uri, size: m.length, path: qrPath(m) });
      }
      case "codes-finish": finishCodes(id, b.code); await trustThis(); break;
      case "remove-passkey": if (!removePasskey(id, String(b.id))) return bad("That passkey isn't on your list any more."); break;
      case "remove-codes": removeCodes(id); break;
      default: return bad("Unknown action");
    }
  } catch (e) { return bad((e as Error).message); }
  await syncLock(id, needsPassword ? b.currentPassword : undefined);
  show();
}
