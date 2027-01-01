// Server health: every few minutes, check that each app on the Hub (and each saved service link) answers, and
// read the disk report the host writes each hour. Admins with alerts turned on get a push when something
// goes down, comes back, or a disk gets worse.
import fs from "fs";
import path from "path";
import db, { DB_PATH, getSiteConfig, setSiteConfigKey } from "./db";
import { getLinkedApps } from "./linkedApps";
import { alertAdmins } from "./push";
import {
  type DiskHealth, type ServerMemory, type ServerStatus, type ServiceState, diskChanges, gatewayFromRouteTable, howLong, nextServiceState, noMemory, readDisk,
  readServerStatus, serverChanges,
} from "./healthCore";

export const CHECK_EVERY_MS = 3 * 60 * 1000;
/** Written by the host's disk-health.sh (see scripts/). */
export const DISK_FILE = process.env.DISK_HEALTH_FILE || path.join(path.dirname(DB_PATH), "host-health", "disk-health.json");
/** Written by the host's server-status.sh every 5 minutes: disk space, the backup stick, the backups. */
export const STATUS_FILE = path.join(path.dirname(DISK_FILE), "server-status.json");
/** The host script runs hourly; past this, say it has stopped. */
const DISK_STALE_MS = 3 * 60 * 60 * 1000;

type Saved = {
  services: Record<string, ServiceState & { name: string }>;
  disks: DiskHealth[];
  diskTime: number | null;
  staleAlerted?: boolean;
  server?: ServerStatus;
  memory?: ServerMemory;
  serverStale?: boolean;
};

function load(): Saved {
  try {
    const s = JSON.parse(getSiteConfig().health_state || "{}");
    return { services: s.services ?? {}, disks: s.disks ?? [], diskTime: s.diskTime ?? null, staleAlerted: !!s.staleAlerted, server: s.server, memory: s.memory, serverStale: !!s.serverStale };
  } catch { return { services: {}, disks: [], diskTime: null }; }
}
const save = (s: Saved) => setSiteConfigKey("health_state", JSON.stringify(s));

function event(kind: "service" | "disk" | "server", target: string, status: string, detail = "") {
  db.prepare("INSERT INTO health_events (kind, target, status, detail) VALUES (?, ?, ?, ?)").run(kind, target, status, detail.slice(0, 1000));
  db.prepare("DELETE FROM health_events WHERE id NOT IN (SELECT id FROM health_events ORDER BY id DESC LIMIT 300)").run();
}

let gateway: string | null | undefined;
/** "localhost" in a saved address means the server, but in here it would mean this container. */
export function reachableUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return url;
    const host = process.env.MONITOR_HOST || (gateway === undefined ? (gateway = (() => {
      try { return gatewayFromRouteTable(fs.readFileSync("/proc/net/route", "utf8")); } catch { return null; }
    })()) : gateway);
    if (!host) return url;
    u.hostname = host;
    return u.toString();
  } catch { return url; }
}

/** Any reply under 500 counts (a login page is fine). 502/503/530 from a tunnel or proxy means the app behind it is down. */
async function answers(url: string): Promise<boolean> {
  try {
    const r = await fetch(reachableUrl(url), { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "Amethyst health check" } });
    await r.body?.cancel().catch(() => {});
    return r.status < 500;
  } catch { return false; }
}

