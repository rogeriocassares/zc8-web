// D136: the sensor map's right panel for an open building -- its numbers (the Places headline metrics) and the devices in
// the place picked in the navigator (the building, a floor, a room), grouped by where they are, each with its last
// values. A device opens its charts and numbers (MapDashboard renders them in this panel).
import { Building, ChevronRight, Map as PlanIcon, X } from "lucide-react";
import { PLACE_METRICS, type PlaceMetric, type PlaceMetricKey } from "@zc8/types";
import { Link } from "@tanstack/react-router";
import type { MapAsset } from "@zc8/assets/types";
import { descendants, fmtMetric, pathTo, spaceValue, type BDevice, type Live, type MapBuilding, type Place } from "@/lib/places";
import { fmtNumber, sensorTypeLabel, t } from "@/i18n";
import { SupplyReadings } from "./SupplyReadings";
import { subjectToken } from "@zc8/types";

const FRESH_MS = 2 * 3_600_000;

export function BuildingDevices({
  org,
  building,
  pin,
  place,
  places,
  assets,
  live,
  pulses,
  now,
  onSelectAsset,
  onClose,
  bdevices,
  onPlan,
  planOpen,
}: {
  org: string;
  building: Place;
  // the building's map pin (its live numbers), when it has one
  pin: MapBuilding | null;
  // the place picked in the navigator (the building itself, a floor, a room)
  place: Place;
  places: Place[];
  // the map's devices in this building
  assets: MapAsset[];
  live: Live | undefined;
  pulses: Map<string, number>;
  now: number;
  onSelectAsset: (id: string) => void;
  onClose: () => void;
  // Places' devices (where each is) -- the picked place's values roll up from them (D139)
  bdevices: BDevice[];
  // D139: the picked place (or the floor above it) has a plan: open / close the Plan view
  onPlan?: () => void;
  planOpen?: boolean;
}) {
  const inside = new Set([place.id, ...descendants(places, place.id).map((p) => p.id)]);
  const shown = assets.filter((a) => a.placeId && inside.has(a.placeId));
  // grouped by the place they're in, in tree order
  const groups = new Map<string, MapAsset[]>();
  for (const a of shown) groups.set(a.placeId!, [...(groups.get(a.placeId!) ?? []), a]);
  const order = [place.id, ...descendants(places, place.id).map((p) => p.id)];
  const where = (id: string) => {
    const path = pathTo(places, id);
    const from = path.findIndex((p) => p.id === building.id);
    return path.slice(from + 1).map((p) => (p.code ? `${p.code} · ${p.name}` : p.name)).join(" › ") || building.name;
  };
  const devices = new Set(shown.map((a) => a.deviceId)).size;
  // D139: only the values this place has (its devices' and the places below it), never a row of dashes
  const values = PLACE_METRICS.map((m) => ({ m: m as PlaceMetric, v: spaceValue(place.id, m as PlaceMetric, places, bdevices, live, now) })).filter((x) => x.v !== undefined);

  return (
    <div className="space-y-3 p-4 text-white">
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Building className="size-5 shrink-0" /> <span className="truncate">{place.id === building.id ? building.name : place.name}</span>
          </h2>
          <p className="truncate text-xs text-sky-100/90">
            {place.id !== building.id && `${where(place.id)} · `}
            {t("places.devicesN", { n: devices })}
            {pin && place.id === building.id ? ` · ${t("places.floorsRooms", { f: pin.floors, r: pin.rooms })}` : ""}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label={t("common.close")} className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-slate-300 bg-slate-900 text-white">
          <X className="size-4" />
        </button>
      </header>
      {(values.length > 0 || onPlan) && (
        <div className="grid grid-cols-3 gap-1.5">
          {values.map(({ m, v }) => (
            <div key={m.key} className="rounded-lg border border-white/15 bg-white/5 px-2 py-1">
              <div className="truncate text-[10px] text-white/70">{t(`places.metrics.${m.key as PlaceMetricKey}`)}</div>
              <div className="text-sm font-semibold tabular-nums">{fmtMetric(m, v, t("places.occupied"), t("places.vacant"))}</div>
            </div>
          ))}
          {onPlan && (
            <button type="button" onClick={onPlan} aria-pressed={planOpen} className={`flex flex-col items-center justify-center rounded-lg border px-2 py-1 text-[11px] font-medium ${planOpen ? "border-white bg-white text-slate-900" : "border-white/30 bg-white/10 hover:bg-white/20"}`}>
              <PlanIcon className="size-4" /> {t("map.plan.button")}
            </button>
          )}
        </div>
      )}
      {/* D141: the supply points here with every reading their meters have (power, current, voltage, PF, energy...) */}
      <SupplyReadings insidePlaces={inside} pulses={pulses} deviceIds={[...new Set(assets.map((a) => a.deviceId))]} />
      {!shown.length ? (
        <p className="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm text-sky-100/80">{t("map.building.noDevices")}</p>
      ) : (
        <div className="space-y-3">
          {order
            .filter((id) => groups.has(id))
            .map((id) => (
              <section key={id}>
                <h3 className="mb-1 truncate text-xs font-semibold uppercase tracking-wide text-sky-100/80">{where(id)}</h3>
                <ul className="space-y-1">
                  {groups.get(id)!.map((a) => {
                    const l = live?.[a.deviceId];
                    const fresh = l && now - l.lastSeen < FRESH_MS;
                    const pulse = (pulses.get(subjectToken(a.deviceId)) ?? 0) > now - 10_000; // the live feed keys devices by their NATS token
                    const values = fresh ? Object.entries(l.values).slice(0, 3) : [];
                    return (
                      <li key={a.id}>
                        <button type="button" onClick={() => onSelectAsset(a.id)} className="flex w-full items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-left hover:bg-white/15">
                          <span className={`size-2 shrink-0 rounded-full ${pulse ? "animate-pulse bg-yellow-300" : fresh ? "bg-emerald-400" : "bg-white/30"}`} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{a.name}</span>
                            <span className="flex flex-wrap gap-x-2 text-[11px] text-sky-100/80">
                              {values.length
                                ? values.map(([type, v]) => (
                                    <span key={type}>
                                      {sensorTypeLabel(type)} <span className="font-mono tabular-nums text-white">{fmtNumber(v, { maximumFractionDigits: 2 })}</span>
                                    </span>
                                  ))
                                : t("map.building.sensorsN", { n: a.sensors.length })}
                            </span>
                          </span>
                          <ChevronRight className="size-4 shrink-0 opacity-60" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
        </div>
      )}
      {pin?.canOpen && (
        <Link to="/$org/places" params={{ org }} search={{ place: place.id }} className="flex items-center justify-center gap-1.5 rounded-lg border border-white/30 bg-white/10 px-3 py-2 text-sm hover:bg-white/20">
          <Building className="size-4" /> {t("places.openInApp")}
        </Link>
      )}
    </div>
  );
}
