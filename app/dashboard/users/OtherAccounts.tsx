"use client";

import { useState } from "react";
import AppDots from "./AppDots";
import { noFill, roleName, send, type AppInfo, type Other, type Person } from "./types";

/** Accounts made in an app that nobody in Amethyst has yet. Ones with the same name are shown as one person. */
export default function OtherAccounts({ others, apps, people, reload, say }: { others: Other[]; apps: AppInfo[]; people: Person[]; reload: () => Promise<void>; say: (ok: string, bad?: string) => void }) {
  const [open, setOpen] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const groups = Object.entries(Object.groupBy(others, o => o.username.toLowerCase())) as [string, Other[]][];
  const appName = (k: string) => apps.find(a => a.key === k)?.name ?? k;
  const pick = (o: Other) => ({ app: o.app, id: o.id, was: o.username });

  /** Each app in turn. Says which didn't work. */
  async function each(list: Other[], body: Record<string, unknown>, done: string) {
    setBusy(true);
    const bad: string[] = [];
    for (const o of list) await send("/api/people", "POST", { ...body, account: pick(o) }).catch(e => bad.push(`${appName(o.app)}: ${(e as Error).message}`));
    say(bad.length < list.length ? done : "", bad.join(" "));
    await reload();
    setBusy(false);
    return !bad.length;
  }
  const toggle = (id: string, username: string) => { setOpen(open === id ? "" : id); setName(username); setPassword(""); };

  if (!groups.length) return null;
  return (
    <section className="stat-card users-card">
      <h2 className="users-h2">Only in an app</h2>
      <p className="form-hint" style={{ marginBottom: "12px" }}>These accounts were made in an app and aren&apos;t linked to anyone in Amethyst. Add someone here to give them more apps, or link them to a person above.</p>
      {groups.map(([key, list]) => {
        const first = list[0], mode = open.split(":")[1], isOpen = open.startsWith(`${key}:`);
        return (
          <div key={key} className="person-row">
            <div className="person-main">
              <p className="person-name"><b>{first.username}</b>
                {first.name && first.name.toLowerCase() !== key && <span className="form-hint">{first.name}</span>}
                {list.some(o => o.gone) && <span className="form-hint">Their Amethyst account was deleted</span>}</p>
              <AppDots list={list.map(o => ({ app: o.app, name: appName(o.app), role: o.role }))} />
            </div>
            <div className="person-actions">
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => toggle(`${key}:add`, key)}>Add to Amethyst</button>
              <select className="form-select" aria-label={`Link ${first.username} to someone`} value="" disabled={busy} onChange={e => {
                const p = people.find(x => String(x.id) === e.target.value);
                if (p && confirm(`Are ${first.username} and ${p.username} the same person? Their accounts will be linked.`)) each(list, { action: "link", userId: p.id }, `Linked ${first.username} to ${p.username}`);
              }}>
                <option value="">Link to…</option>
                {people.map(p => <option key={p.id} value={p.id}>{p.username}</option>)}
              </select>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => toggle(`${key}:edit`, first.username)}>Edit</button>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => { if (confirm(`Sign ${first.username} out of every device?`)) each(list, { action: "other", do: "signOut" }, `${first.username} is signed out.`); }}>Sign out</button>
              <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => {
                if (confirm(`Delete ${first.username} from ${list.map(o => appName(o.app)).join(" and ")}, and what's in the account? This cannot be undone.`)) each(list, { action: "other", do: "delete" }, `Deleted ${first.username}`);
              }}>Delete</button>
            </div>
            {isOpen && (
              <form className="person-form" onSubmit={async e => {
                e.preventDefault();
                if (mode === "edit") {
                  const renamed = name.trim().toLowerCase() !== key;
                  if ((renamed || password) && await each(list, { action: "other", do: "edit", ...(renamed ? { username: name } : {}), ...(password ? { password } : {}) }, "Saved")) setOpen("");
                  return;
                }
                setBusy(true);
                try {
                  const r = await send("/api/people", "POST", { action: "adopt", username: name, password: password || undefined, accounts: list.map(pick) });
                  say(`${name.trim().toLowerCase()} is in Amethyst now. Use Apps to add more apps.`, r.message);
                  setOpen("");
                  await reload();
                } catch (err) { say("", (err as Error).message); }
                setBusy(false);
              }}>
                <label className="form-group"><span className="form-label">Username</span>
                  <input {...noFill} className="form-input" value={name} onChange={e => setName(e.target.value)} required /></label>
                <label className="form-group"><span className="form-label">{mode === "edit" ? "New password" : "Password"}</span>
                  <input {...noFill} autoComplete="new-password" type="password" className="form-input" minLength={8} value={password} onChange={e => setPassword(e.target.value)}
                    placeholder={mode === "edit" ? "unchanged" : `keep the ${appName(first.app)} one`} /></label>
                {mode === "edit" && list.map(o => (
                  <label key={o.app} className="form-group"><span className="form-label">Role in {appName(o.app)}</span>
                    <select className="form-select" value={o.role} disabled={busy} onChange={e => each([o], { action: "other", do: "edit", role: e.target.value }, `Changed in ${appName(o.app)}`)}>
                      {(apps.find(a => a.key === o.app)?.roles ?? [o.role]).map(r => <option key={r} value={r}>{roleName(o.app, r)}</option>)}
                    </select></label>
                ))}
                <button className="btn btn-primary btn-sm" disabled={busy}>{busy ? "Saving…" : mode === "edit" ? "Save" : "Add"}</button>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen("")}>Cancel</button>
              </form>
            )}
          </div>
        );
      })}
    </section>
  );
}
