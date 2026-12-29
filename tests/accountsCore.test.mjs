import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({ resolve: (s, c, next) => next(s === "./ssoCore" ? "./ssoCore.ts" : s, c) });
const { answerAccounts, signAccounts } = await import("../lib/accountsCore.ts");

const SECRET = "s".repeat(40), HASH = "$2b$10$" + "a".repeat(53);
let n = 0;
function app(users) {
  let next = 50;
  const get = id => users.find(u => u.id === id);
  const a = {
    app: "Redline", roles: ["user", "planner", "admin"], list: () => users.map(u => ({ ...u, hasPassword: true })),
    byExt: e => users.find(u => u.ext === e), byName: x => users.find(u => u.username.toLowerCase() === x.toLowerCase()),
    create(username, role, roleAt) { const u = { id: next++, username, role, roleAt, ext: null }; users.push(u); return u; },
    link(id, ext) { get(id).ext = ext; }, setRole(id, role, roleAt) { Object.assign(get(id), { role, roleAt }); },
    otherAdmin: id => users.some(u => u.role === "admin" && u.id !== id),
    rename(id, x) { get(id).username = x; }, setPasswordHash(id, h) { get(id).hash = h; }, passwordHash: id => get(id).hash ?? "",
    signOut(id) { get(id).out = true; }, remove(id) { users.splice(users.indexOf(get(id)), 1); }, all: fn => fn(),
  };
  return b => { const raw = JSON.stringify({ ...b, rid: ++n }); return answerAccounts(SECRET, "redline", signAccounts(SECRET, "redline", raw), raw, a); };
}

test("only a fresh, unused, matching signature for this app gets in", () => {
  const raw = '{"action":"nope","rid":"x"}', now = Date.now(), go = (h, body = raw, s = SECRET) => answerAccounts(s, "redline", h, body, { all: f => f() }).status;
  const good = signAccounts(SECRET, "redline", raw, now);
  assert.equal(go(good), 400); // let in, unknown action
  assert.equal(go(good), 403); // used
  assert.equal(go(signAccounts(SECRET, "skybit", raw, now)), 403);
  assert.equal(go(signAccounts("x".repeat(40), "redline", raw, now)), 403);
  assert.equal(go(signAccounts(SECRET, "redline", raw, now - 90_000)), 403);
  assert.equal(go(signAccounts(SECRET, "redline", raw, now + 1), raw + " "), 403);
  assert.equal(go(good, raw, null), 403);
});

test("roles, renames and the only admin", () => {
  const users = [{ id: 1, username: "boss", role: "admin", roleAt: 0, ext: "i:1" }, { id: 2, username: "eli", role: "user", roleAt: 0, ext: "i:2" }];
  const go = app(users);
  assert.equal(go({ action: "update", ext: "i:2", role: "planner", roleAt: 5 }).json.account.role, "planner");
  assert.equal(go({ action: "update", ext: "i:2", role: "king" }).status, 400);
  assert.equal(go({ action: "update", ext: "i:1", role: "user" }).status, 400);
  assert.equal(go({ action: "delete", ext: "i:1" }).status, 400);
  go({ action: "update", ext: "i:2", username: "elias", ifName: "someone" }); assert.equal(users[1].username, "eli");
  go({ action: "update", ext: "i:2", username: "elias", ifName: "eli" }); assert.equal(users[1].username, "elias");
  assert.equal(go({ action: "update", ext: "i:2", username: "boss" }).status, 409);
  assert.equal(go({ action: "delete", id: 2, was: "wrong" }).status, 404);
  assert.equal(go({ action: "delete", id: 2, was: "elias" }).status, 200); assert.equal(users.length, 1);
});

test("create never takes over an account that's there", () => {
  const users = [{ id: 1, username: "zed", role: "admin", roleAt: 0, ext: null }], go = app(users);
  assert.equal(go({ action: "create", ext: "i:9", username: "Zed", hash: HASH }).status, 409);
  assert.equal(go({ action: "create", ext: "i:9", username: "new", hash: "plain" }).status, 400);
  assert.equal(go({ action: "create", ext: "i:9", username: "new", hash: HASH }).json.account.ext, "i:9");
  assert.equal(go({ action: "create", ext: "i:9", username: "again" }).json.account.username, "new");
});
