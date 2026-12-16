"use client";

import { useEffect, useState } from "react";

type Row = { app: string; name: string; roles: string[]; access: "existing" | "make" | "off"; role: string; roleAt: number; appUsername: string };

const ACCESS_LABEL: Record<Row["access"], string> = {
  existing: "If they have an account",
  make: "Yes, make the account",
  off: "No",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One person's sign-in through Amethyst for each app: allowed, role there, and username there. Saves as you change it. */
export default function AppAccess({ userId, username }: { userId: number; username: string }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  useEffect(() => {
    fetch(`/api/app-access?userId=${userId}`)
      .then(r => r.ok ? r.json() : Promise.reject())
      .then((d: Row[]) => { setRows(d); setNames(Object.fromEntries(d.map(r => [r.app, r.appUsername]))); })
      .catch(() => setError("Couldn't load this person's apps"));
  }, [userId]);

  async function save(row: Row, change: Partial<Pick<Row, "access" | "role" | "appUsername">>) {
    setError(""); setSaved("");
    const r = await fetch("/api/app-access", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, app: row.app, ...change }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setError(j.message || "Couldn't save"); return; }
    setRows(j);
    setNames(Object.fromEntries((j as Row[]).map(x => [x.app, x.appUsername])));
    setSaved(`Saved ${row.name}`);
  }

  async function allApps(access: Row["access"]) {
    if (!rows) return;
    for (const row of rows) if (row.access !== access) await save(row, { access });
    setSaved("Saved all apps");
  }

  if (!rows) return <p style={{ fontSize: "13px", color: "var(--text-muted)" }}>{error || "Loading…"}</p>;

  return (
    <div>
      <p style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "10px" }}>
        What <b>{username}</b> gets when they open an app from the Hub. Roles: Amethyst sets it at their next sign-in there,
        unless someone changed it in that app more recently, which wins. Passwords in the apps aren&apos;t touched.
      </p>
      {error && <p className="form-error" style={{ marginBottom: "8px" }}>{error}</p>}
      {saved && <p style={{ color: "var(--success, #4ade80)", fontSize: "12px", marginBottom: "8px" }}>{saved}</p>}
      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "10px", fontSize: "12px", alignItems: "center" }}>
        <span style={{ color: "var(--text-muted)" }}>All apps:</span>
        <button type="button" className="btn btn-sm" onClick={() => allApps("make")}>Allow, make accounts</button>
        <button type="button" className="btn btn-sm" onClick={() => allApps("existing")}>Only existing accounts</button>
        <button type="button" className="btn btn-sm" onClick={() => allApps("off")}>Block</button>
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr><th>App</th><th>Sign in</th><th>Role there</th><th>Username there</th></tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.app}>
                <td style={{ fontWeight: 600 }}>{row.name}</td>
                <td>
                  <select className="form-input" aria-label={`Sign in to ${row.name}`} value={row.access} onChange={e => save(row, { access: e.target.value as Row["access"] })}>
                    {(Object.keys(ACCESS_LABEL) as Row["access"][]).map(a => <option key={a} value={a}>{ACCESS_LABEL[a]}</option>)}
                  </select>
                </td>
                <td>
                  <select className="form-input" aria-label={`Role in ${row.name}`} value={row.role} disabled={row.access === "off"} onChange={e => save(row, { role: e.target.value })}>
                    <option value="">Leave to {row.name}</option>
                    {row.roles.map(r => <option key={r} value={r}>{cap(r)}</option>)}
                  </select>
                </td>
                <td>
                  <input
                    className="form-input" aria-label={`Username in ${row.name}`} autoComplete="off" data-1p-ignore="true" data-lpignore="true" data-bwignore="true"
                    placeholder={username} value={names[row.app] ?? ""} disabled={row.access === "off"}
                    onChange={e => setNames(n => ({ ...n, [row.app]: e.target.value }))}
                    onBlur={() => { if ((names[row.app] ?? "").trim().toLowerCase() !== row.appUsername) save(row, { appUsername: names[row.app] ?? "" }); }}
                    onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "8px" }}>
        Username there: leave blank to use <b>{username}</b>. Set it to link an account that already has a different name in that app.
        Once linked, renaming either side keeps them matched.
      </p>
    </div>
  );
}
