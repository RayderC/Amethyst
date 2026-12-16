import { test } from "node:test";
import assert from "node:assert/strict";
import { readDisk, diskChanges, nextServiceState, howLong, gatewayFromRouteTable } from "../lib/healthCore.ts";

const ata = (over = {}, attrs = []) => ({
  device: { name: "/dev/sda", protocol: "ATA" }, model_name: "WDC WD40EFRX", serial_number: "WD-1",
  user_capacity: { bytes: 4e12 }, smart_status: { passed: true }, temperature: { current: 34 }, power_on_time: { hours: 40000 },
  ata_smart_attributes: { table: attrs.map(([id, v]) => ({ id, raw: { value: v } })) }, ...over,
});

test("a clean disk is ok", () => {
  const d = readDisk(ata({}, [[5, 0], [197, 0], [9, 40000]]));
  assert.equal(d.level, "ok");
  assert.deepEqual(d.notes, []);
});

test("worn sectors are a warning, lots of them or unreadable ones are failing, a failed self-check is failing", () => {
  assert.equal(readDisk(ata({}, [[5, 8]])).level, "warning");
  assert.equal(readDisk(ata({}, [[5, 500]])).level, "failing");
  assert.equal(readDisk(ata({}, [[198, 1]])).level, "failing");
  assert.equal(readDisk(ata({ smart_status: { passed: false } })).level, "failing");
  assert.equal(readDisk(ata({}, [[199, 3]])).level, "warning");
});

test("raw values with extra high bits count only the low 32 bits", () => {
  assert.equal(readDisk(ata({}, [[5, 2 ** 40]])).counters.reallocated, 0);
});

test("NVMe: critical warning, spare below threshold, wear", () => {
  const nv = (log) => ({ device: { name: "/dev/nvme0", protocol: "NVMe" }, model_name: "M480", serial_number: "N1", smart_status: { passed: true }, nvme_smart_health_information_log: { critical_warning: 0, available_spare: 100, available_spare_threshold: 10, percentage_used: 3, media_errors: 0, ...log } });
  assert.equal(readDisk(nv({})).level, "ok");
  assert.equal(readDisk(nv({ critical_warning: 4 })).level, "failing");
  assert.equal(readDisk(nv({ available_spare: 5 })).level, "failing");
  assert.equal(readDisk(nv({ percentage_used: 95 })).level, "warning");
  assert.equal(readDisk(nv({ media_errors: 2 })).level, "warning");
});

test("USB sticks and sleeping disks are unknown, not failing", () => {
  const usb = readDisk({ smartctl: { messages: [{ string: "/dev/sde: Unknown USB bridge [0x0781:0x5530 (0x100)]" }] } });
  assert.equal(usb.level, "unknown");
  assert.equal(usb.device, "/dev/sde");
  const asleep = readDisk({ device: { name: "/dev/sdb" }, smartctl: { messages: [{ string: "Device is in STANDBY mode, exit(2)" }] } });
  assert.equal(asleep.level, "unknown");
  assert.equal(asleep.asleep, true);
});

test("disk alerts: only for new trouble or a counter that grew", () => {
  const a = readDisk(ata({}, [[5, 8]]));
  assert.equal(diskChanges([a], [a]).length, 0, "same as before: quiet");
  const b = readDisk(ata({}, [[5, 12]]));
  assert.match(diskChanges([a], [b])[0], /reallocated 8 → 12/);
  const ok = readDisk(ata());
  assert.match(diskChanges([ok], [a])[0], /showing problems/);
  assert.equal(diskChanges([a], [ok]).length, 0, "getting better isn't an alert");
  assert.equal(diskChanges([], [ok]).length, 0);
  assert.equal(diskChanges([], [a]).length, 1, "first report with a problem says so once");
  const sleeping = readDisk({ device: { name: "/dev/sda" }, serial_number: "WD-1", smartctl: { messages: [{ string: "STANDBY" }] } });
  assert.equal(diskChanges([a], [sleeping]).length, 0);
});

test("an app is down only after two misses in a row, and back on the first answer", () => {
  const t = "2026-12-16T10:00:00Z";
  let s = nextServiceState(undefined, true, t).state;
  let r = nextServiceState(s, false, t); assert.equal(r.change, null); s = r.state;
  r = nextServiceState(s, false, "2026-12-16T10:06:00Z"); assert.equal(r.change, "down"); s = r.state;
  r = nextServiceState(s, false, t); assert.equal(r.change, null); s = r.state;
  r = nextServiceState(s, true, "2026-12-16T10:30:00Z"); assert.equal(r.change, "up");
  assert.equal(howLong(s.since, "2026-12-16T10:30:00Z"), "24 min");
  r = nextServiceState({ status: "up", since: t, fails: 1 }, true, t); assert.equal(r.state.fails, 0);
});

test("first sighting of a down app doesn't alert", () => {
  assert.equal(nextServiceState(undefined, false, "2026-12-16T10:00:00Z").change, null);
});

test("Docker host from the route table", () => {
  const table = "Iface\tDestination\tGateway \tFlags\nethO\t00000000\t010012AC\t0003\neth0\t000012AC\t00000000\t0001\n";
  assert.equal(gatewayFromRouteTable(table), "172.18.0.1");
  assert.equal(gatewayFromRouteTable("Iface\n"), null);
});
