// D148: a production line can run on the built-in simulator until its devices send data. Nothing is stored or sent:
// every block's readings are computed here from the block's kind, its id (a seed) and the clock, so every viewer sees
// the same values and a refresh continues the same day. The app always shows such a line with the "Simulated data" tag.
//
// Model (one minute at a time): the line is planned 06:00-22:00 local time; in each 10-minute slot a block may stop
// (fault, ~1.5%) or wait for material (idle, ~4.5%). The line produces while no block is stopped, at its nominal rate
// times a performance factor, slower while a block waits; a small share of units is rejected. OEE = availability x
// performance x quality over today's planned minutes so far.
import type { DeviceState } from "@/lib/industry";

export type SimMetric = "temperature" | "speed" | "level" | "cycle_time" | "reject_rate" | "rate";
type Profile = { kw: number; metric?: { key: SimMetric; base: number; amp: number; idle: number } };

// Per block kind (assets.asset_type): rated power and its process value. Unknown kinds draw 1 kW, no process value.
const PROFILES: Record<string, Profile> = {
  robot: { kw: 1.8, metric: { key: "cycle_time", base: 14, amp: 1.2, idle: 0 } },
  conveyor: { kw: 0.75, metric: { key: "speed", base: 18, amp: 0.8, idle: 0 } },
  feeder: { kw: 0.4, metric: { key: "level", base: 62, amp: 25, idle: 15 } },
  station: { kw: 0.6, metric: { key: "cycle_time", base: 22, amp: 2.5, idle: 0 } },
  inspection: { kw: 0.25, metric: { key: "reject_rate", base: 1.6, amp: 0.9, idle: 0 } },
  packing: { kw: 1.5, metric: { key: "rate", base: 30, amp: 2, idle: 0 } },
  machine: { kw: 5.5, metric: { key: "temperature", base: 38, amp: 4, idle: 24 } },
  buffer: { kw: 0.1, metric: { key: "level", base: 45, amp: 30, idle: 45 } },
  plant: { kw: 12 },
  tank: { kw: 0.3, metric: { key: "level", base: 58, amp: 30, idle: 58 } },
  mixer: { kw: 4, metric: { key: "temperature", base: 32, amp: 3, idle: 24 } },
  pasteurizer: { kw: 18, metric: { key: "temperature", base: 72.5, amp: 0.8, idle: 45 } },
  chiller: { kw: 7.5, metric: { key: "temperature", base: 4, amp: 0.7, idle: 8 } },
  filler: { kw: 2.2, metric: { key: "rate", base: 40, amp: 3, idle: 0 } },
};
export const SIM_METRIC_UNIT: Record<SimMetric, string> = { temperature: "°C", speed: "m/min", level: "%", cycle_time: "s", reject_rate: "%", rate: "un/min" };
const profileOf = (type: string | null) => (type && PROFILES[type]) || { kw: 1 };

const MIN = 60_000;
const SHIFT = [6, 22]; // planned hours, local time
const SLOT = 10; // minutes a stop or a wait lasts

