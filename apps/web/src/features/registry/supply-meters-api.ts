// D137: the supply editor's meter helpers (SupplyMeters.tsx): which meters a supply point may take, and putting one there.
import { useQuery } from "@tanstack/react-query";
import { EQUIPMENT_TYPES } from "@zc8/types";
import { t } from "@/i18n";
import { registryFetch } from "./api";
import { installDevice } from "./install";
import { meterModelsQuery, metersQuery, type Meter, type MeterModel } from "./meters-api";
import type { Device } from "./types";
import type { Utility } from "./supply-api";

export type MeterDevice = Device & { equipment_type?: string | null; utilities?: string[] };
export const METER_TYPES = new Set<string>(EQUIPMENT_TYPES.filter((x) => x.role === "meter").map((x) => x.code));
export const TRANSMITTERS = new Set<string>(EQUIPMENT_TYPES.filter((x) => x.role === "transmitter").map((x) => x.code));
const suggestsOf = new Map<string, string | null>(EQUIPMENT_TYPES.map((x) => [x.code, x.suggests]));
export const devicesQuery = { queryKey: ["registry", "devices"] as const, queryFn: () => registryFetch<MeterDevice[]>("/devices") };

export const devLabel = (d: Device) => `${d.device_model.toUpperCase()} · ${d.serial_number ?? d.dev_eui ?? d.id.slice(0, 8)}`;
export const meterLabel = (m: Meter, mm: MeterModel | undefined) => [mm ? `${mm.vendor} ${mm.model}` : m.type, m.serialNumber ? `SN ${m.serialNumber}` : null, m.itemCode, m.name].filter(Boolean).join(" · ");

// D150: what a meter / a device measures -- a meter: its model's utility, else its type's; a device: what it measures by
// itself (the API's `utilities`: built-in supply sensors + its model's type)
export const meterUtility = (m: Meter, mm: MeterModel | undefined) => mm?.utility ?? suggestsOf.get(m.type ?? "") ?? null;
export const deviceUtilities = (d: MeterDevice) => d.utilities ?? [suggestsOf.get(d.equipment_type ?? "")].filter((u): u is string => !!u);

// The meters a supply point of this utility may take: Inventory meters ("m:<id>") and meter devices ("d:<id>"). Strict
// (D150): a meter of an unknown utility is not offered to a point that has one; readers (pulse counters, UC100s) never.
export function useMeterChoices(utility: Utility | null, supplyId?: string) {
  const meters = useQuery(metersQuery);
  const models = useQuery(meterModelsQuery);
  const devices = useQuery(devicesQuery);
  const modelOf = (m: Meter) => models.data?.find((x) => x.code === m.model);
  const meterList = (meters.data ?? []).filter((m) => m.parent !== supplyId && (!utility || meterUtility(m, modelOf(m)) === utility));
  const deviceList = (devices.data ?? []).filter((d) => {
    if ((d.kind && d.kind !== "end_device") || d.asset_id === supplyId || TRANSMITTERS.has(d.equipment_type ?? "")) return false;
    const us = deviceUtilities(d);
    if (!(METER_TYPES.has(d.equipment_type ?? "") || us.length)) return false;
    return !utility || us.includes(utility);
  });
  return { meters, models, devices, modelOf, meterList, deviceList };
}

// Put the chosen meter at the supply point: an Inventory meter stands there, a meter device is installed there
export async function attachMeter(choice: string, supplyId: string) {
  const [kind, id] = choice.split(":");
  if (!id) return;
  if (kind === "m") await registryFetch(`/assets/${id}/placement`, { method: "PUT", body: JSON.stringify({ parent_id: supplyId, note: t("supplyAdd.installNote") }) });
  else await installDevice(id, supplyId, { note: t("supplyAdd.installNote") });
}

