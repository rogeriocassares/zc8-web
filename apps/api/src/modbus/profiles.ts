// D109: meter profiles -- what a UC100 reads from an RS-485 meter (or a generator controller). One profile per model:
// its serial settings, its register map (only registers with a zc8 sensor type, plus the scale registers they need) and
// its default channel set. profiles.json is generated from the UC100 payload workbook (per-meter register maps from the
// vendors' Modbus documents, each row with its source page and status); never type a vendor address by hand here.
//
// Planning turns a profile into UC100 channels: the defaults as the workbook lists them, or a chosen set of registers
// (two adjacent registers of the same type share one channel read with quantity 2). Each channel value becomes one
// sensor (its sensor type, its scale/exponent/transform for the parser).
import data from "./profiles.json";

export type ProfileRegister = {
  key: string;
  label: string;
  group: string;
  unit: string; // the vendor's unit (the sensor type's unit is zc8's; scale converts)
  address: number; // the UC100 register address (decimal)
  registerType: number; // UC100 register type code (0-41, Milesight's list)
  words: number;
  sign: number;
  status: "confirmed" | "inferred" | "interpolated" | "reference" | "corrected";
  note: string;
  source: string;
  sensorType?: string;
  scale?: number;
  exponent?: string; // key of the scale-exponent register (Schneider PM800)
  transform?: "pf4q";
  conversion?: string;
  // D130: a value scaled by the METER's own rating (ABB ETE-30: raw × the meter's primary current / 16384): scale × rating
  rating?: RatingKind;
};
export type RatingKind = "current" | "voltage" | "power";
export type Ratings = Partial<Record<RatingKind, number>>;
export type ProfileDefault = {
  channel: number;
  name: string;
  address: number;
  registerType: number;
  quantity: number;
  sign: number;
  note: string;
  sensorType?: string;
  scale?: number;
  exponentChannel?: number; // a default channel number
  transform?: "pf4q";
  second?: { key: string; sensorType: string; scale?: number };
  rating?: RatingKind;
};
export type MeterProfile = {
  code: string;
  vendor: string;
  model: string;
  equipmentType: "energy_meter" | "generator";
  source: string;
  serial: { baudRate: number; dataBits: number; stopBits: number; parity: 0 | 1 | 2; note: string };
  unmapped: number; // registers in the source maps with no zc8 sensor type yet
  registers: ProfileRegister[];
  defaults: ProfileDefault[];
  // D130: what each rating means for this model (set per meter in its Meter settings)
  ratings?: Partial<Record<RatingKind, string>>;
};

// The ratings a profile's registers need (a meter must have them set before a device reads it).
export const ratingKinds = (p: MeterProfile): RatingKind[] => [...new Set(p.registers.map((r) => r.rating).filter((x): x is RatingKind => !!x))];

export const PROFILES = (data as { profiles: MeterProfile[] }).profiles;
export const profileByCode = (code: string) => PROFILES.find((p) => p.code === code);

export class PlanError extends Error {}

// One value of a planned channel -> one sensor (or none: a scale register is read only to scale others).
export type PlannedValue = { offset: number; registerKey: string; sensorType: string | null; scale?: number; exponentChannel?: number; transform?: "pf4q" };
export type PlannedChannel = {
  channel: number;
  name: string; // UC100 channel name: 1-16 ASCII characters
  slaveId: number;
  address: number;
  registerType: number;
  quantity: number;
  sign: number;
  values: PlannedValue[];
};

// Width of one value in registers: coils/16-bit = 1, 32-bit = 2, 64-bit = 4.
export const typeWords = (t: number) => (t >= 26 ? 4 : [0, 1, 2, 3, 14, 15].includes(t) ? 1 : 2);
export const channelName = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/[^A-Za-z0-9_+\-.]/g, "_")
    .slice(0, 16) || "ch";

