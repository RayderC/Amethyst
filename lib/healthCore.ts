// The parts of the server-health monitor that don't touch the network or the database, so they can be tested:
// reading a disk's SMART report, and deciding when an app has really gone down or come back.

export type DiskLevel = "ok" | "warning" | "failing" | "unknown";

export interface DiskHealth {
  device: string;
  model: string;
  serial: string;
  bytes: number | null;
  level: DiskLevel;
  /** Plain-language reasons for anything but ok. */
  notes: string[];
  temperature: number | null;
  powerOnHours: number | null;
  asleep: boolean;
  /** The counters that only go up when a disk is wearing out: a rise in any of them is worth an alert. */
  counters: Record<string, number>;
}

type Smart = {
  device?: { name?: string; protocol?: string };
  model_name?: string; serial_number?: string;
  user_capacity?: { bytes?: number };
  nvme_total_capacity?: number;
  smart_status?: { passed?: boolean };
  temperature?: { current?: number };
  power_on_time?: { hours?: number };
  ata_smart_attributes?: { table?: { id: number; name?: string; raw?: { value?: number } }[] };
  nvme_smart_health_information_log?: {
    critical_warning?: number; available_spare?: number; available_spare_threshold?: number;
    percentage_used?: number; media_errors?: number;
  };
  smartctl?: { exit_status?: number; messages?: { string?: string }[] };
};

// SMART attributes that count damage. 199 (cable errors) is a bad cable more often than a bad disk.
const ATA: Record<number, { key: string; text: (n: number) => string }> = {
  5: { key: "reallocated", text: n => `${n} worn-out sector${n === 1 ? "" : "s"} replaced` },
  187: { key: "uncorrectable", text: n => `${n} read error${n === 1 ? "" : "s"} it couldn't fix` },
  197: { key: "pending", text: n => `${n} sector${n === 1 ? "" : "s"} waiting to be replaced` },
  198: { key: "offline_uncorrectable", text: n => `${n} unreadable sector${n === 1 ? "" : "s"}` },
  199: { key: "crc", text: n => `${n} cable error${n === 1 ? "" : "s"} (often a loose or bad SATA cable)` },
};

const worse = (a: DiskLevel, b: DiskLevel) => {
  const rank: Record<DiskLevel, number> = { unknown: 0, ok: 1, warning: 2, failing: 3 };
  return rank[b] > rank[a] ? b : a;
};

export function readDisk(j: Smart): DiskHealth {
  const notes: string[] = [];
  const counters: Record<string, number> = {};
  let level: DiskLevel = "ok";
  const msgs = (j.smartctl?.messages ?? []).map(m => m.string ?? "");
  const asleep = msgs.some(m => /STANDBY|SLEEP/i.test(m)) && !j.smart_status;
  const d: DiskHealth = {
    // A disk smartctl can't talk to (a USB stick) has no device block; its name is at the start of the message.
    device: j.device?.name ?? msgs.map(m => m.match(/^(\/dev\/\S+?):/)?.[1]).find(Boolean) ?? "?",
    model: (j.model_name ?? "").trim(),
    serial: (j.serial_number ?? "").trim(),
    bytes: j.user_capacity?.bytes ?? j.nvme_total_capacity ?? null,
    level, notes, temperature: j.temperature?.current ?? null, powerOnHours: j.power_on_time?.hours ?? null,
    asleep, counters,
  };
  if (asleep) { d.level = "unknown"; notes.push("Asleep at the last check, so it wasn't woken up to look"); return d; }
  if (!j.smart_status) { d.level = "unknown"; notes.push("Doesn't report its health (common for USB sticks)"); return d; }

  if (j.smart_status.passed === false) { level = "failing"; notes.push("The disk's own self-check says it is failing"); }

  for (const a of j.ata_smart_attributes?.table ?? []) {
    const def = ATA[a.id];
    // Some disks pack extra bits into the high bytes of the raw value; the low 32 bits are the count.
    const n = Number(a.raw?.value ?? 0) % 2 ** 32;
    if (!def) continue;
    counters[def.key] = n;
    if (n > 0) { level = worse(level, a.id === 199 ? "warning" : n >= 100 || a.id === 198 ? "failing" : "warning"); notes.push(def.text(n)); }
  }

  const nv = j.nvme_smart_health_information_log;
  if (nv) {
    counters.media_errors = nv.media_errors ?? 0;
    if (nv.critical_warning) { level = "failing"; notes.push("It has raised a critical warning"); }
    if (nv.available_spare != null && nv.available_spare_threshold != null && nv.available_spare <= nv.available_spare_threshold) {
      level = "failing"; notes.push(`Spare space is used up (${nv.available_spare}% left)`);
    }
    if ((nv.media_errors ?? 0) > 0) { level = worse(level, "warning"); notes.push(`${nv.media_errors} data error${nv.media_errors === 1 ? "" : "s"} recorded`); }
    if ((nv.percentage_used ?? 0) >= 90) { level = worse(level, "warning"); notes.push(`${nv.percentage_used}% of its rated life used`); }
  }

  const hot = j.device?.protocol === "NVMe" ? 75 : 55;
  if (d.temperature != null && d.temperature >= hot) { level = worse(level, "warning"); notes.push(`Running hot: ${d.temperature}°C`); }
  d.level = level;
  return d;
}

