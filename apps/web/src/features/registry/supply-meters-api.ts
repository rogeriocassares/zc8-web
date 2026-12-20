// D137: the supply editor's meter helpers (SupplyMeters.tsx): which meters a supply point may take, and putting one there.
import { useQuery } from "@tanstack/react-query";
import { EQUIPMENT_TYPES } from "@zc8/types";
import { t } from "@/i18n";
import { registryFetch } from "./api";
import { installDevice } from "./install";
import { meterModelsQuery, metersQuery, type Meter, type MeterModel } from "./meters-api";
import type { Device } from "./types";
import type { Utility } from "./supply-api";

export type MeterDevice = Device & { equipment_type?: string | null };
export const METER_TYPES = new Set<string>(EQUIPMENT_TYPES.filter((x) => x.role === "meter").map((x) => x.code));
export const TRANSMITTERS = new Set<string>(EQUIPMENT_TYPES.filter((x) => x.role === "transmitter").map((x) => x.code));
const suggestsOf = new Map<string, string | null>(EQUIPMENT_TYPES.map((x) => [x.code, x.suggests]));
export const devicesQuery = { queryKey: ["registry", "devices"] as const, queryFn: () => registryFetch<MeterDevice[]>("/devices") };

export const devLabel = (d: Device) => `${d.device_model.toUpperCase()} · ${d.serial_number ?? d.dev_eui ?? d.id.slice(0, 8)}`;
export const meterLabel = (m: Meter, mm: MeterModel | undefined) => [mm ? `${mm.vendor} ${mm.model}` : m.type, m.serialNumber ? `SN ${m.serialNumber}` : null, m.itemCode, m.name].filter(Boolean).join(" · ");

// The meters a supply point of this utility may take: Inventory meters ("m:<id>") and meter devices ("d:<id>")
export function useMeterChoices(utility: Utility | null, supplyId?: string) {
  const meters = useQuery(metersQuery);
  const models = useQuery(meterModelsQuery);
  const devices = useQuery(devicesQuery);
  const modelOf = (m: Meter) => models.data?.find((x) => x.code === m.model);
  const fits = (u: string | null | undefined) => !utility || !u || u === utility;
  const meterList = (meters.data ?? []).filter((m) => m.parent !== supplyId && fits(modelOf(m)?.utility ?? suggestsOf.get(m.type ?? "")));
  const deviceList = (devices.data ?? []).filter((d) => d.kind !== "gateway" && d.asset_id !== supplyId && !!d.equipment_type && METER_TYPES.has(d.equipment_type) && fits(suggestsOf.get(d.equipment_type)));
  return { meters, models, devices, modelOf, meterList, deviceList };
}

// Put the chosen meter at the supply point: an Inventory meter stands there, a meter device is installed there
export async function attachMeter(choice: string, supplyId: string) {
  const [kind, id] = choice.split(":");
  if (!id) return;
  if (kind === "m") await registryFetch(`/assets/${id}/placement`, { method: "PUT", body: JSON.stringify({ parent_id: supplyId, note: t("supplyAdd.installNote") }) });
  else await installDevice(id, supplyId, { note: t("supplyAdd.installNote") });
}

