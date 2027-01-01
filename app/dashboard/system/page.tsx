"use client";

import { useEffect, useState } from "react";
import { BackupsCard, SignInsCard, UpdateNotice } from "../../components/OpsCards";
import { HealthCard } from "../../components/HealthCard";

/** Server health, updates, backups, shared login and your sign-ins. */
export default function SystemPage() {
  return (
    <>
      <div className="dash-header">
        <div>
          <h1 className="dash-title">System</h1>
          <p className="dash-subtitle">Who can see the site, server health, updates, backups, shared login and sign-ins.</p>
        </div>
      </div>
      <SiteModeCard />
      <UpdateNotice />
      <HealthCard />
      <SsoCard />
      <BackupsCard />
      <SignInsCard />
    </>
  );
}

function SsoCard() {
  const [state, setState] = useState<{ enabled: boolean; secret: string | null; onlyAmethyst: boolean } | null>(null);
  const [shown, setShown] = useState(false);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const call = async (method: string, body?: object) => {
    setBusy(true); setMsg("");
    const r = await fetch("/api/admin/sso", { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) }).catch(() => null);
    const j = await r?.json().catch(() => null);
    if (r?.ok && j) setState(j); else setMsg(j?.message || "That didn't work");
    setBusy(false);
  };
  useEffect(() => { call("GET"); }, []);
  if (!state) return null;
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  return (
    <div className="card ops-card" id="sso">
      <div className="ops-head"><h2 className="ops-title">Sign in with Amethyst</h2><span className={`ops-badge${state.enabled ? " on" : ""}`}>{state.enabled ? "On" : "Off"}</span></div>
      <p className="ops-hint">
        Lets people sign in to SkyBit, ComicOrbit, AstroFit, NitroLog, LunarPage and VoidBox with their Amethyst account. It matches by username,
        so the person needs an account with the same name in that app. Their own password still works there too.
      </p>
      {!state.enabled ? (
        <button type="button" className="btn btn-primary btn-sm" onClick={() => call("POST")}>Turn on shared login</button>
      ) : (
        <>
          <ol className="sso-steps">
            <li>In each app, open its admin page and find <b>Sign in with Amethyst</b>.</li>
            <li>Put in this Amethyst&apos;s address: <code className="sso-code">{origin}</code></li>
            <li>Paste this shared secret:
              <div className="sso-secret">
                <code className="sso-code" data-secret>{shown ? state.secret : "•".repeat(24)}</code>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={async () => {
                  try { await navigator.clipboard.writeText(state.secret ?? ""); setMsg("Copied."); } catch { setShown(true); setMsg("Select it and copy."); }
                }}>Copy</button>
              </div>
            </li>
            <li>The app&apos;s login page then has a <b>Sign in with Amethyst</b> button.</li>
          </ol>
          {msg && <p className="ops-hint" role="status">{msg}</p>}
          <p className="ops-hint">Treat the secret like a password: anyone with it could sign in to those apps as anyone. If it leaks, make a new one and paste it into each app again.</p>
          <div className="ops-head" style={{ marginTop: 14 }}><h3 className="health-sub" style={{ margin: 0 }}>Apps only through Amethyst</h3><span className={`ops-badge${state.onlyAmethyst ? " on" : ""}`}>{state.onlyAmethyst ? "On" : "Off"}</span></div>
          <p className="ops-hint">
            For people with a second step. The apps&apos; own sign-in pages only ask for a password, which goes around it. On: those people&apos;s passwords
            stop working in the apps, and the Amethyst button is their only way in, so if Amethyst is down they can&apos;t sign in there. Switching signs
            them out of the apps. Off: their Amethyst password works in the apps again (in VoidBox, after their next sign-in here).
          </p>
          <div className="ops-actions" style={{ marginBottom: 14 }}>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => {
              if (state.onlyAmethyst || confirm("Turn this on? Test your own second step first. Anyone with a second step can then only open the apps through Amethyst.")) call("PUT", { onlyAmethyst: !state.onlyAmethyst });
            }}>{busy ? "Working…" : state.onlyAmethyst ? "Turn off" : "Turn on"}</button>
          </div>
          <div className="ops-actions">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { if (confirm("Make a new secret? Each app stops accepting Amethyst sign-ins until you paste the new one in.")) call("POST"); }}>Make a new secret</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { if (confirm("Turn shared login off?")) call("DELETE"); }}>Turn off</button>
          </div>
        </>
      )}
    </div>
  );
}


/** Public: the home page and projects are for everyone. Private: visitors only get the sign-in page. */
function SiteModeCard() {
  const [mode, setMode] = useState<"public" | "private" | null>(null);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    fetch("/api/site-config").then(r => (r.ok ? r.json() : null)).then(d => setMode(d?.site_mode === "private" ? "private" : "public")).catch(() => {});
  }, []);
  async function set(m: "public" | "private") {
    setMsg("");
    const r = await fetch("/api/site-config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ site_mode: m }) });
    if (r.ok) { setMode(m); setMsg(m === "private" ? "Private: visitors now only see the sign-in page." : "Public: the home page and projects are open to everyone again."); }
    else setMsg((await r.json().catch(() => ({}))).message || "Couldn't change it");
  }
  if (!mode) return null;
  return (
    <div className="card ops-card" id="visibility">
      <div className="ops-head"><h2 className="ops-title">Who can see this site</h2><span className={`ops-badge${mode === "public" ? " on" : ""}`}>{mode === "public" ? "Public" : "Private"}</span></div>
      <p className="ops-hint">
        <b>Public</b>: anyone can see your home page and projects. <b>Private</b>: there is no home page; visitors only get the sign-in
        page, and the home page, projects and their pictures need an account. Signed in, everyone lands on the Hub (it still needs an
        account); the dashboard stays one click away. Sign in with Amethyst keeps working for your apps either way.
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className={`btn btn-sm ${mode === "public" ? "btn-primary" : "btn-ghost"}`} onClick={() => set("public")} aria-pressed={mode === "public"}>Public</button>
        <button type="button" className={`btn btn-sm ${mode === "private" ? "btn-primary" : "btn-ghost"}`} onClick={() => set("private")} aria-pressed={mode === "private"}>Private</button>
      </div>
      {msg && <p className="ops-hint" role="status" style={{ marginTop: 10 }}>{msg}</p>}
    </div>
  );
}
