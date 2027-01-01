"use client";

import { startRegistration } from "@simplewebauthn/browser";
import { useCallback, useEffect, useState } from "react";
import { send } from "../dashboard/users/types";

type Passkey = { id: string; name: string; domain: string; here: boolean; createdAt: string; usedAt: string | null };
type Device = { id: number; name: string; ip: string | null; at: string; trusted: boolean; current: boolean };
type State = { passkeys: Passkey[]; codes: boolean; canPasskey: boolean; devices: Device[] };
type Setup = { secret: string; uri: string; size: number; path: string };
type Ask = { what: "passkey" | "codes" | "remove-codes" } | { what: "remove-passkey"; id: string };
type Options = Parameters<typeof startRegistration>[0]["optionsJSON"];

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const post = <T,>(body: object) => send<T>("/api/second-step", "POST", body);
const LABEL = { passkey: "Add a passkey", codes: "Set up codes", "remove-codes": "Turn off codes", "remove-passkey": "Remove this passkey" };

/** Everyone's own second step at sign-in, and the devices they're signed in on. */
export default function SecondStepCard() {
  const [s, setS] = useState<State | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const load = useCallback(() => send<State>("/api/second-step", "GET").then(setS).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);
  if (!s) return null;
  const on = s.codes || s.passkeys.length > 0;

  async function run(fn: () => Promise<string>) {
    setBusy(true); setMsg(null);
    try { const text = await fn(); setMsg(text ? { text } : null); }
    catch (e) { setMsg({ text: (e as Error).message, bad: true }); }
    setBusy(false);
  }
  const open = (a: Ask) => { setAsk(a); setSetup(null); setPassword(""); setMsg(null); };
  const done = (next: State) => { setS(next); setAsk(null); setSetup(null); setPassword(""); setCode(""); };

  async function addPasskey(): Promise<string> {
    for (const exact of [false, true]) {
      const optionsJSON = await post<Options>({ action: "passkey-start", currentPassword: password, exact });
      let passkey;
      try { passkey = await startRegistration({ optionsJSON }); }
      catch (e) {
        const { code: why, name } = e as { code?: string; name?: string };
        // A shared ending like duckdns.org can't be used, so tie it to this exact address instead.
        if (why === "ERROR_INVALID_RP_ID" && !exact) continue;
        throw new Error(why === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" || name === "InvalidStateError" ? "This device already has a passkey here."
          : name === "NotAllowedError" ? "It was cancelled or took too long. Try again." : "This device couldn't make a passkey.");
      }
      done(await post<State>({ action: "passkey-finish", passkey }));
      return "Passkey added. New devices will ask for it after your password.";
    }
    return "";
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ask) return;
    run(async () => {
      if (ask.what === "passkey") return addPasskey();
      if (ask.what === "codes") { setSetup(await post<Setup>({ action: "codes-start", currentPassword: password })); return ""; }
      const next = await post<State>({ action: ask.what, currentPassword: password, id: "id" in ask ? ask.id : undefined });
      done(next);
      return next.codes || next.passkeys.length ? "Removed." : "Your second step is off. Your password is enough now.";
    });
  };

  return (
    <>
      <div className="card ops-card account-card" id="second-step">
        <div className="ops-head"><h2 className="users-h2">Second step</h2><span className={`ops-badge${on ? " on" : ""}`}>{on ? "On" : "Off"}</span></div>
        <p className="form-hint">Optional. After your password, a new device also needs your face, fingerprint or a 6-digit code. Devices that passed it once aren&apos;t asked again.</p>

        {s.passkeys.map(p => (
          <div key={p.id} className="ops-row">
            <span><b>Passkey</b> <span className="ops-muted">{p.name} · added {day(p.createdAt)}{p.here ? "" : ` · only works at ${p.domain}`}</span></span>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => open({ what: "remove-passkey", id: p.id })}>Remove</button>
          </div>
        ))}
        {s.codes && (
          <div className="ops-row">
            <span><b>Codes</b> <span className="ops-muted">from your authenticator app</span></span>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => open({ what: "remove-codes" })}>Turn off</button>
          </div>
        )}
        {s.passkeys.length > 0 && !s.codes && <p className="form-hint">Set up codes too. Passkeys only work at the address you made them on, and codes are your way in if you lose the device.</p>}
        {on && <p className="form-hint">Lost both? An admin can turn your second step off on the Users page.</p>}

        {!setup && (
          <div className="ops-actions">
            {s.canPasskey && <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => open({ what: "passkey" })}>{LABEL.passkey}</button>}
            {!s.codes && <button type="button" className={`btn ${s.canPasskey ? "btn-secondary" : "btn-primary"} btn-sm`} disabled={busy} onClick={() => open({ what: "codes" })}>{LABEL.codes}</button>}
          </div>
        )}
        {!s.canPasskey && <p className="form-hint">To add Face ID, a fingerprint or Windows Hello, open Amethyst at its https address.</p>}

        {ask && !setup && (
          <form className="second-form" onSubmit={submit}>
            <label className="form-group"><span className="form-label">Your password, to be sure it&apos;s you</span>
              <input className="form-input" type="password" autoComplete="current-password" autoFocus value={password} onChange={e => setPassword(e.target.value)} required /></label>
            <div className="ops-actions">
              <button className={`btn btn-sm ${ask.what.startsWith("remove") ? "btn-danger" : "btn-primary"}`} disabled={busy || !password}>{busy ? "Working…" : LABEL[ask.what]}</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAsk(null)}>Cancel</button>
            </div>
          </form>
        )}
        {setup && (
          <form className="second-form" onSubmit={e => { e.preventDefault(); run(async () => { done(await post<State>({ action: "codes-finish", code })); return "Codes are on."; }); }}>
            <p className="form-hint">Scan this with an authenticator app, like Apple Passwords or Google Authenticator. On this phone? <a href={setup.uri}>Open it in your app</a>.</p>
            <svg className="second-qr" viewBox={`-4 -4 ${setup.size + 8} ${setup.size + 8}`} shapeRendering="crispEdges" role="img" aria-label="QR code for your authenticator app">
              <rect x="-4" y="-4" width={setup.size + 8} height={setup.size + 8} fill="#fff" /><path d={setup.path} fill="#000" />
            </svg>
            <p className="form-hint">Or type this in: <code className="sso-code">{setup.secret.match(/.{4}/g)!.join(" ")}</code></p>
            <label className="form-group"><span className="form-label">The 6-digit code it shows</span>
              <input className="form-input" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={e => setCode(e.target.value)} required /></label>
            <div className="ops-actions">
              <button className="btn btn-primary btn-sm" disabled={busy || code.replace(/\s/g, "").length !== 6}>{busy ? "Checking…" : "Turn on codes"}</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setSetup(null); setAsk(null); setCode(""); }}>Cancel</button>
            </div>
          </form>
        )}
        {msg && <p className={msg.bad ? "form-error" : "users-ok"} style={{ margin: 0 }} role="status">{msg.text}</p>}
      </div>

      <div className="card ops-card account-card" id="devices">
        <h2 className="users-h2">Your devices</h2>
        <p className="form-hint">Where you&apos;ve signed in. Removing one signs it out. On an iPhone, the Home Screen app and Safari count as two.</p>
        {s.devices.map(d => (
          <div key={d.id} className="ops-row">
            <span><b>{d.name}</b> <span className="ops-muted">{d.ip ?? "this network"} · {day(d.at)}{on && d.trusted ? " · passed the second step" : ""}</span></span>
            {d.current ? <span className="ops-badge on">This one</span>
              : <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => run(async () => { setS(await post<State>({ action: "remove-device", id: d.id })); return ""; })}>Remove</button>}
          </div>
        ))}
        {!s.devices.some(d => d.current) && <p className="form-hint">Devices show up here the next time they sign in.</p>}
      </div>
    </>
  );
}
