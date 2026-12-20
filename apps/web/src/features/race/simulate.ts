// D145: a simulated FSAE session for Race analysis while a team has no logged data yet. Nothing is stored or sent: the
// session is computed in the browser and always shown with the "Simulated data" tag.
// The car: a ~600 cc four-cylinder FSAE car (6 gears, shift at 11.5k rpm, ~1.5 g lateral, ~1.4 g braking) on an
// autocross-like closed loop (~0.9 km); laps vary a little (grip, braking points), the first starts from standstill.
import { fromColumns, type Session } from "./data";

const G = 9.81;
const DS = 1; // m between track points

// deterministic noise: the same seed, the same session
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// the loop in local metres, resampled every DS metres, with its signed curvature (1/m)
function track() {
  const raw: [number, number][] = [];
  for (let i = 0; i < 2000; i++) {
    const th = (i / 2000) * 2 * Math.PI;
    // a long loop with hairpins (2nd/3rd harmonics), sweepers (5th) and a slalom section (the 11th, only on one side)
    const slalom = Math.max(0, Math.sin(th - 0.4)) ** 3;
    const r = 95 * (1 + 0.34 * Math.sin(2 * th) + 0.16 * Math.cos(3 * th + 0.6) + 0.1 * Math.sin(5 * th + 1.1) + 0.05 * Math.sin(7 * th + 0.3) + 0.06 * slalom * Math.sin(13 * th));
    raw.push([r * Math.cos(th) * 1.3, r * Math.sin(th) * 0.85]);
  }
  raw.push(raw[0]!);
  const pts: [number, number][] = [raw[0]!];
  let carry = 0;
  for (let i = 1; i < raw.length; i++) {
    const [x0, y0] = raw[i - 1]!, [x1, y1] = raw[i]!;
    const seg = Math.hypot(x1 - x0, y1 - y0);
    let d = DS - carry;
    while (d <= seg) {
      pts.push([x0 + ((x1 - x0) * d) / seg, y0 + ((y1 - y0) * d) / seg]);
      d += DS;
    }
    carry = seg - (d - DS);
  }
  const n = pts.length;
  const k = new Float64Array(n);
  const w = 6; // curvature over ±6 m, smoothed
  for (let i = 0; i < n; i++) {
    const a = pts[(i - w + n) % n]!, b = pts[i]!, c = pts[(i + w) % n]!;
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const la = Math.hypot(b[0] - a[0], b[1] - a[1]), lb = Math.hypot(c[0] - b[0], c[1] - b[1]), lc = Math.hypot(c[0] - a[0], c[1] - a[1]);
    k[i] = (2 * cross) / Math.max(1e-6, la * lb * lc);
  }
  return { pts, k, n };
}

const GEARS = [2.75, 2.0, 1.67, 1.44, 1.29, 1.18];
const FINAL = 3.2 * 2.1; // primary x final drive
const WHEEL = 2 * Math.PI * 0.26; // m per wheel turn
const rpmFor = (v: number, g: number) => (v / WHEEL) * GEARS[g]! * FINAL * 60;

