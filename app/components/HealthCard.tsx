"use client";

import { useCallback, useEffect, useState } from "react";

type Svc = { id: string; name: string; status: "up" | "down"; since: string };
type Disk = { device: string; model: string; bytes: number | null; level: "ok" | "warning" | "failing" | "unknown"; notes: string[]; temperature: number | null; powerOnHours: number | null };
type Ev = { at: string; kind: string; target: string; status: string; detail: string };
type Server = {
  time: number; stale: boolean; volumes: { name: string; mount: string; size: number; free: number; percent: number }[];
  stick: { in: boolean } | null; backups: { name: string; good: number | null; failed: boolean; why: string }[];
};
type Health = { server: Server | null;  services: Svc[]; disks: Disk[]; diskTime: string | null; diskStale: boolean; events: Ev[] };

const LEVEL: Record<Disk["level"], { text: string; cls: string }> = {
  ok: { text: "Healthy", cls: "on" },
  warning: { text: "Watch it", cls: "warn" },
  failing: { text: "Failing", cls: "bad" },
  unknown: { text: "No data", cls: "" },
};
const size = (b: number | null) => (b == null ? "" : b >= 1e12 ? `${(b / 1e12).toFixed(1)} TB` : `${Math.round(b / 1e9)} GB`);
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.floor(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const b64ToBytes = (s: string) => {
  const raw = atob((s + "=".repeat((4 - (s.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
};

const backupBad = (b: Server["backups"][number]) => b.failed || !b.good || Date.now() - b.good > 30 * 3600_000;

/** Apps answering or not, each disk's health, and alerts on this device. */
export function HealthCard() {
  const [h, setH] = useState<Health | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (method = "GET") => {
    const r = await fetch("/api/admin/health", { method }).catch(() => null);
    if (r?.ok) setH(await r.json());
  }, []);
  useEffect(() => {
    const first = setTimeout(load, 0), t = setInterval(load, 60_000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [load]);
  if (!h) return null;
  const down = h.services.filter(s => s.status === "down");
  const badDisks = h.disks.filter(d => d.level === "warning" || d.level === "failing");

  const sv = h.server;
  const serverBad = !!sv && (sv.stale || sv.stick?.in === false || sv.volumes.some(v => v.percent >= 95) || sv.backups.some(backupBad));

  return (
    <div className="card ops-card" id="health">
      <div className="ops-head">
        <h2 className="ops-title">Server health</h2>
        <span className={`ops-badge ${down.length || badDisks.some(d => d.level === "failing") ? "bad" : badDisks.length || h.diskStale || serverBad ? "warn" : "on"}`}>
          {down.length ? `${down.length} down` : badDisks.length ? "Check disks" : serverBad ? "Needs a look" : "All good"}
        </span>
      </div>
      <p className="ops-hint">Checked every 3 minutes from the server. An app counts as down after two missed checks in a row.</p>

      <h3 className="health-sub">Apps and services</h3>
      {!h.services.length ? <p className="ops-muted">The first check runs a minute after Amethyst starts.</p> : h.services.map(s => (
        <div key={s.id} className="ops-row">
          <span><span className={`status-dot status-${s.status}`} style={{ marginLeft: 0, marginRight: 8 }} />{s.name}</span>
          <span className={s.status === "down" ? "ops-bad" : "ops-muted"}>{s.status === "down" ? "Down" : "Up"} since {ago(s.since)}</span>
        </div>
      ))}

      <h3 className="health-sub">Disks</h3>
      {!h.diskTime ? (
        <p className="ops-muted">No disk report yet. The server writes one each hour.</p>
      ) : (
        <>
          {h.diskStale && <p className="ops-bad">The disk report is from {ago(h.diskTime)}. The hourly check may have stopped.</p>}
          {h.disks.map(d => (
            <div key={d.device} className="ops-row" style={{ alignItems: "flex-start" }}>
              <span style={{ minWidth: 0 }}>
                <b>{d.model || "Unknown disk"}</b> <span className="ops-muted">{[d.device, size(d.bytes), d.temperature != null ? `${d.temperature}°C` : "", d.powerOnHours != null ? `${Math.round(d.powerOnHours / 24 / 365 * 10) / 10} yrs on` : ""].filter(Boolean).join(" · ")}</span>
                {d.notes.length > 0 && <span className="ops-muted" style={{ display: "block", marginTop: 2 }}>{d.notes.join("; ")}</span>}
              </span>
              <span className={`ops-badge ${LEVEL[d.level].cls}`}>{LEVEL[d.level].text}</span>
            </div>
          ))}
          <p className="ops-muted" style={{ marginTop: 6 }}>Report from {ago(h.diskTime)}.</p>
        </>
      )}

      {sv && <>
        <h3 className="health-sub">Space</h3>
        {sv.stale && <p className="ops-bad">This is from {ago(new Date(sv.time).toISOString())}. The check on the server may have stopped.</p>}
        {sv.volumes.map(v => (
          <div key={v.mount} className="ops-row">
            <span>{v.name}</span>
            <span className={v.percent >= 95 ? "ops-bad" : "ops-muted"}>{v.percent}% full · {size(v.free)} free</span>
          </div>
        ))}
        {(sv.stick || sv.backups.length > 0) && <h3 className="health-sub">Backups</h3>}
        {sv.stick && <div className="ops-row"><span>USB stick</span><span className={sv.stick.in ? "ops-muted" : "ops-bad"}>{sv.stick.in ? "Plugged in" : "Not plugged in"}</span></div>}
        {sv.backups.map(b => (
          <div key={b.name} className="ops-row">
            <span>{b.name}</span>
            <span className={backupBad(b) ? "ops-bad" : "ops-muted"}>{b.failed ? `Failed${b.why ? `: ${b.why}` : ""}. ` : ""}{b.good ? `Last good one ${ago(new Date(b.good).toISOString())}` : "No good one seen yet"}</span>
          </div>
        ))}
      </>}

      <div className="ops-actions" style={{ marginTop: 12 }}>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={async () => { setBusy(true); await load("POST"); setBusy(false); }}>{busy ? "Checking…" : "Check now"}</button>
      </div>
      <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
        <AlertsToggle hint="A notification when an app goes down or comes back, a disk starts going bad or gets 95% full, a backup fails or is late, or the backup stick is unplugged. Also when your account is used on a new device." />
      </div>

      {h.events.length > 0 && (
        <details className="ops-list" style={{ marginTop: 8 }}>
          <summary>Recent changes</summary>
          {h.events.map((e, i) => (
            <div key={i} className="ops-row">
              <span>{e.kind === "service" ? `${e.target} ${e.status === "down" ? "went down" : "came back"}${e.detail ? ` (${e.detail})` : ""}` : e.detail || e.target}</span>
              <span className="ops-muted">{ago(e.at)}</span>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

/** Notifications on this device. `hint` says what for. */
export function AlertsToggle({ hint }: { hint: string }) {
  const [state, setState] = useState<"loading" | "unsupported" | "off" | "on" | "blocked">("loading");
  const [msg, setMsg] = useState("");
  const [devices, setDevices] = useState(0);

  const refresh = useCallback(async () => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) { setState("unsupported"); return; }
    if (Notification.permission === "denied") { setState("blocked"); return; }
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    const r = await fetch(`/api/push/subscribe${sub ? `?endpoint=${encodeURIComponent(sub.endpoint)}` : ""}`).then(x => x.json()).catch(() => null);
    setDevices(r?.devices ?? 0);
    setState(sub && r?.on ? "on" : "off");
  }, []);
  useEffect(() => { const t = setTimeout(refresh, 0); return () => clearTimeout(t); }, [refresh]);

  async function turnOn() {
    setMsg("");
    try {
      if ((await Notification.requestPermission()) !== "granted") { setState("blocked"); return; }
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      const { publicKey } = await fetch("/api/push/subscribe").then(r => r.json());
      const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
      const r = await fetch("/api/push/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || "The server refused it");
      setMsg("Alerts are on for this device.");
    } catch (e) {
      setMsg(`Couldn't turn alerts on: ${(e as Error).message}`);
    }
    refresh();
  }
  async function turnOff() {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await fetch("/api/push/subscribe", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
      await sub.unsubscribe().catch(() => {});
    }
    setMsg("Alerts are off for this device.");
    refresh();
  }
  async function test() {
    const r = await fetch("/api/push/test", { method: "POST" }).then(x => x.json()).catch(() => null);
    setMsg(r?.sent ? `Sent a test to ${r.sent} device${r.sent === 1 ? "" : "s"}.` : r?.devices ? "The notification service refused it. The reason is in Amethyst's log on the server." : "Nothing was sent. Turn alerts on first.");
  }

  return (
    <div>
      <div className="ops-head">
        <h3 className="health-sub" style={{ margin: 0 }}>Alerts on this device</h3>
        <span className={`ops-badge${state === "on" ? " on" : ""}`}>{state === "on" ? "On" : "Off"}</span>
      </div>
      <p className="ops-hint">{hint}{devices > 0 && state !== "on" ? ` On for ${devices} other device${devices === 1 ? "" : "s"} of yours.` : ""}</p>
      {state === "unsupported" && <p className="ops-muted">This browser can&apos;t get notifications. On an iPhone, add Amethyst to your Home Screen first (Share → Add to Home Screen), then open it from there.</p>}
      {state === "blocked" && <p className="ops-bad">Notifications are blocked for this site. Allow them in the browser&apos;s site settings, then reload.</p>}
      <div className="ops-actions">
        {state === "off" && <button type="button" className="btn btn-primary btn-sm" onClick={turnOn}>Turn on alerts</button>}
        {state === "on" && <><button type="button" className="btn btn-ghost btn-sm" onClick={test}>Send a test</button><button type="button" className="btn btn-ghost btn-sm" onClick={turnOff}>Turn off</button></>}
      </div>
      {msg && <p className="ops-muted">{msg}</p>}
    </div>
  );
}
