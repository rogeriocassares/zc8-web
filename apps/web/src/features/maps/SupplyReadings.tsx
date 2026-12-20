// D141: the sensor map's building panel -- the supply points in the picked place (the building, a floor, a room; panels and
// the circuits inside them, water entrances, reservoirs) with every reading their meters have now: power, current,
// voltage, power factor, frequency, energy, flow, level... (GET /registry/v0.1/supply/readings).
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { subjectToken } from "@zc8/types";
import { Gauge } from "lucide-react";
import { registryFetch } from "@/features/registry/api";
import { supplyQuery, type SupplyPoint } from "@/features/registry/supply-api";
import { fmtDateTime, fmtNumber, sensorTypeLabel, t } from "@/i18n";

type Readings = Record<string, { at: number; values: Record<string, { v: number; t: number; unit: string | null }> }>;

// what people look at first
const ORDER = ["power_p_total", "current_i_avg", "current_i1", "current_i2", "current_i3", "voltage_u_ln_avg", "voltage_u_ll_avg", "voltage_u1", "voltage_u2", "voltage_u3", "power_factor", "frequency", "energy_a_plus", "water_flow", "water_volume", "pulse_count", "water_level"];
const rank = (type: string) => {
  const i = ORDER.indexOf(type);
  return i < 0 ? ORDER.length : i;
};
// W -> kW, Wh -> kWh once they get big; everything else as stored
function show(v: number, unit: string | null) {
  if (unit === "W" && Math.abs(v) >= 1000) return `${fmtNumber(v / 1000, { maximumFractionDigits: 1 })} kW`;
  if (unit === "Wh" && Math.abs(v) >= 1000) return `${fmtNumber(v / 1000, { maximumFractionDigits: 1 })} kWh`;
  return `${fmtNumber(v, { maximumFractionDigits: Math.abs(v) < 10 ? 2 : 1 })}${unit ? ` ${unit}` : ""}`;
}

// D142: live, not polled -- a reading arriving on NATS (rt.*, the map's live feed) from one of these devices refreshes the
// readings (at most every 5 s); the 60 s timer is only the fallback for orgs without the live feed.
export function SupplyReadings({ insidePlaces, pulses, deviceIds }: { insidePlaces: Set<string>; pulses: Map<string, number>; deviceIds: string[] }) {
  const all = useQuery(supplyQuery());
  const points = all.data?.supplyPoints ?? [];
  const byId = new Map(points.map((p) => [p.id, p]));
  // a supply point is in the place when its chain of parents (through panels) reaches one of its places
  const inside = (p: SupplyPoint) => {
    for (let cur: SupplyPoint | undefined = p, n = 0; cur && n < 20; n++) {
      if (!cur.parentId) return false;
      if (insidePlaces.has(cur.parentId)) return true;
      cur = byId.get(cur.parentId);
    }
    return false;
  };
  const here = points.filter(inside).sort((a, b) => (a.code ?? a.name).localeCompare(b.code ?? b.name, undefined, { numeric: true }));
  const ids = here.map((p) => p.id);
  const readings = useQuery({
    queryKey: ["registry", "supply-readings", ids.join(",")],
    queryFn: () => registryFetch<Readings>(`/supply/readings?ids=${ids.join(",")}`),
    enabled: ids.length > 0,
    refetchInterval: 60_000,
  });
  const latest = Math.max(0, ...deviceIds.map((d) => pulses.get(subjectToken(d)) ?? 0)); // keyed by NATS token
  const last = useRef(0);
  const { refetch } = readings;
  useEffect(() => {
    if (!latest || !ids.length || latest - last.current < 5_000) return;
    last.current = latest;
    void refetch();
  }, [latest, ids.length, refetch]);
  if (!here.length) return null;
  return (
    <section className="space-y-1.5">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-sky-100/80">{t("map.building.supply")}</h3>
      <ul className="space-y-1">
        {here.map((p) => {
          const r = readings.data?.[p.id];
          const values = Object.entries(r?.values ?? {}).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
          return (
            <li key={p.id} className="rounded-lg border border-white/15 bg-white/5 px-3 py-2">
              <div className="flex items-center gap-1.5 text-sm font-medium">
                <Gauge className="size-3.5 shrink-0 text-sky-100/80" />
                {p.code && <span className="rounded bg-white/15 px-1 font-mono text-[10px]">{p.code}</span>}
                <span className="truncate">{p.name}</span>
                {r?.at ? <span className="ml-auto shrink-0 text-[10px] text-sky-100/60" title={fmtDateTime(r.at)}>{fmtDateTime(r.at)}</span> : null}
              </div>
              {values.length ? (
                <div className="mt-1 flex flex-wrap gap-1">
                  {values.map(([type, x]) => (
                    <span key={type} className="rounded bg-black/25 px-1.5 py-0.5 text-[11px]" title={fmtDateTime(x.t)}>
                      <span className="text-sky-100/75">{sensorTypeLabel(type)}</span> <span className="font-mono tabular-nums text-white">{show(x.v, x.unit)}</span>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="mt-0.5 text-[11px] text-sky-100/60">{p.meters.length || p.channels ? t("map.building.noReadings") : t("supply.noMeter")}</p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
