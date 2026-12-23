// D128: what a device's sensors measure, and where. The sensor TYPE says whether it is supply (energy / water / gas, or
// "any": its meter's); built-in sensors measure where the device is installed; sensors on an input (pulse, analog...)
// measure at the supply point the meter wired to that input stands at (D129). Wiring an input here re-attributes its sensors.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Gauge } from "lucide-react";
import { sensorTypeLabel, t } from "@/i18n";
import { registryFetch } from "./api";
import { assetTreeQuery } from "./install";
import { meterModelsQuery, metersQuery } from "./meters-api";

type Node = { id: string; name: string; path: string; category: string | null; utility: string | null };
type Measures = {
  inputs: { input: string; kind: "pulse" | "analog" | "digital" | "rs485" | "can"; types: string[]; note: string | null }[];
  sensors: { id: string; type: string; name: string | null; index: number | null; input: string | null; supply: { utility: "energy" | "water" | "gas" | "any"; role: "total" | "rate" | "condition" } | null; meter: Node | null; supplyPoint: Node | null }[];
};

const measuresKey = (id: string) => ["registry", "measures", id] as const;

export function DeviceMeasures({ deviceId, canEdit }: { deviceId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: measuresKey(deviceId), queryFn: () => registryFetch<Measures>(`/devices/${deviceId}/measures`) });
  const tree = useQuery({ ...assetTreeQuery, enabled: canEdit });
  const meterList = useQuery({ ...metersQuery, enabled: canEdit });
  const models = useQuery({ ...meterModelsQuery, enabled: canEdit });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const data = q.data;
  if (!data || (!data.sensors.some((s) => s.supply || s.meter) && !data.inputs.length)) return null;
  const nodes = tree.data ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const pathOf = (id: string) => {
    const out: string[] = [];
    for (let n = byId.get(id), i = 0; n && i < 20; n = n.parent_asset_id ? byId.get(n.parent_asset_id) : undefined, i++) out.unshift(n.code ? `${n.code} · ${n.asset_name}` : n.asset_name);
    return out.join(" › ");
  };
  // D150: a pulse input counts a pulse meter (a hydrometer, a gas meter: its model's interface is pulse) that no other
  // device reads -- never an RS-485 energy meter
  const PULSE_TYPES = new Set(["hydrometer", "gas_meter", "flow_meter"]);
  const modelOf = (code: string | null) => models.data?.find((x) => x.code === code);
  const pulseMeters = (meterList.data ?? []).filter((m) => {
    const mm = modelOf(m.model);
    if (mm ? mm.interface !== "pulse" : !PULSE_TYPES.has(m.type ?? "")) return false;
    return m.readBy.every((r) => r.deviceId === deviceId);
  });
  const meters = pulseMeters
    .map((m) => {
      const u = modelOf(m.model)?.utility ?? (m.type === "hydrometer" ? "water" : m.type === "gas_meter" ? "gas" : null);
      return { id: m.id, label: `${u ? `${t(`supply.util.${u}`)} · ` : ""}${pathOf(m.id) || m.name}` };
    })
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  const wiredTo = (input: string) => data.sensors.find((s) => s.input === input && s.meter)?.meter ?? null;

  async function wire(input: string, meterId: string | null) {
    setBusy(input);
    setError(null);
    try {
      await registryFetch(`/devices/${deviceId}/inputs/${encodeURIComponent(input)}`, { method: "PUT", body: JSON.stringify({ meter_id: meterId }) });
      await Promise.all([qc.invalidateQueries({ queryKey: measuresKey(deviceId) }), qc.invalidateQueries({ queryKey: ["registry"] }), qc.invalidateQueries({ queryKey: ["inventory"] })]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="grid gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <Gauge className="size-4" /> {t("measures.title")}
      </h3>
      <p className="text-xs text-muted-foreground">{t("measures.help")}</p>
      {data.inputs.filter((i) => i.kind !== "rs485").length > 0 && (
        <div className="grid gap-1.5 rounded-md border bg-muted/30 p-2 text-sm">
          {data.inputs
            .filter((i) => i.kind !== "rs485")
            .map((i) => {
              const m = wiredTo(i.input);
              return (
                <label key={i.input} className="grid gap-1 sm:grid-cols-[10rem_1fr] sm:items-center">
                  <span className="text-xs text-muted-foreground">
                    {t("measures.input", { input: i.input, kind: t(`measures.kind.${i.kind}`) })}
                  </span>
                  {canEdit ? (
                    <select className="h-8 rounded-md border bg-background px-2 text-sm" value={m?.id ?? ""} disabled={busy === i.input} onChange={(e) => void wire(i.input, e.target.value || null)} aria-label={t("measures.wiredTo")}>
                      <option value="">{t("measures.nothingWired")}</option>
                      {meters.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span>{m ? m.path : t("measures.nothingWired")}</span>
                  )}
                </label>
              );
            })}
          {canEdit && meters.length === 0 && <p className="text-xs text-muted-foreground">{t("measures.noMeters")}</p>}
        </div>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
      <table className="w-full text-xs">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th className="py-1 pr-2 font-medium">{t("measures.sensor")}</th>
            <th className="py-1 pr-2 font-medium">{t("measures.supply")}</th>
            <th className="py-1 font-medium">{t("measures.where")}</th>
          </tr>
        </thead>
        <tbody>
          {data.sensors
            .filter((s) => s.supply || s.meter || s.supplyPoint)
            .map((s) => (
              <tr key={s.id} className="border-t align-top">
                <td className="py-1 pr-2">
                  {sensorTypeLabel(s.type)}
                  {s.input ? <span className="text-muted-foreground"> · {s.input}</span> : null}
                </td>
                <td className="py-1 pr-2 whitespace-nowrap">
                  {s.supply ? (
                    <span className="rounded-full bg-muted px-1.5">
                      {s.supply.utility === "any" ? t("measures.any") : t(`supply.util.${s.supply.utility}`)} · {t(`measures.role.${s.supply.role}`)}
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="py-1">
                  {s.supplyPoint ? <span>⚡ {s.supplyPoint.path}</span> : <span className="text-amber-700 dark:text-amber-300">{s.input && !s.meter ? t("measures.wireFirst") : t("measures.notAttributed")}</span>}
                  {s.meter && <div className="text-muted-foreground">◄ {s.meter.name}</div>}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </section>
  );
}