export function targets(): { id: string; name: string; url: string }[] {
  const apps = getLinkedApps().filter(a => !a.hidden).map(a => ({ id: `app:${a.key}`, name: a.name, url: a.url }));
  const links = db.prepare("SELECT id, name, url FROM service_links ORDER BY sort_order, id").all() as { id: number; name: string; url: string }[];
  return [...apps, ...links.filter(l => /^https?:\/\//i.test(l.url)).map(l => ({ id: `link:${l.id}`, name: l.name, url: l.url }))];
}

export function readDiskFile(): { time: number; disks: DiskHealth[] } | null {
  try {
    const j = JSON.parse(fs.readFileSync(DISK_FILE, "utf8")) as { time?: number; disks?: unknown[] };
    if (!Array.isArray(j.disks)) return null;
    return { time: Number(j.time) * 1000 || fs.statSync(DISK_FILE).mtimeMs, disks: j.disks.map(d => readDisk(d as Parameters<typeof readDisk>[0])) };
  } catch { return null; }
}

function readStatusFile(): ServerStatus | null {
  try { return readServerStatus(JSON.parse(fs.readFileSync(STATUS_FILE, "utf8"))); } catch { return null; }
}

let running = false;
export async function runHealthCheck(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const saved = load();
    const now = new Date().toISOString();
    const list = targets();
    const results = await Promise.all(list.map(async t => [t, await answers(t.url)] as const));
    const services: Saved["services"] = {};
    for (const [t, up] of results) {
      const prev = saved.services[t.id];
      const { state, change } = nextServiceState(prev, up, now);
      services[t.id] = { ...state, name: t.name };
      if (change === "down") {
        event("service", t.name, "down");
        await alertAdmins({ title: `${t.name} is down`, body: `It hasn't answered for a few minutes. (${new URL(t.url).host})`, url: "/dashboard/system#health", tag: `svc-${t.id}` });
      } else if (change === "up") {
        const gone = prev ? howLong(prev.since, now) : "";
        event("service", t.name, "up", gone ? `down for ${gone}` : "");
        await alertAdmins({ title: `${t.name} is back up`, body: gone ? `It was down for ${gone}.` : "It's answering again.", url: "/dashboard/system#health", tag: `svc-${t.id}` });
      }
    }
    saved.services = services;

    const report = readDiskFile();
    if (report && report.time !== saved.diskTime) {
      const lines = diskChanges(saved.disks, report.disks);
      for (const line of lines) event("disk", line.split(":")[0], "worse", line);
      if (lines.length) await alertAdmins({ title: "A disk needs a look", body: lines.join("\n"), url: "/dashboard/system#health", tag: "disks" });
      saved.disks = report.disks;
      saved.diskTime = report.time;
      saved.staleAlerted = false;
    }
    if (saved.diskTime && Date.now() - saved.diskTime > DISK_STALE_MS && !saved.staleAlerted) {
      saved.staleAlerted = true;
      event("disk", "Disk check", "stopped", "The hourly disk report hasn't arrived for 3 hours");
      await alertAdmins({ title: "Disk check stopped", body: "The server's hourly disk report hasn't come in for 3 hours.", url: "/dashboard/system#health", tag: "disks-stale" });
    }

    const status = readStatusFile();
    if (status && status.time !== saved.server?.time) {
      const { memory, alerts } = serverChanges(saved.memory ?? noMemory(), status);
      saved.server = status;
      saved.memory = memory;
      saved.serverStale = false;
      // Saved before sending, so a push that hangs or a restart can't make it say the same thing twice.
      save(saved);
      for (const a of alerts) {
        event("server", a.title, a.push ? "problem" : "ok", `${a.title}. ${a.body}`);
        if (a.push) await alertAdmins({ title: a.title, body: a.body, url: "/dashboard/system#health", tag: a.tag });
      }
    }
    if (saved.server && Date.now() - saved.server.time > DISK_STALE_MS && !saved.serverStale) {
      saved.serverStale = true;
      event("server", "Server check", "stopped", "The report on disk space and backups hasn't arrived for 3 hours");
      await alertAdmins({ title: "Server check stopped", body: "The report on disk space and backups hasn't come in for 3 hours.", url: "/dashboard/system#health", tag: "server-stale" });
    }
    save(saved);
  } catch (e) {
    console.error("[health] check failed", e);
  } finally {
    running = false;
  }
}

export function healthSummary() {
  const saved = load();
  const ids = new Set(targets().map(t => t.id));
  return {
    services: Object.entries(saved.services).filter(([id]) => ids.has(id)).map(([id, s]) => ({ id, ...s })),
    disks: saved.disks,
    diskTime: saved.diskTime ? new Date(saved.diskTime).toISOString() : null,
    server: saved.server ? {
      ...saved.server,
      stale: Date.now() - saved.server.time > DISK_STALE_MS,
      backups: saved.server.backups.map(b => ({ ...b, good: b.good ?? saved.memory?.backups[b.name]?.good ?? null })),
    } : null,
    diskStale: !!saved.diskTime && Date.now() - saved.diskTime > DISK_STALE_MS,
    events: db.prepare("SELECT at, kind, target, status, detail FROM health_events ORDER BY id DESC LIMIT 30").all(),
  };
}
