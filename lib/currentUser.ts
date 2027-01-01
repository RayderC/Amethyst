import db from "./db";
import type { User } from "./session";

/**
 * The account a session belongs to, as it is now. Null once the account is gone, its password was reset, or the
 * device was removed from the person's list. Sessions from before those existed count as version 0 and no device.
 */
export function currentUser(u: User): User | null {
  const row = db.prepare("SELECT id, username, is_admin, token_version FROM users WHERE id = ?").get(u.id) as
    | { id: number; username: string; is_admin: number; token_version: number } | undefined;
  if (!row || (u.v ?? 0) !== row.token_version) return null;
  if (u.d !== undefined && !db.prepare("SELECT 1 FROM devices WHERE id = ? AND user_id = ?").get(u.d, u.id)) return null;
  return { id: row.id, username: row.username, isAdmin: row.is_admin === 1, v: row.token_version, ...(u.d !== undefined ? { d: u.d } : {}) };
}
