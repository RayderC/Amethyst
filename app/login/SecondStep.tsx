"use client";

import { startAuthentication, WebAuthnAbortService } from "@simplewebauthn/browser";
import { useCallback, useEffect, useRef, useState } from "react";

export type Choices = { passkey: boolean; code: boolean; elsewhere: string | null };
type Options = Parameters<typeof startAuthentication>[0]["optionsJSON"];

async function post(body: object) {
  const r = await fetch("/api/login/second", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.message || "That didn't work"), { again: !!j.again });
  return j;
}

/** After the right password on a device that hasn't passed the second step. `onBack`: start over from the password. */
export default function SecondStep({ choices, onDone, onBack }: { choices: Choices; onDone: () => void; onBack: (message?: string) => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [coding, setCoding] = useState(false);
  const [error, setError] = useState("");
  const started = useRef(false);
  const turn = useRef(0);

  const attempt = useCallback(async (fn: () => Promise<unknown>) => {
    const mine = ++turn.current;
    setBusy(true); setError("");
    try { await fn(); onDone(); return; }
    catch (e) {
      if (mine !== turn.current) return; // a code was typed instead
      if ((e as { again?: boolean }).again) { onBack((e as Error).message); return; }
      const name = (e as Error).name;
      setError(name === "NotAllowedError" || name === "AbortError" ? "It was cancelled or took too long. Try again." : name === "Error" ? (e as Error).message : "This device couldn't use the passkey.");
      setCode("");
    }
    setBusy(false);
  }, [onDone, onBack]);
  const usePasskey = useCallback(() => attempt(async () => {
    const optionsJSON = await post({ ask: true }) as Options;
    await post({ passkey: await startAuthentication({ optionsJSON }) });
  }), [attempt]);

  // Straight to Face ID. If the browser wants a tap first, the button is there.
  useEffect(() => {
    if (started.current || !choices.passkey) return;
    started.current = true;
    const t = setTimeout(usePasskey, 0);
    return () => { clearTimeout(t); started.current = false; };
  }, [choices.passkey, usePasskey]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      {error && <p className="form-error" role="alert">{error}</p>}
      {choices.passkey && <button type="button" className="btn btn-primary" disabled={busy} onClick={usePasskey}>{busy ? "Waiting…" : "Use your passkey"}</button>}
      {choices.code && (
        <form style={{ display: "flex", flexDirection: "column", gap: "18px" }} onSubmit={e => { e.preventDefault(); setCoding(true); attempt(() => { WebAuthnAbortService.cancelCeremony(); return post({ code }); }).finally(() => setCoding(false)); }}>
          <div className="form-group">
            <label className="form-label" htmlFor="code">{choices.passkey ? "Or the code from your authenticator app" : "The code from your authenticator app"}</label>
            <input id="code" className="form-input" style={{ fontSize: 16 }} inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus={!choices.passkey} value={code} onChange={e => setCode(e.target.value)} />
          </div>
          <button className={`btn ${choices.passkey ? "btn-secondary" : "btn-primary"}`} disabled={coding || code.replace(/\s/g, "").length !== 6}>Sign In</button>
        </form>
      )}
      {choices.elsewhere && <p className="ops-hint">Your passkey only works at <b>https://{choices.elsewhere}</b> and addresses under it. Sign in there, or ask an admin to turn your second step off.</p>}
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => { turn.current++; WebAuthnAbortService.cancelCeremony(); onBack(); }}>Back</button>
    </div>
  );
}
