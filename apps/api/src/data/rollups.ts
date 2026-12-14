// Read-through daily rollups (DECISIONS.md D46; table rollups.device_days, src/db/rollups/schema.ts).
//
// Cache tiers of the Energy/Water Centers, fastest first:
//   1. browser   closed days per filter in localStorage (apps/web/src/lib/day-cache.ts)
//   2. API RAM   per-filter parts for seconds/hours (aggregates.ts shared) + per-day InfluxDB results
//   3. Postgres  THIS: per device, sensor type and closed local day -- survives restarts, shared by
//                every replica, rebuildable from InfluxDB at any time; per sensor for a controller's meters
//                (rollups.sensor_days, D109: a UC100 reading two meters has two energy_a_plus sensors)
//   4. InfluxDB  the only place readings are written; read as hourly/15-minute aggregates
//
// A closed day missing here is computed from InfluxDB once and stored; today is never stored (it
// still changes). src/rollups/job.ts recomputes the last days every night (late radio data) and
// fills the history the dashboards show, so a cold read after a restart is a Postgres read.
import { and, between, eq, inArray, max, sql } from "drizzle-orm";
import { addDays, dayRange } from "@zc8/types";
import { db } from "../db/client";
import { deviceDays, sensorDays } from "../db/rollups/schema";
import { localDayKey } from "../reports/period";
import { centerPeriod, clipClosed, counterByDay, dayStartMs, intervalAverages } from "./aggregates";

type Org = { orgId: string; orgSlug: string };
const MIN15 = 900_000;

// ── 15-minute profiles: Float32 little-endian from local midnight, NaN = no readings ───────────
export const slotsOf = (day: string) => Math.round((dayStartMs(addDays(day, 1)) - dayStartMs(day)) / MIN15);
export function encodeQ15(day: string, values: Map<number, number>): Buffer {
  const start = dayStartMs(day);
  const arr = new Float32Array(slotsOf(day)).fill(NaN);
  for (const [t, v] of values) {
    const i = Math.round((t - start) / MIN15);
    if (i >= 0 && i < arr.length) arr[i] = v;
  }
  return Buffer.from(arr.buffer);
}
export function decodeQ15(day: string, buf: Uint8Array | null): Map<number, number> {
  const out = new Map<number, number>();
  if (!buf || buf.byteLength % 4) return out;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const start = dayStartMs(day);
  for (let i = 0; i < buf.byteLength / 4; i++) {
    const v = view.getFloat32(i * 4, true);
    if (!Number.isNaN(v)) out.set(start + i * MIN15, v);
  }
  return out;
}

// Same stored value? Recomputes repeat the same InfluxDB query, but its float sums may come back in
// another order; only a real change marks a day revised (and makes browsers re-read their days).
export function sameDelta(a: number | null, b: number | null) {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
}
export function sameQ15(a: Uint8Array | null, b: Uint8Array | null) {
  if (!a || !b) return a === b;
  if (a.byteLength !== b.byteLength) return false;
  const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
  const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < a.byteLength / 4; i++) {
    const x = va.getFloat32(i * 4, true);
    const y = vb.getFloat32(i * 4, true);
    if (Number.isNaN(x) !== Number.isNaN(y)) return false;
    if (!Number.isNaN(x) && Math.abs(x - y) > 1e-4 * Math.max(1, Math.abs(x))) return false;
  }
  return true;
}

// ── kinds: how one (devices or sensors, sensor type, day range) is computed from InfluxDB ──────
type Value = { delta: number | null; q15: Buffer | null };
type Kind = "counter" | "q15";
// Whose days: devices (key = device id) or sensors (key = sensor id, read through its device's sensor_id tag).
type Subjects = { by: "device"; ids: string[] } | { by: "sensor"; sensors: { sensorId: string; deviceId: string }[] };
const keysOf = (s: Subjects) => [...new Set(s.by === "device" ? s.ids : s.sensors.map((x) => x.sensorId.toLowerCase()))];
const only = (s: Subjects, keys: string[]): Subjects => {
  const k = new Set(keys);
  return s.by === "device" ? { by: "device", ids: s.ids.filter((id) => k.has(id)) } : { by: "sensor", sensors: s.sensors.filter((x) => k.has(x.sensorId.toLowerCase())) };
};

