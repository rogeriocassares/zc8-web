import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ENERGY_METRICS, type EnergyMetric } from "@/lib/flows";
import { Building, Car, Cctv, ChevronDown, ChevronLeft, ChevronRight, Droplets, Flame, Loader2, MapPin, RotateCw, Wrench, Zap } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { PLACE_METRICS } from "@zc8/types";
import { sensorTypeLabel, t } from "@/i18n";

// Layer switcher of the sensor map (DECISIONS.md D28): sensors (filterable by sensor_type), energy and water flows,
// cameras, live vehicles, Places, Facilities service requests (D44), the heat layer -- plus the live-feed status.
// D136: chips across the top of the map, as in Google Maps; a chip with options opens them below it.
export type LayerKey = "sensors" | "energy" | "water" | "cameras" | "vehicles" | "buildings" | "requests" | "heat";
export type Layers = Record<LayerKey, boolean>;

const ICON: Record<LayerKey, LucideIcon> = { sensors: MapPin, energy: Zap, water: Droplets, cameras: Cctv, vehicles: Car, buildings: Building, requests: Wrench, heat: Flame };
const COLOR: Record<LayerKey, string> = { sensors: "#4f46e5", energy: "#ca8a04", water: "#0284c7", cameras: "#db2777", vehicles: "#059669", buildings: "#7c3aed", requests: "#dc2626", heat: "#ea580c" };

