// D130: the meter catalog (meter_models) and the org's meters with their settings (apps/api src/routes/meters.ts).
import { registryFetch } from "./api";

export type Serial = { baudRate: number; dataBits: number; stopBits: number; parity: number };
export type MeterModel = { code: string; vendor: string; vendorCode: string; model: string; equipmentType: string; utility: "energy" | "water" | "gas" | null; interface: "rs485" | "pulse" | "analog" | "mbus"; modbusProfile: string | null; serial: Serial | null; litersPerPulse: number | null; note: string | null; ratings: { kind: RatingKind; help: string }[] };
export type RatingKind = "current" | "voltage" | "power";
export type Meter = {
  id: string;
  name: string;
  type: string | null;
  parent: string | null;
  itemCode: string | null;
  itemId: string | null; // its Inventory item (D150: where its reader is attached)
  model: string | null;
  serialNumber: string | null;
  slaveId: number | null;
  serial: Serial | null;
  litersPerPulse: number | null; // its model's (fixed): 1 pulse = n litres
  ratings: Partial<Record<RatingKind, number>> | null; // the meter's primary current (A), voltage (V), power (W)
  at: string | null; // its supply point, "QGBT-A · Panel A"
  readBy: { deviceId: string; model: string; label: string; input: string | null; slaveId: number | null }[];
};

export const meterModelsQuery = { queryKey: ["registry", "meter-models"] as const, queryFn: () => registryFetch<MeterModel[]>("/meter-models"), staleTime: 300_000 };
export const metersQuery = { queryKey: ["registry", "meters"] as const, queryFn: () => registryFetch<Meter[]>("/meters") };
// "8N2 · 9600" -- the RS-485 settings as people write them
export const serialText = (s: Serial | null | undefined) => (s ? `${s.dataBits}${["N", "O", "E"][s.parity] ?? "?"}${s.stopBits} · ${s.baudRate}` : "—");