async function compute(org: Org, kind: Kind, subjects: Subjects, sensorType: string, from: string, to: string, fresh: boolean): Promise<Map<string, Map<string, Value>>> {
  const out = new Map<string, Map<string, Value>>();
  const keys = keysOf(subjects);
  const bySensor = subjects.by === "sensor";
  const deviceIds = bySensor ? [...new Set(subjects.sensors.map((x) => x.deviceId))] : keys;
  if (kind === "counter") {
    const res = await counterByDay(org.orgSlug, deviceIds, sensorType, from, to, Date.now(), fresh, bySensor);
    for (const id of keys) out.set(id, new Map(dayRange(from, to).map((d) => [d, { delta: res.get(id)?.get(d) ?? null, q15: null }])));
    return out;
  }
  const res = await intervalAverages(org.orgSlug, deviceIds, sensorType, dayStartMs(from), Math.min(Date.now(), dayStartMs(addDays(to, 1))), 900, fresh, bySensor);
  for (const id of keys) {
    const byDay = new Map<string, Map<number, number>>();
    for (const [t, v] of res.get(id) ?? []) {
      const d = localDayKey(t);
      byDay.set(d, (byDay.get(d) ?? new Map()).set(t, v));
    }
    out.set(id, new Map(dayRange(from, to).map((d) => [d, { delta: null, q15: byDay.has(d) ? encodeQ15(d, byDay.get(d)!) : null }])));
  }
  return out;
}

// ── the two tables, one shape: key = device id or sensor id ──────────────────────────────────────
type Stored = { key: string; day: string; delta: number | null; q15: Uint8Array | null };
async function readStored(org: Org, by: Subjects["by"], keys: string[], sensorType: string, from: string, to: string): Promise<Stored[]> {
  if (by === "device")
    return db
      .select({ key: deviceDays.deviceId, day: deviceDays.day, delta: deviceDays.delta, q15: deviceDays.q15 })
      .from(deviceDays)
      .where(and(eq(deviceDays.organizationId, org.orgId), eq(deviceDays.sensorType, sensorType), inArray(deviceDays.deviceId, keys), between(deviceDays.day, from, to)));
  return db
    .select({ key: sensorDays.sensorId, day: sensorDays.day, delta: sensorDays.delta, q15: sensorDays.q15 })
    .from(sensorDays)
    .where(and(eq(sensorDays.organizationId, org.orgId), eq(sensorDays.sensorType, sensorType), inArray(sensorDays.sensorId, keys), between(sensorDays.day, from, to)));
}

type Row = { key: string; day: string; v: Value; computedAt?: Date; revisedAt?: Date | null };
const CHUNK = 1000;
async function write(org: Org, by: Subjects["by"], sensorType: string, rows: Row[], replace: boolean) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const common = (r: Row) => ({ organizationId: org.orgId, sensorType, day: r.day, delta: r.v.delta, q15: r.v.q15, ...(r.computedAt ? { computedAt: r.computedAt, revisedAt: r.revisedAt ?? null } : {}) });
    const set = { delta: sqlExcluded("delta"), q15: sqlExcluded("q15"), computedAt: sqlExcluded("computed_at"), revisedAt: sqlExcluded("revised_at") };
    if (by === "device") {
      const q = db.insert(deviceDays).values(part.map((r) => ({ ...common(r), deviceId: r.key })));
      await (replace ? q.onConflictDoUpdate({ target: [deviceDays.organizationId, deviceDays.deviceId, deviceDays.sensorType, deviceDays.day], set }) : q.onConflictDoNothing());
    } else {
      const q = db.insert(sensorDays).values(part.map((r) => ({ ...common(r), sensorId: r.key })));
      await (replace ? q.onConflictDoUpdate({ target: [sensorDays.organizationId, sensorDays.sensorId, sensorDays.sensorType, sensorDays.day], set }) : q.onConflictDoNothing());
    }
  }
}

// Every (subject, day) value of from..to: closed days from Postgres (missing ones computed once and
// stored), today and later straight from InfluxDB.
async function readThrough(org: Org, kind: Kind, subjects: Subjects, sensorType: string, from: string, to: string) {
  const ids = keysOf(subjects);
  const out = new Map<string, Map<string, Value>>(ids.map((id) => [id, new Map()]));
  if (!ids.length || from > to) return out;
  const today = centerPeriod().today;
  const closed = clipClosed(from, to, today);
  const put = (res: Map<string, Map<string, Value>>) => {
    for (const [id, days] of res) for (const [d, v] of days) out.get(id)?.set(d, v);
  };

  const jobs: Promise<void>[] = [];
  if (closed) {
    jobs.push(
      (async () => {
        const stored = await readStored(org, subjects.by, ids, sensorType, closed[0], closed[1]);
        for (const r of stored) out.get(r.key)?.set(r.day, { delta: r.delta, q15: r.q15 as Buffer | null });
        // One InfluxDB read for the missing part: the subjects missing any day, over the span of
        // their missing days (usually just the newest closed day).
        const days = dayRange(closed[0], closed[1]);
        const missingIds = ids.filter((id) => days.some((d) => !out.get(id)!.has(d)));
        if (!missingIds.length) return;
        const missingDays = days.filter((d) => missingIds.some((id) => !out.get(id)!.has(d)));
        const res = await compute(org, kind, only(subjects, missingIds), sensorType, missingDays[0]!, missingDays.at(-1)!, false);
        const rows: Row[] = [];
        for (const [id, byDay] of res) for (const [d, v] of byDay) if (!out.get(id)!.has(d)) rows.push({ key: id, day: d, v });
        put(res);
        await write(org, subjects.by, sensorType, rows, false).catch((err) => console.warn("[rollups] store failed:", (err as Error).message));
      })(),
    );
  }
  const openFrom = from > today ? from : today;
  if (openFrom <= to) jobs.push(compute(org, kind, subjects, sensorType, openFrom, to, false).then(put));
  await Promise.all(jobs);
  return out;
}

