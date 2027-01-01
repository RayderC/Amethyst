// Turns someone's second step off from the server, for when nobody can get in to do it on the Users page:
//   docker exec -u node amethyst node reset-second-step.mjs <username>
import Database from "better-sqlite3";

const name = (process.argv[2] ?? "").trim().toLowerCase();
const db = new Database(process.env.DATABASE_PATH || "amethyst.db", { fileMustExist: true });
db.pragma("busy_timeout = 5000");
const user = name && db.prepare("SELECT id FROM users WHERE username = ?").get(name);
if (!user) {
  console.error(name ? `There's nobody called "${name}".` : "Say who: node reset-second-step.mjs <username>");
  console.error(`People: ${db.prepare("SELECT username FROM users ORDER BY id").pluck().all().join(", ")}`);
  process.exit(1);
}
db.transaction(() => {
  db.prepare("DELETE FROM passkeys WHERE user_id = ?").run(user.id);
  db.prepare("UPDATE users SET totp_secret = '', totp_last = 0 WHERE id = ?").run(user.id);
  db.prepare("UPDATE devices SET trusted = 0 WHERE user_id = ?").run(user.id);
})();
console.log(`${name} can sign in with just their password now.`);
