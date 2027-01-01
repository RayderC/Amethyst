"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Navigation from "../components/Navigation";
import { AlertsToggle } from "../components/HealthCard";
import { SignInsCard } from "../components/OpsCards";
import SecondStepCard from "../components/SecondStepCard";
import { outcomeText, send, type Outcome } from "../dashboard/users/types";

/** Everyone's own settings: username, password, and signing out. */
export default function AccountPage() {
  const router = useRouter();
  const [me, setMe] = useState<string | null>(null);
  const [f, setF] = useState({ username: "", password: "", again: "", currentPassword: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  useEffect(() => {
    fetch("/api/user").then(r => (r.ok ? r.json() : null)).then(u => {
      if (!u) { router.replace("/login?next=/account"); return; }
      setMe(u.username);
      setF(x => ({ ...x, username: u.username }));
    }).catch(() => router.replace("/login?next=/account"));
  }, [router]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setSaved("");
    if (f.password !== f.again) { setError("The two new passwords don't match"); return; }
    setBusy(true);
    try {
      const r = await send<{ username: string; apps?: Outcome[] }>("/api/account", "PATCH", { currentPassword: f.currentPassword, username: f.username, password: f.password || undefined });
      setMe(r.username);
      setF({ username: r.username, password: "", again: "", currentPassword: "" });
      setSaved(`Saved. ${outcomeText(r.apps)}`);
    } catch (err) { setError((err as Error).message); }
    setBusy(false);
  }

  async function logOut() {
    await fetch("/api/logout", { method: "POST" }).catch(() => {});
    router.push("/login");
  }

  const changed = me !== null && (f.username.trim().toLowerCase() !== me || f.password !== "");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  if (me === null) return <div className="account-wait">Verifying access…</div>;
  return (
    <div style={{ minHeight: "100vh" }}>
      <Navigation />
      <main className="account-page">
        <div className="account-head">
          <div>
            <h1 className="dash-title">Account</h1>
            <p className="dash-subtitle">Signed in as <b>{me}</b></p>
          </div>
          <button type="button" className="btn btn-danger btn-sm" onClick={logOut}>Log out</button>
        </div>
        <form className="card ops-card account-card" onSubmit={save}>
          <h2 className="users-h2">Username and password</h2>
          <p className="form-hint">Changes reach your apps too. A new password signs you out of the apps and your other devices.</p>
          <label className="form-group"><span className="form-label">Username</span>
            <input className="form-input" autoComplete="username" autoCapitalize="none" value={f.username} onChange={set("username")} required /></label>
          <label className="form-group"><span className="form-label">New password</span>
            <input className="form-input" type="password" autoComplete="new-password" minLength={8} placeholder="Leave blank to keep yours" value={f.password} onChange={set("password")} /></label>
          {f.password && (
            <label className="form-group"><span className="form-label">New password again</span>
              <input className="form-input" type="password" autoComplete="new-password" value={f.again} onChange={set("again")} required /></label>
          )}
          <label className="form-group"><span className="form-label">Current password</span>
            <input className="form-input" type="password" autoComplete="current-password" value={f.currentPassword} onChange={set("currentPassword")} required /></label>
          <div aria-live="polite">
            {error && <p className="form-error">{error}</p>}
            {saved && <p className="users-ok" style={{ margin: 0 }}>{saved}</p>}
          </div>
          <button className="btn btn-primary btn-sm" disabled={busy || !changed}>{busy ? "Saving…" : "Save"}</button>
        </form>
        <SecondStepCard />
        <div className="card ops-card account-card" id="alerts">
          <AlertsToggle hint="A notification when a new device signs in to your account, or someone keeps getting your password wrong. Admins also get the server's alerts." />
        </div>
        <SignInsCard />
      </main>
    </div>
  );
}