const counters = (res: Map<string, Map<string, Value>>) => {
  const out = new Map<string, Map<string, number>>();
  for (const [id, days] of res) {
    const m = new Map<string, number>();
    for (const [d, v] of days) if (v.delta !== null) m.set(d, v.delta);
    if (m.size) out.set(id, m);
  }
  return out;
};
const profiles = (res: Map<string, Map<string, Value>>) => {
  const out = new Map<string, Map<number, number>>();
  for (const [id, days] of res) {
    const m = new Map<number, number>();
    for (const [d, v] of days) for (const [t, x] of decodeQ15(d, v.q15)) m.set(t, x);
    if (m.size) out.set(id, m);
  }
  return out;
};

// Drop-in for counterByDay: increase per device and local day (days without readings omitted).
export const dailyCounter = async (org: Org, deviceIds: string[], sensorType: string, from: string, to: string) =>
  counters(await readThrough(org, "counter", { by: "device", ids: deviceIds }, sensorType, from, to));
// Drop-in for intervalAverages(..., 900): 15-minute average per device (t = interval start, ms).
export const dailyQ15 = async (org: Org, deviceIds: string[], sensorType: string, from: string, to: string) =>
  profiles(await readThrough(org, "q15", { by: "device", ids: deviceIds }, sensorType, from, to));
// The same per sensor (keyed by sensor id, lowercase): a controller's meters (D109).
export const sensorDailyCounter = async (org: Org, sensors: { sensorId: string; deviceId: string }[], sensorType: string, from: string, to: string) =>
  counters(await readThrough(org, "counter", { by: "sensor", sensors }, sensorType, from, to));
export const sensorDailyQ15 = async (org: Org, sensors: { sensorId: string; deviceId: string }[], sensorType: string, from: string, to: string) =>
  profiles(await readThrough(org, "q15", { by: "sensor", sensors }, sensorType, from, to));

// Recompute closed days from InfluxDB (bypassing every cache) and store them; a day whose value
// changed gets revised_at = now. For the nightly job and after a backfill (scripts/rollups-recompute.ts).
// `subjects`: device ids, or the sensors of a controller's meters.
export async function recompute(org: Org, kind: Kind, subjects: string[] | Subjects, sensorType: string, from: string, to: string): Promise<number> {
  const s: Subjects = Array.isArray(subjects) ? { by: "device", ids: subjects } : subjects;
  const range = clipClosed(from, to, centerPeriod().today);
  const ids = keysOf(s);
  if (!range || !ids.length) return 0;
  const [fresh, stored] = await Promise.all([compute(org, kind, s, sensorType, range[0], range[1], true), readStored(org, s.by, ids, sensorType, range[0], range[1])]);
  const old = new Map(stored.map((r) => [`${r.key}|${r.day}`, r]));
  let revised = 0;
  const now = new Date();
  const rows: Row[] = [];
  for (const [id, days] of fresh)
    for (const [d, v] of days) {
      const prev = old.get(`${id}|${d}`);
      const changed = !!prev && !(sameDelta(prev.delta, v.delta) && sameQ15(prev.q15, v.q15));
      if (prev && !changed) continue;
      if (changed) revised++;
      rows.push({ key: id, day: d, v, computedAt: now, revisedAt: changed ? now : null });
    }
  await write(org, s.by, sensorType, rows, true);
  return revised;
}

// Newest revision of the org's stored days (ms; 0 = never revised): part of the dashboards'
// signature, so a corrected day replaces the copy browsers keep.
export async function rollupRevision(orgId: string): Promise<number> {
  const [[a], [b]] = await Promise.all([
    db.select({ at: max(deviceDays.revisedAt) }).from(deviceDays).where(eq(deviceDays.organizationId, orgId)),
    db.select({ at: max(sensorDays.revisedAt) }).from(sensorDays).where(eq(sensorDays.organizationId, orgId)),
  ]);
  return Math.max(a?.at ? new Date(a.at).getTime() : 0, b?.at ? new Date(b.at).getTime() : 0);
}

const sqlExcluded = (col: string) => sql.raw(`excluded."${col}"`);