// Channels for a meter at `slaveId`, numbered from the free channels of the UC100 (`used` = taken numbers).
// `keys`: the registers wanted (undefined = the profile's default channel set, as the workbook lists it).
export function planMeter(p: MeterProfile, slaveId: number, used: Set<number>, keys?: string[], ratings: Ratings = {}): PlannedChannel[] {
  if (!Number.isInteger(slaveId) || slaveId < 1 || slaveId > 247) throw new PlanError("slave id must be 1-247");
  // D130: a value scaled by the meter's own rating -- its scale is the profile's times that rating
  const rated = (scale: number | undefined, kind: RatingKind | undefined) => {
    if (!kind) return scale;
    const r = ratings[kind];
    if (!(typeof r === "number" && r > 0)) throw new PlanError(`${p.model}: set the meter's ${kind} rating first (its Inventory item › Meter settings): ${p.ratings?.[kind] ?? kind}`);
    return (scale ?? 1) * r;
  };
  const free = Array.from({ length: 32 }, (_, i) => i + 1).filter((n) => !used.has(n));
  const take = () => {
    const n = free.shift();
    if (n === undefined) throw new PlanError("the UC100 has no free channel left (32 at most)");
    return n;
  };
  const out: PlannedChannel[] = [];
  const types = new Set<string>(); // one sensor per sensor type per meter
  const claim = (t: string | undefined | null) => (t && !types.has(t) ? (types.add(t), t) : null);

  if (!keys) {
    const renumber = new Map<number, number>();
    for (const d of p.defaults) renumber.set(d.channel, take());
    for (const d of p.defaults) {
      const values: PlannedValue[] = [{ offset: 0, registerKey: d.name, sensorType: claim(d.sensorType), scale: rated(d.scale, d.rating), exponentChannel: d.exponentChannel ? renumber.get(d.exponentChannel) : undefined, transform: d.transform }];
      if (d.second) {
        const st = claim(d.second.sensorType);
        if (st) values.push({ offset: 1, registerKey: d.second.key, sensorType: st, scale: d.second.scale });
      }
      out.push({ channel: renumber.get(d.channel)!, name: channelName(d.name), slaveId, address: d.address, registerType: d.registerType, quantity: d.quantity, sign: d.sign, values });
    }
    return out;
  }

  const byKey = new Map(p.registers.map((r) => [r.key, r]));
  const chosen = keys.map((k) => {
    const r = byKey.get(k);
    if (!r) throw new PlanError(`${p.model} has no register "${k}"`);
    return r;
  });
  // the scale registers the chosen ones need
  for (const r of [...chosen]) {
    if (r.exponent && !chosen.some((c) => c.key === r.exponent)) {
      const e = byKey.get(r.exponent);
      if (!e) throw new PlanError(`${r.key} needs scale register ${r.exponent}, missing from the profile`);
      chosen.push(e);
    }
  }
  chosen.sort((a, b) => a.address - b.address);
  const channelOf = new Map<string, number>();
  for (let i = 0; i < chosen.length; i++) {
    const r = chosen[i]!;
    const next = chosen[i + 1];
    const pair = next && next.registerType === r.registerType && next.sign === r.sign && next.address === r.address + typeWords(r.registerType) && !next.key.startsWith("Escala_") && !r.key.startsWith("Escala_");
    const ch = take();
    channelOf.set(r.key, ch);
    const values: PlannedValue[] = [{ offset: 0, registerKey: r.key, sensorType: r.key.startsWith("Escala_") ? null : claim(r.sensorType), scale: rated(r.scale, r.rating), transform: r.transform }];
    if (pair) {
      channelOf.set(next.key, ch);
      values.push({ offset: 1, registerKey: next.key, sensorType: claim(next.sensorType), scale: rated(next.scale, next.rating), transform: next.transform });
      i++;
    }
    out.push({ channel: ch, name: channelName(r.key), slaveId, address: r.address, registerType: r.registerType, quantity: values.length, sign: r.sign, values });
  }
  for (const c of out)
    for (const v of c.values) {
      const e = byKey.get(v.registerKey)?.exponent;
      if (e) v.exponentChannel = channelOf.get(e);
    }
  return out;
}

// The UC100 settings document's channel entries for a plan (src/lns/codecs/milesight.ts uc100Settings).
export const settingsChannels = (plan: PlannedChannel[]) =>
  plan.map((c) => ({ channel_id: c.channel, slave_id: c.slaveId, register_address: c.address, register_type: c.registerType, quantity: c.quantity, sign: c.sign, name: c.name }));
