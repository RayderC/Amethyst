import { getIronSession, type IronSession } from "iron-session";
import type { NextApiRequest, NextApiResponse } from "next";
import { currentUser } from "./currentUser";
import { sessionOptionsFor, type User } from "./session";

/** `half`: the password was right and the second step is still to come. It gives no access by itself. */
export type SessionData = { user?: User; half?: string };

/**
 * Checks the session cookie against the current account. The cookie alone would keep a deleted
 * admin working until it expired.
 */
export function verify(session: IronSession<SessionData>) {
  if (!session.user) return session;
  const user = currentUser(session.user);
  if (user) session.user = user;
  else if (session.half) delete session.user;
  else session.destroy();
  return session;
}

/** For pages/api routes. */
export async function getApiSession(req: NextApiRequest, res: NextApiResponse) {
  return verify(await getIronSession<SessionData>(req, res, sessionOptionsFor(req.headers["x-forwarded-proto"])));
}