/** What's new and bad since the last report, as alert lines. Disks are matched by serial number. */
export function diskChanges(before: DiskHealth[], now: DiskHealth[]): string[] {
  const out: string[] = [];
  const rank: Record<DiskLevel, number> = { unknown: 0, ok: 1, warning: 2, failing: 3 };
  for (const d of now) {
    const name = `${d.model || "Disk"} (${d.device})`;
    const was = before.find(b => (b.serial && b.serial === d.serial) || (!b.serial && b.device === d.device));
    if (!was) { if (d.level === "warning" || d.level === "failing") out.push(`${name}: ${d.notes.join("; ")}`); continue; }
    if (rank[d.level] > rank[was.level] && d.level !== "unknown" && rank[d.level] > 1) { out.push(`${name} is now ${d.level === "failing" ? "FAILING" : "showing problems"}: ${d.notes.join("; ")}`); continue; }
    const grew = Object.entries(d.counters).filter(([k, n]) => n > (was.counters[k] ?? 0)).map(([k, n]) => `${k.replace(/_/g, " ")} ${was.counters[k] ?? 0} → ${n}`);
    if (grew.length && rank[d.level] > 1) out.push(`${name} got worse: ${grew.join(", ")}`);
  }
  return out;
}

export type ServiceState = { status: "up" | "down"; since: string; fails: number };

/**
 * One check's result folded into what we knew. An app only counts as down after `needed` misses in a row,
 * so a restart or a slow moment doesn't wake anyone. Returns the change worth telling someone about, if any.
 */
export function nextServiceState(prev: ServiceState | undefined, answered: boolean, nowIso: string, needed = 2): { state: ServiceState; change: "down" | "up" | null } {
  if (!prev) return { state: { status: answered ? "up" : "down", since: nowIso, fails: answered ? 0 : needed }, change: null };
  if (answered) {
    return prev.status === "down"
      ? { state: { status: "up", since: nowIso, fails: 0 }, change: "up" }
      : { state: { ...prev, fails: 0 }, change: null };
  }
  const fails = prev.fails + 1;
  if (prev.status === "up" && fails >= needed) return { state: { status: "down", since: nowIso, fails }, change: "down" };
  return { state: { ...prev, fails }, change: null };
}

/** "5 min", "2 h 10 min", "3 days". */
export function howLong(fromIso: string, toIso: string): string {
  const m = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60000));
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
  return `${Math.round(m / 1440)} days`;
}

/** The Docker host as seen from inside this container: the default route's gateway in /proc/net/route. */
export function gatewayFromRouteTable(table: string): string | null {
  for (const line of table.split("\n").slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f[1] === "00000000" && f[2] && f[2] !== "00000000") {
      const hex = f[2];
      return [6, 4, 2, 0].map(i => parseInt(hex.slice(i, i + 2), 16)).join(".");
    }
  }
  return null;
}
