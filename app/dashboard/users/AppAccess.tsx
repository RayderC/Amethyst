"use client";

import { useState } from "react";
import { noFill, roleName, send, type AppInfo, type Other, type Person } from "./types";

/** One person's account in each app: make it, change its role or name, link one that's there already, or delete it. */
export default function AppAccess({ person, apps, others, reload }: { person: Person; apps: AppInfo[]; others: Other[]; reload: () => Promise<void> }) {
  const [names, setNames] = useState<Record<string, string>>({});
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  async function act(app: AppInfo, body: Record<string, unknown>, done: string) {
    setBusy(app.key); setError(""); setSaved("");
    try {
      const r = await send("/api/people", "POST", { userId: person.id, app: app.key, ...body });
      setSaved(r.message || done);
    } catch (e) { setError((e as Error).message); }
    setNames(n => { const c = { ...n }; delete c[app.key]; return c; });
    await reload();
    setBusy("");
  }

  return (
    <div>
      {error && <p className="form-error" role="alert" style={{ marginBottom: "8px" }}>{error}</p>}
      {saved && <p className="users-ok" role="status">{saved}</p>}
      <div className="app-rows">
        {apps.map(app => {
          const a = person.accounts[app.key];
          const blocked = person.blocked.includes(app.key);
          const free = others.filter(o => o.app === app.key);
          const off = app.state !== "on" || busy !== "";
          const rename = () => {
            const v = (names[app.key] ?? "").trim().toLowerCase();
            if (a && v && v !== a.username.toLowerCase()) act(app, { action: "change", username: v }, `Renamed in ${app.name}`);
          };
          return (
            <div key={app.key} className="app-row">
              <div className="app-row-name">
                <span className={`dot ${a && !a.disabled ? "dot-on" : ""}`} role="img" aria-label={a ? "Has an account" : "No account"} />
                <span><b>{app.name}</b>{(app.state !== "on" || a?.disabled) && <span className="form-hint app-row-note">{app.state !== "on" ? app.message : "Switched off there"}</span>}</span>
              </div>
              {app.state === "on" && a && <>
                <select className="form-select" aria-label={`Role in ${app.name}`} value={a.role} disabled={off}
                  onChange={e => act(app, { action: "change", role: e.target.value }, `${person.username} is now ${roleName(app.key, e.target.value)} in ${app.name}`)}>
                  {app.roles.map(r => <option key={r} value={r}>{roleName(app.key, r)}</option>)}
                </select>
                <input {...noFill} className="form-input" aria-label={`Username in ${app.name}`} disabled={off} value={names[app.key] ?? a.username}
                  onChange={e => setNames(n => ({ ...n, [app.key]: e.target.value }))} onBlur={rename}
                  onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
                <label className="users-check" title="Whether the Hub signs them in to this app">
                  <input type="checkbox" checked={!blocked} disabled={off} onChange={e => act(app, { action: "access", allowed: e.target.checked }, `Saved ${app.name}`)} /> Hub sign-in
                </label>
                <button type="button" className="btn btn-danger btn-sm" disabled={off} onClick={() => {
                  if (confirm(`Delete ${a.username}'s ${app.name} account, and what's in it? This cannot be undone.`)) act(app, { action: "remove" }, `Deleted from ${app.name}`);
                }}>Delete</button>
              </>}
              {app.state === "on" && !a && <>
                <select className="form-select" aria-label={`Role for a new ${app.name} account`} value={roles[app.key] ?? "user"} disabled={off} onChange={e => setRoles(r => ({ ...r, [app.key]: e.target.value }))}>
                  {app.roles.map(r => <option key={r} value={r}>{roleName(app.key, r)}</option>)}
                </select>
                <button type="button" className="btn btn-primary btn-sm" disabled={off} onClick={() => act(app, { action: "add", role: roles[app.key] ?? "user" }, `Made their ${app.name} account`)}>Add account</button>
                {free.length > 0 && (
                  <select className="form-select" aria-label={`Link an existing ${app.name} account`} value="" disabled={off} onChange={e => {
                    const o = free.find(x => String(x.id) === e.target.value);
                    if (o && confirm(`Link the ${app.name} account "${o.username}" to ${person.username}?`)) act(app, { action: "link", account: { app: app.key, id: o.id, was: o.username } }, `Linked in ${app.name}`);
                  }}>
                    <option value="">Link one that&apos;s there…</option>
                    {free.map(o => <option key={o.id} value={o.id}>{o.username}{o.name && o.name.toLowerCase() !== o.username.toLowerCase() ? ` (${o.name})` : ""}</option>)}
                  </select>
                )}
              </>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
