"use client";

import { useCallback, useEffect, useState } from "react";
import AppAccess from "./AppAccess";
import AppDots from "./AppDots";
import OtherAccounts from "./OtherAccounts";
import { noFill, outcomeText, roleName, send, type Outcome, type Overview, type Person } from "./types";

export default function UsersPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [me, setMe] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<{ id: number; what: "edit" | "apps" } | null>(null);
  const [edit, setEdit] = useState({ username: "", password: "", isAdmin: false });

  const load = useCallback(async () => {
    try { setData(await send<Overview>("/api/people", "GET")); }
    catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => {
    load();
    fetch("/api/user").then(r => (r.ok ? r.json() : null)).then(u => setMe(u?.id ?? null)).catch(() => {});
  }, [load]);

  const say = (ok: string, bad = "") => { setSuccess(ok); setError(bad); };
  async function run(fn: () => Promise<string>) {
    setBusy(true); say("");
    try { setSuccess(await fn()); return true; }
    catch (e) { setError((e as Error).message); return false; }
    finally { await load(); setBusy(false); }
  }
  const appName = (k: string) => data?.apps.find(a => a.key === k)?.name ?? k;

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form);
    const username = String(f.get("username")).trim().toLowerCase();
    const ok = await run(async () => {
      const r = await send<{ apps?: Outcome[] }>("/api/register", "POST", {
        username, password: f.get("password"), isAdmin: f.get("isAdmin") === "on", apps: Object.entries(picked).map(([app, role]) => ({ app, role })),
      });
      return `Created ${username}. ${outcomeText(r.apps)}`;
    });
    if (ok) { form.reset(); setPicked({}); }
  }

  async function saveEdit(p: Person) {
    const body: Record<string, unknown> = {};
    if (edit.username.trim().toLowerCase() !== p.username) body.username = edit.username;
    if (edit.password) body.password = edit.password;
    if (edit.isAdmin !== (p.is_admin === 1)) body.isAdmin = edit.isAdmin;
    if (!Object.keys(body).length) { setOpen(null); return; }
    if (await run(async () => `Saved ${edit.username.trim().toLowerCase()}. ${outcomeText((await send<{ apps?: Outcome[] }>(`/api/users/${p.id}`, "PATCH", body)).apps)}`)) setOpen(null);
  }

  const troubled = data?.apps.filter(a => a.state !== "on") ?? [];
  return (
    <>
      <div className="dash-header">
        <div>
          <h1 className="dash-title">Users</h1>
          <p className="dash-subtitle">Everyone, in Amethyst and in your apps. Changes here reach the apps right away.</p>
        </div>
      </div>
      <div aria-live="polite">
        {error && <p className="form-error users-msg">{error}</p>}
        {success && <p className="users-ok users-msg">{success}</p>}
      </div>

      {troubled.length > 0 && (
        <section className="stat-card users-card">
          <h2 className="users-h2">Apps Amethyst can&apos;t manage right now</h2>
          {troubled.map(a => <p key={a.key} className="form-hint"><b>{a.name}:</b> {a.message}</p>)}
        </section>
      )}
      {data && data.jobs.length > 0 && (
        <section className="stat-card users-card">
          <h2 className="users-h2">Changes that haven&apos;t happened yet</h2>
          {data.jobs.map(j => (
            <div key={j.id} className="person-name" style={{ marginBottom: "6px" }}>
              <span className="form-hint"><b>{appName(j.app)}:</b> {j.label}. {j.error ? `It didn't work: ${j.error}` : "Waiting for the app to answer."}</span>
              {j.error && <button className="btn btn-primary btn-sm" onClick={() => run(async () => { await send("/api/people", "POST", { action: "dismiss", id: j.id }); return ""; })}>Dismiss</button>}
            </div>
          ))}
        </section>
      )}

      <section className="stat-card users-card">
        <h2 className="users-h2">Add a person</h2>
        <form onSubmit={create} className="users-new">
          <div className="person-form">
            <label className="form-group"><span className="form-label">Username</span>
              <input {...noFill} name="username" className="form-input" placeholder="newuser" required /></label>
            <label className="form-group"><span className="form-label">Password</span>
              <input {...noFill} autoComplete="new-password" type="password" name="password" className="form-input" placeholder="At least 8 characters" minLength={8} required /></label>
            <label className="users-check"><input type="checkbox" name="isAdmin" /> Amethyst admin</label>
          </div>
          <span className="form-label">Make accounts in</span>
          <div className="app-picks">
            {data?.apps.filter(a => a.state === "on" || a.state === "down").map(a => (
              <div key={a.key} className="app-pick">
                <label className="users-check"><input type="checkbox" checked={a.key in picked} onChange={e => setPicked(p => { const c = { ...p }; if (e.target.checked) c[a.key] = "user"; else delete c[a.key]; return c; })} /> {a.name}</label>
                {a.key in picked && (
                  <select className="form-select" aria-label={`Role in ${a.name}`} value={picked[a.key]} onChange={e => setPicked(p => ({ ...p, [a.key]: e.target.value }))}>
                    {a.roles.map(r => <option key={r} value={r}>{roleName(a.key, r)}</option>)}
                  </select>
                )}
              </div>
            ))}
          </div>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !data}>{busy ? "Working…" : "Create"}</button>
        </form>
      </section>

      {!data ? <p className="form-hint" style={{ padding: "40px 0" }}>{error ? "" : "Asking your apps…"}</p> : (
        <>
          <section className="stat-card users-card">
            <h2 className="users-h2">People</h2>
            {data.people.map(p => (
              <div key={p.id} className="person-row">
                <div className="person-main">
                  <p className="person-name"><b>{p.username}</b>{p.is_admin === 1 && <span className="form-hint">Amethyst admin</span>}{p.second && <span className="form-hint">Second step on</span>}</p>
                  <AppDots list={data.apps.flatMap(a => { const x = p.accounts[a.key]; return x ? [{ app: a.key, name: a.name, role: x.role }] : []; })} />
                </div>
                <div className="person-actions">
                  <button className="btn btn-primary btn-sm" aria-expanded={open?.id === p.id && open.what === "apps"} onClick={() => setOpen(open?.id === p.id && open.what === "apps" ? null : { id: p.id, what: "apps" })}>Apps</button>
                  <button className="btn btn-primary btn-sm" aria-expanded={open?.id === p.id && open.what === "edit"} onClick={() => {
                    setEdit({ username: p.username, password: "", isAdmin: p.is_admin === 1 });
                    setOpen(open?.id === p.id && open.what === "edit" ? null : { id: p.id, what: "edit" });
                  }}>Edit</button>
                  <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => {
                    if (!confirm(p.id === me ? "Sign out of every app, and out of Amethyst on your other devices?" : `Sign ${p.username} out of Amethyst and every app, on every device?`)) return;
                    run(async () => `${p.username} is signed out of Amethyst${p.id === me ? " on your other devices" : ""}. ${outcomeText((await send<{ apps?: Outcome[] }>("/api/admin/sign-out", "POST", { userId: p.id })).apps)}`);
                  }}>Sign out everywhere</button>
                  {p.id !== me && <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => {
                    const where = data.apps.filter(a => p.accounts[a.key]).map(a => a.name);
                    if (!confirm(`Delete ${p.username} from Amethyst${where.length ? ` and from ${where.join(", ")}, with everything in those accounts` : ""}? This cannot be undone.`)) return;
                    run(async () => `Deleted ${p.username}. ${outcomeText((await send<{ apps?: Outcome[] }>(`/api/users/${p.id}`, "DELETE")).apps)}`);
                  }}>Delete</button>}
                </div>
                {open?.id === p.id && open.what === "edit" && (
                  <form className="person-form" onSubmit={e => { e.preventDefault(); saveEdit(p); }}>
                    <label className="form-group"><span className="form-label">Username</span>
                      <input {...noFill} className="form-input" value={edit.username} onChange={e => setEdit({ ...edit, username: e.target.value })} required /></label>
                    <label className="form-group"><span className="form-label">New password</span>
                      <input {...noFill} autoComplete="new-password" type="password" minLength={8} className="form-input" placeholder="unchanged" value={edit.password} onChange={e => setEdit({ ...edit, password: e.target.value })} /></label>
                    <label className="users-check"><input type="checkbox" checked={edit.isAdmin} onChange={e => setEdit({ ...edit, isAdmin: e.target.checked })} /> Amethyst admin</label>
                    <button className="btn btn-primary btn-sm" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen(null)}>Cancel</button>
                    {p.second && p.id !== me && <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => {
                      if (!confirm(`Turn off ${p.username}'s second step? Only do this if you're sure it's them asking. Their password alone will be enough until they set it up again.`)) return;
                      run(async () => { await send("/api/admin/second-step", "POST", { userId: p.id }); return `${p.username}'s second step is off.`; });
                    }}>Turn off second step</button>}
                    <p className="form-hint" style={{ flexBasis: "100%" }}>The name and password change in their apps too. A new password signs {p.id === me ? "you out of the apps and your other devices" : `${p.username} out everywhere`}.</p>
                  </form>
                )}
                {open?.id === p.id && open.what === "apps" && <AppAccess person={p} apps={data.apps} others={data.others} reload={load} />}
              </div>
            ))}
          </section>
          <OtherAccounts others={data.others} apps={data.apps} people={data.people} reload={load} say={say} />
        </>
      )}
    </>
  );
}