export function LayerChips({
  layers,
  onLayers,
  available,
  counts,
  sensorTypes,
  typeFilter,
  onTypeFilter,
  groups = [],
  groupFilter = null,
  onGroupFilter,
  status = {},
  heatMetric,
  onHeatMetric,
  heatNote,
  energyMetric,
  onEnergyMetric,
  actions,
}: {
  layers: Layers;
  onLayers: (l: Layers) => void;
  available: LayerKey[];
  counts: Partial<Record<LayerKey, number>>;
  sensorTypes: { type: string; count: number }[];
  typeFilter: string[];
  onTypeFilter: (types: string[]) => void;
  // D58: show only the sensors of one group (device, asset or sensor group).
  groups?: { id: string; name: string; kind: string }[];
  groupFilter?: string | null;
  onGroupFilter?: (id: string | null) => void;
  // Per layer: still loading, or failed (with a reload of just that layer -- its queries also
  // retry themselves every 30 s; the page and the other layers are never reloaded).
  status?: Partial<Record<LayerKey, { loading?: boolean; failed?: boolean; busy?: boolean; retry?: () => void }>>;
  // the Heat layer's metric (PLACE_METRICS key) and a note (e.g. "2D only")
  heatMetric?: string;
  onHeatMetric?: (key: string) => void;
  heatNote?: string | null;
  // D135: the Energy flow's chips -- what its lines show
  energyMetric?: EnergyMetric;
  onEnergyMetric?: (m: EnergyMetric) => void;
  // buttons after the chips (edit flows, place cameras, report a problem)
  actions?: ReactNode;
}) {
  const [menu, setMenu] = useState<LayerKey | null>(null);
  // D138: the options open right under their chip (not at the bar's left edge, over the places panel)
  const [menuLeft, setMenuLeft] = useState(0);
  const [q, setQ] = useState("");
  const shownTypes = useMemo(() => sensorTypes.filter((s) => !q || s.type.includes(q.toLowerCase()) || sensorTypeLabel(s.type).toLowerCase().includes(q.toLowerCase())), [sensorTypes, q]);
  const root = useRef<HTMLDivElement>(null);
  // a click outside closes the open options
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setMenu(null);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);
  // D137: one line of chips; < and > slide it when it doesn't fit
  const row = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const update = () => setEdges({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => (el.removeEventListener("scroll", update), ro.disconnect());
  }, []);
  const slide = (dir: -1 | 1) => row.current?.scrollBy({ left: dir * Math.max(160, (row.current?.clientWidth ?? 320) * 0.6), behavior: "smooth" });
  const hasMenu = (k: LayerKey) => k === "sensors" || (k === "energy" && !!onEnergyMetric) || (k === "heat" && !!onHeatMetric);

  return (
    <div ref={root} className="pointer-events-auto relative">
      {edges.left && (
        <button type="button" onClick={() => slide(-1)} aria-label={t("map.chipsLeft")} className="absolute left-0 top-0 z-10 flex size-8 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-700 shadow-md hover:bg-gray-50">
          <ChevronLeft className="size-4" />
        </button>
      )}
      {edges.right && (
        <button type="button" onClick={() => slide(1)} aria-label={t("map.chipsRight")} className="absolute right-0 top-0 z-10 flex size-8 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-700 shadow-md hover:bg-gray-50">
          <ChevronRight className="size-4" />
        </button>
      )}
      <div ref={row} className={`flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${edges.left ? "pl-10" : ""} ${edges.right ? "pr-10" : ""}`}>
        {available.map((k) => {
          const Icon = ICON[k];
          const on = layers[k];
          const st = status[k];
          return (
            <div key={k} className={`flex h-8 shrink-0 items-center overflow-hidden rounded-full border text-sm shadow-md transition-colors ${on ? "border-transparent bg-[#e8f0fe] text-[#174ea6]" : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"}`}>
              <button type="button" aria-pressed={on} onClick={() => onLayers({ ...layers, [k]: !on })} className="flex h-full items-center gap-1.5 pl-3 pr-2.5">
                <Icon className="size-4" style={{ color: on ? COLOR[k] : "#5f6368" }} />
                <span className="whitespace-nowrap font-medium">{t(`map.layer.${k}`)}</span>
                {st?.loading ? (
                  <Loader2 className="size-3.5 animate-spin opacity-60" aria-label={t("common.loading")} />
                ) : (
                  !st?.failed && counts[k] !== undefined && <span className="text-xs tabular-nums opacity-60">{counts[k]}</span>
                )}
              </button>
              {st?.failed && (
                <button
                  type="button"
                  onClick={() => st.retry?.()}
                  disabled={st.busy}
                  title={`${t("map.layerFailed")} · ${t("common.partAutoRetry")}`}
                  aria-label={`${t("common.partRetry")}: ${t(`map.layer.${k}`)}`}
                  className="mr-1 flex size-6 items-center justify-center rounded-full bg-red-100 text-red-700 hover:bg-red-200 disabled:opacity-70"
                >
                  <RotateCw className={`size-3.5 ${st.busy ? "animate-spin" : ""}`} />
                </button>
              )}
              {hasMenu(k) && (
                <button type="button" aria-expanded={menu === k} aria-label={t("map.layerOptions", { layer: t(`map.layer.${k}`) })} onClick={(e) => {
                    const chip = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
                    const bar = root.current!.getBoundingClientRect();
                    setMenuLeft(Math.max(0, Math.min(chip.left - bar.left, bar.width - 288)));
                    setMenu(menu === k ? null : k);
                  }} className="flex h-full items-center border-l border-black/10 px-1.5 hover:bg-black/5">
                  {k === "sensors" && (typeFilter.length > 0 || groupFilter) && <span className="mr-1 size-1.5 rounded-full bg-[#1a73e8]" />}
                  <ChevronDown className={`size-3.5 transition-transform ${menu === k ? "rotate-180" : ""}`} />
                </button>
              )}
            </div>
          );
        })}
        {actions}
      </div>

      {menu && (
        <div role="dialog" aria-label={t("map.layerOptions", { layer: t(`map.layer.${menu}`) })} className="absolute top-10 z-40 w-72 rounded-xl border border-gray-200 bg-white p-3 text-sm text-gray-800 shadow-2xl" style={{ left: menuLeft }}>
          <div className="mb-2 flex items-center justify-between font-medium">
            {t(`map.layer.${menu}`)}
            <button type="button" onClick={() => setMenu(null)} aria-label={t("common.close")} className="rounded-full px-1.5 text-gray-500 hover:bg-gray-100">
              ×
            </button>
          </div>
          {menu === "sensors" && (
            <div className="grid gap-2">
              {groups.length > 0 && onGroupFilter && (
                <select value={groupFilter ?? ""} onChange={(e) => onGroupFilter(e.target.value || null)} aria-label={t("map.group")} className="h-8 rounded border border-gray-300 bg-white px-2 text-xs">
                  <option value="">{t("map.allGroups")}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} · {t(`groups.kind.${g.kind as "device"}`)}
                    </option>
                  ))}
                </select>
              )}
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("map.searchTypes")} className="h-8 rounded border border-gray-300 px-2 text-xs" />
              <ul className="max-h-60 overflow-y-auto">
                {shownTypes.map((s) => (
                  <li key={s.type}>
                    <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-xs hover:bg-gray-100">
                      <input type="checkbox" checked={typeFilter.includes(s.type)} onChange={(e) => onTypeFilter(e.target.checked ? [...typeFilter, s.type] : typeFilter.filter((x) => x !== s.type))} />
                      <span className="flex-1 truncate">{sensorTypeLabel(s.type)}</span>
                      <span className="text-gray-500">{s.count}</span>
                    </label>
                  </li>
                ))}
              </ul>
              {typeFilter.length > 0 && (
                <button type="button" className="justify-self-start text-xs text-[#1a73e8] hover:underline" onClick={() => onTypeFilter([])}>
                  {t("map.allTypes")}
                </button>
              )}
            </div>
          )}
          {menu === "energy" && onEnergyMetric && (
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t("map.energyMetric")}>
              {ENERGY_METRICS.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={energyMetric === m}
                  onClick={() => onEnergyMetric(m)}
                  className={`rounded-full border px-3 py-1 text-xs ${energyMetric === m ? "border-transparent bg-[#e8f0fe] font-medium text-[#174ea6]" : "border-gray-300 hover:bg-gray-50"}`}
                >
                  {t(`map.energyMetrics.${m}`)}
                </button>
              ))}
            </div>
          )}
          {menu === "heat" && onHeatMetric && (
            <div className="grid gap-1">
              <select value={heatMetric} onChange={(e) => onHeatMetric(e.target.value)} aria-label={t("map.heatMetric")} className="h-8 rounded border border-gray-300 bg-white px-2 text-xs">
                {PLACE_METRICS.map((m) => (
                  <option key={m.key} value={m.key}>
                    {t(`places.metrics.${m.key}`)}
                  </option>
                ))}
              </select>
              {heatNote && <span className="text-[11px] text-gray-500">{heatNote}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
