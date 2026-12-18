import { test } from "node:test";
import assert from "node:assert/strict";
import { accountForPass, checkedVia, signPass, signVia, verifyPass } from "../lib/ssoCore.ts";

const SECRET = "s".repeat(40);
const want = { aud: "https://sb.example", nonce: "n".repeat(20), app: "skybit" };
const pass = extra => verifyPass(SECRET, signPass(SECRET, { sub: "rayder", app: "skybit", aud: want.aud, nonce: want.nonce, ...extra }), want);

/** An app's accounts in memory. */
function store(users = [], roles = ["user", "mod", "admin"]) {
  let next = 100;
  const made = [];
  return {
    users, made, app: "SkyBit", roles,
    byExt: e => users.find(u => u.ext === e),
    byName: n => users.find(u => u.username.toLowerCase() === n.toLowerCase()),
    create(name, role, roleAt) { const u = { id: next++, username: name, role, ext: null, roleAt }; users.push(u); made.push(u); return u; },
    link(id, ext) { users.find(u => u.id === id).ext = ext; },
    setRole(id, role, at) { const u = users.find(x => x.id === id); u.role = role; u.roleAt = at; },
    otherAdmin: id => users.some(u => u.role === "admin" && u.id !== id),
  };
}

test("old-style pass (no extras) still verifies; bad extras are dropped", () => {
  const p = pass({});
  assert.equal(p.sub, "rayder");
  assert.equal(p.ext, undefined);
  const q = pass({ ext: "bad value!", create: "yes", role: "Admin<", roleAt: -5 });
  assert.equal(q.ext, undefined); assert.equal(q.create, undefined); assert.equal(q.role, undefined); assert.equal(q.roleAt, 0);
});

test("matches by name, then links, then finds by link after a rename", () => {
  const s = store([{ id: 1, username: "Rayder", role: "user", ext: null, roleAt: 0 }]);
  const a = accountForPass(pass({ ext: "inst:7" }), s);
  assert.equal(a.id, 1);
  assert.equal(s.users[0].ext, "inst:7");
  s.users[0].username = "renamed";
  assert.equal(accountForPass(pass({ ext: "inst:7", sub: "someone-else" }), s).id, 1);
});

test("no account and no permission to make one: readable error", () => {
  assert.throws(() => accountForPass(pass({ ext: "inst:7" }), store()), /no SkyBit account named "rayder"/);
});

test("makes the account when allowed, with Amethyst's role", () => {
  const s = store([{ id: 1, username: "admin", role: "admin", ext: null, roleAt: 0 }]);
  const a = accountForPass(pass({ ext: "inst:7", create: true, role: "mod", roleAt: 5 }), s);
  assert.equal(s.made.length, 1);
  assert.deepEqual([a.username, a.role, a.ext, a.roleAt], ["rayder", "mod", "inst:7", 5]);
});

test("role this app doesn't have: made as user, role ignored", () => {
  const s = store([], ["user", "admin"]);
  const a = accountForPass(pass({ ext: "inst:7", create: true, role: "mod", roleAt: 5 }), s);
  assert.equal(a.role, "user");
});

test("won't take over an account linked to another Amethyst user", () => {
  const s = store([{ id: 1, username: "rayder", role: "user", ext: "inst:9", roleAt: 0 }]);
  assert.throws(() => accountForPass(pass({ ext: "inst:7", create: true }), s), /different Amethyst user/);
});

test("newest role change wins: Amethyst vs the app's own admin page", () => {
  const s = store([{ id: 1, username: "rayder", role: "user", ext: "inst:7", roleAt: 0 }, { id: 2, username: "boss", role: "admin", ext: null, roleAt: 0 }]);
  accountForPass(pass({ ext: "inst:7", role: "admin", roleAt: 1000 }), s);
  assert.equal(s.users[0].role, "admin");
  // Changed in the app afterwards: Amethyst's older setting leaves it alone.
  s.setRole(1, "mod", 2000);
  accountForPass(pass({ ext: "inst:7", role: "admin", roleAt: 1000 }), s);
  assert.equal(s.users[0].role, "mod");
  // Changed in Amethyst after that: Amethyst wins again.
  accountForPass(pass({ ext: "inst:7", role: "user", roleAt: 3000 }), s);
  assert.equal(s.users[0].role, "user");
});

test("no role in the pass leaves the app's role alone", () => {
  const s = store([{ id: 1, username: "rayder", role: "mod", ext: "inst:7", roleAt: 0 }]);
  assert.equal(accountForPass(pass({ ext: "inst:7" }), s).role, "mod");
});

test("an admin-picked username moves the link to that account when it's free", () => {
  const s = store([
    { id: 1, username: "rayder", role: "user", ext: "inst:7", roleAt: 0 },
    { id: 2, username: "admin", role: "admin", ext: null, roleAt: 0 },
  ]);
  assert.equal(accountForPass(pass({ ext: "inst:7", sub: "admin", exact: true }), s).id, 2);
  assert.equal(s.users[0].ext, null);
  assert.equal(s.users[1].ext, "inst:7");
  // Not free (linked to someone else): stays on the linked account.
  s.users[0].ext = "inst:9";
  s.users[1].ext = "inst:7";
  assert.equal(accountForPass(pass({ ext: "inst:7", sub: "rayder", exact: true }), s).id, 2);
});

test("never demotes the app's last admin", () => {
  const s = store([{ id: 1, username: "rayder", role: "admin", ext: "inst:7", roleAt: 0 }]);
  accountForPass(pass({ ext: "inst:7", role: "user", roleAt: 9 }), s);
  assert.equal(s.users[0].role, "admin");
});

test("a Hub link's signed address is trusted only with the right secret, address and age", () => {
  const s = "k".repeat(40), o = "https://a.example.com", now = Date.now();
  const sig = signVia(s, o, now);
  assert.equal(checkedVia(s, o, sig, now), o);
  assert.equal(checkedVia("j".repeat(40), o, sig, now), null);
  assert.equal(checkedVia(s, "https://evil.example.com", sig, now), null);
  assert.equal(checkedVia(s, o, sig, now + 8 * 86400_000), null);
  assert.equal(checkedVia(s, o, "nonsense", now), null);
});

test("the pass carries Amethyst's address, and junk there is dropped", () => {
  const s = "k".repeat(40), want = { aud: "https://app.example.com", nonce: "n".repeat(20), app: "x" };
  const p = verifyPass(s, signPass(s, { sub: "a", app: "x", aud: want.aud, nonce: want.nonce, iss: "https://a.example.com" }), want);
  assert.equal(p.iss, "https://a.example.com");
  const q = verifyPass(s, signPass(s, { sub: "a", app: "x", aud: want.aud, nonce: want.nonce, iss: "javascript:alert(1)" }), want);
  assert.equal(q.iss, undefined);
});