// FNV-1a + a final mix: a stable number in [0, 1) for (seed, n).
function rand(seed: string, n: number) {
  let h = 0x811c9dc5;
  const s = `${seed}:${n}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}
// Smooth wander in [-1, 1]: two slow waves, phase from the seed.
const wave = (seed: string, minute: number) => {
  const p = rand(seed, -1) * Math.PI * 2;
  return 0.65 * Math.sin(minute / 47 + p) + 0.35 * Math.sin(minute / 13 + 2 * p);
};
const planned = (minute: number) => {
  const h = new Date(minute * MIN).getHours();
  return h >= SHIFT[0]! && h < SHIFT[1]!;
};

function stateAt(assetId: string, minute: number): DeviceState {
  if (!planned(minute)) return "idle";
  const r = rand(assetId, Math.floor(minute / SLOT));
  return r < 0.015 ? "fault" : r < 0.06 ? "idle" : "running";
}

export type BlockSim = { state: DeviceState; values: Record<string, number> };

function blockAt(assetId: string, type: string | null, minute: number): BlockSim {
  const p = profileOf(type);
  const state = stateAt(assetId, minute);
  const w = wave(assetId, minute);
  const jitter = rand(assetId, minute) - 0.5;
  const load = state === "running" ? 0.82 + 0.12 * w + 0.06 * jitter : state === "idle" ? 0.12 : 0.03;
  const values: Record<string, number> = { power_p_total: Math.max(0, p.kw * 1000 * load) };
  if (p.metric) {
    const m = p.metric;
    values[m.key] = state === "running" ? m.base + m.amp * w + m.amp * 0.15 * jitter : m.idle;
  }
  return { state, values };
}

// The block now (its live card).
export function simulateBlock(assetId: string, type: string | null, now: number): BlockSim {
  return blockAt(assetId, type, Math.floor(now / MIN));
}

export type LineSim = {
  full: [number, number];
  // per minute, last 24 h
  x: Float64Array;
  powerKw: Float64Array;
  metrics: { assetId: string; key: SimMetric; y: Float64Array }[];
  // per hour, last 24 h (bar centers)
  hourX: Float64Array;
  units: Float64Array;
  rejects: Float64Array;
  kpi: { availability: number; performance: number; quality: number; oee: number; unitsToday: number; rejectsToday: number; energyTodayKwh: number; powerNowKw: number; stopsToday: number; nominal: number };
};

// A line's last 24 hours and today's numbers. `blocks` = its steps in order, with their kinds.
export function simulateLine(lineId: string, blocks: { id: string; type: string | null }[], now: number): LineSim {
  const end = Math.floor(now / MIN);
  const start = end - 24 * 60 + 1;
  const n = end - start + 1;
  const midnight = Math.floor(new Date(new Date(now).setHours(0, 0, 0, 0)).getTime() / MIN);
  const nominal = Math.round(20 + rand(lineId, 0) * 40); // units per minute at full speed
  const x = new Float64Array(n);
  const powerKw = new Float64Array(n);
  const metrics = blocks.filter((b) => profileOf(b.type).metric).map((b) => ({ assetId: b.id, type: b.type, key: profileOf(b.type).metric!.key, y: new Float64Array(n) }));
  const hourStart = Math.floor(start / 60) * 60;
  const hours = Math.ceil((end + 1 - hourStart) / 60);
  const hourX = new Float64Array(hours).map((_, i) => (hourStart + i * 60 + 30) * MIN);
  const units = new Float64Array(hours);
  const rejects = new Float64Array(hours);
  let plannedMin = 0;
  let runMin = 0;
  let made = 0;
  let bad = 0;
  let ideal = 0;
  let energy = 0;
  let stops = 0;
  let wasStopped = false;
  for (let i = 0; i < n; i++) {
    const minute = start + i;
    x[i] = minute * MIN;
    let kw = 0;
    let stopped = false;
    let waiting = 0;
    for (const b of blocks) {
      const s = blockAt(b.id, b.type, minute);
      kw += s.values.power_p_total! / 1000;
      if (s.state === "fault") stopped = true;
      else if (s.state === "idle") waiting++;
    }
    for (const m of metrics) m.y[i] = blockAt(m.assetId, m.type, minute).values[m.key]!;
    powerKw[i] = kw;
    const isPlanned = planned(minute) && blocks.length > 0;
    const perf = 0.86 + 0.1 * (0.5 + 0.5 * wave(lineId, minute));
    const rate = isPlanned && !stopped ? nominal * perf * Math.pow(0.6, waiting) : 0;
    const out = Math.round(rate);
    const rej = Math.round(out * (0.008 + 0.02 * rand(lineId, Math.floor(minute / SLOT))));
    const h = Math.floor((minute - hourStart) / 60);
    units[h]! += out - rej;
    rejects[h]! += rej;
    if (minute >= midnight) {
      energy += kw / 60;
      if (isPlanned) {
        plannedMin++;
        ideal += nominal * (stopped ? 0 : 1);
        if (!stopped) runMin++;
        made += out;
        bad += rej;
        if (stopped && !wasStopped) stops++;
      }
    }
    wasStopped = stopped;
  }
  const availability = plannedMin ? runMin / plannedMin : 0;
  const performance = ideal ? made / ideal : 0;
  const quality = made ? (made - bad) / made : 0;
  return {
    full: [start * MIN, (end + 1) * MIN],
    x,
    powerKw,
    metrics: metrics.map(({ assetId, key, y }) => ({ assetId, key, y })),
    hourX,
    units,
    rejects,
    kpi: { availability, performance, quality, oee: availability * performance * quality, unitsToday: made - bad, rejectsToday: bad, energyTodayKwh: energy, powerNowKw: powerKw[n - 1]!, stopsToday: stops, nominal },
  };
}
