import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { base32, checkCode, codeAt, newTotpSecret, totpUri } from "../lib/totp.ts";
import { qr } from "../lib/qr.ts";
import { passkeyDomain, passkeyHost, worksAt } from "../lib/passkeyHost.ts";

test("codes match the standard's own examples (RFC 6238)", () => {
  const secret = base32(Buffer.from("12345678901234567890"));
  for (const [t, code] of [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]]) {
    assert.equal(codeAt(secret, Math.floor(t / 30)), code);
  }
});

test("a code works for a step either side, once, and nothing else does", () => {
  const s = newTotpSecret(), now = 1_800_000_000_000, step = now / 30_000;
  assert.match(s, /^[A-Z2-7]{32}$/);
  for (const d of [-1, 0, 1]) assert.equal(checkCode(s, codeAt(s, step + d), 0, now), step + d);
  const c = codeAt(s, step);
  assert.equal(checkCode(s, ` ${c.slice(0, 3)} ${c.slice(3)}`, 0, now), step);
  assert.equal(checkCode(s, c, step, now), null);
  assert.equal(checkCode("", c, 0, now), null);
  for (const bad of ["", "12345", "1234567", "abcdef", null, 123456, {}]) assert.equal(checkCode(s, bad, 0, now), null);
  const far = codeAt(s, step + 5);
  if (![-1, 0, 1].some(d => codeAt(s, step + d) === far)) assert.equal(checkCode(s, far, 0, now), null);
});

test("the authenticator link keeps odd names whole", () => {
  const u = new URL(totpUri("ABC", "a b&c", "x.example"));
  assert.equal(decodeURIComponent(u.pathname.slice(1)), "Amethyst (x.example):a b&c");
  assert.deepEqual([u.searchParams.get("secret"), u.searchParams.get("issuer")], ["ABC", "Amethyst (x.example)"]);
});

test("QR codes are the same as a known good maker's", () => {
  // Checked against the qrcode-terminal package for 91 lengths when this was written; these pin it.
  const sum = t => crypto.createHash("sha256").update(qr(t, 0).map(r => r.map(Number).join("")).join("\n")).digest("hex").slice(0, 16);
  assert.deepEqual([["a", 21], ["a".repeat(120), 41], ["a".repeat(271), 57]].map(([t, n]) => [qr(t).length === n, sum(t)]), [[true,"bf35b1e154e92eb4"],[true,"f60cfd8a6659fddd"],[true,"9a71ade89b10d880"]]);
  assert.throws(() => qr("a".repeat(272)));
});

test("passkeys need https and a name, and follow the main domain", () => {
  assert.deepEqual(["https://a.example.com", "http://a.example.com", "http://192.168.1.5:3000", "https://192.168.1.5", "https://[::1]", "http://localhost:3000", "https://box"].map(passkeyHost),
    ["a.example.com", null, null, null, null, "localhost", null]);
  assert.deepEqual([passkeyDomain("a.example.com", false), passkeyDomain("example.com", false), passkeyDomain("me.duckdns.org", true), passkeyDomain("localhost", false)], ["example.com", "example.com", "me.duckdns.org", "localhost"]);
  assert.ok(worksAt("example.com", "a.example.com") && worksAt("example.com", "example.com"));
  assert.ok(!worksAt("example.com", "notexample.com") && !worksAt("a.example.com", "example.com") && !worksAt("example.com", null));
});