export function simulateSession(name: string, opts: { laps?: number; seed?: number; origin?: { lat: number; lng: number }; start?: number } = {}): Session {
  const laps = opts.laps ?? 8;
  const rand = rng(opts.seed ?? 4242);
  const origin = opts.origin ?? { lat: -23.6475, lng: -46.5735 };
  const t0 = opts.start ?? Date.now() - 30 * 60_000;
  const { pts, k, n } = track();
  const total = n * laps;

  // per-lap driver variation: grip and how late the braking is
  const grip = Array.from({ length: laps }, (_, i) => (i === 0 ? 0.9 : 0.95 + rand() * 0.05) * 1.5 * G);
  const brake = Array.from({ length: laps }, () => (1.25 + rand() * 0.15) * G);
  const vLim = new Float64Array(total);
  for (let i = 0; i < total; i++) vLim[i] = Math.min(27, Math.sqrt(grip[Math.floor(i / n)]! / Math.max(1e-4, Math.abs(k[i % n]!)))); // 27 m/s ≈ 97 km/h
  // speed profile: accelerate forward (less with speed: drag, power), brake backwards; standstill at the start
  const v = new Float64Array(total);
  v[0] = 0;
  for (let i = 1; i < total; i++) {
    const acc = 0.65 * G * Math.max(0.1, 1 - v[i - 1]! / 31);
    v[i] = Math.min(vLim[i]!, Math.sqrt(v[i - 1]! ** 2 + 2 * acc * DS));
  }
  for (let i = total - 2; i >= 0; i--) v[i] = Math.min(v[i]!, Math.sqrt(v[i + 1]! ** 2 + 2 * brake[Math.floor(i / n)]! * DS));
  // time at each track point
  const tAt = new Float64Array(total);
  for (let i = 1; i < total; i++) tAt[i] = tAt[i - 1]! + (2 * DS) / Math.max(0.6, v[i]! + v[i - 1]!);

  const hz = 20;
  const cols: Record<string, { t: number[]; v: number[] }> = {};
  const put = (c: string, t: number, x: number) => ((cols[c] ??= { t: [], v: [] }).t.push(t), cols[c].v.push(x));
  const mLat = 111_320, mLng = 111_320 * Math.cos((origin.lat * Math.PI) / 180);
  let gear = 0, coolant = 78, j = 0, prevV = 0;
  const end = tAt[total - 1]!;
  for (let s = 0; s <= end; s += 1 / hz) {
    while (j < total - 2 && tAt[j + 1]! < s) j++;
    const f = (s - tAt[j]!) / Math.max(1e-6, tAt[j + 1]! - tAt[j]!);
    const i = j % n, i2 = (j + 1) % n;
    const x = pts[i]![0] + (pts[i2]![0] - pts[i]![0]) * f, y = pts[i]![1] + (pts[i2]![1] - pts[i]![1]) * f;
    const sp = v[j]! + (v[j + 1]! - v[j]!) * f;
    const ax = (sp - prevV) * hz;
    prevV = sp;
    const curv = k[i]!;
    // gears: up at 11.5k rpm, down below 6.5k
    while (gear < 5 && rpmFor(sp, gear) > 11_500) gear++;
    while (gear > 0 && rpmFor(sp, gear) < 6_500) gear--;
    const rpm = Math.max(3_200, rpmFor(sp, gear)) + (rand() - 0.5) * 120;
    const noise = (a: number) => (rand() - 0.5) * a;
    const tt = t0 + s * 1000;
    coolant += (0.0025 * (rpm / 10_000) - (coolant - 78) * 0.00004) * (20 / hz);
    put("latitude", tt, origin.lat + y / mLat + noise(2e-7));
    put("longitude", tt, origin.lng + x / mLng + noise(2e-7));
    put("gps_speed", tt, sp * 3.6 + noise(0.6));
    put("engine_rpm", tt, rpm);
    put("gear", tt, gear + 1);
    put("throttle_position", tt, Math.max(0, Math.min(100, ax > 0.5 ? 100 - noise(4) - (sp > 25 ? 10 : 0) : ax > -1 ? 35 + noise(10) : 0)));
    put("brake_pressure_front", tt, Math.max(0, ax < -2 ? (-ax / G) * 42 + noise(1.5) : noise(0.3)));
    put("steering_angle", tt, (Math.atan(1.55 * curv) * 180) / Math.PI * 4.8 + noise(1.2));
    put("g_force_lateral", tt, (sp * sp * curv) / G + noise(0.05));
    put("g_force_longitudinal", tt, ax / G + noise(0.04));
    put("coolant_temperature", tt, coolant + noise(0.2));
    put("oil_pressure", tt, 1.2 + rpm / 2_600 + noise(0.1));
    put("battery_voltage", tt, 13.9 - (rpm < 4_000 ? 0.4 : 0) + noise(0.05));
  }
  return { ...fromColumns(name, cols), simulated: true };
}
