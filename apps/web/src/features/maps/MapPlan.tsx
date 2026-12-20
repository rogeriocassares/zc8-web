// D139: the sensor map's Plan view -- the engineering plan uploaded in Places (a floor's, or the building's) for the place
// picked in the navigator, floating over the map between the side panels: rooms coloured by a metric, devices on it.
// Read only (drawn and laid out in Places › the place › Plan). A room opens that room; a device opens its charts.
import { useState } from "react";
import { X } from "lucide-react";
import { PLACE_METRICS, type PlaceMetric } from "@zc8/types";
import { FloorPlan } from "@/features/places/FloorPlan";
import { childrenOf, descendants, spaceValue, type Overview, type Live, type Place, type PlanInfo } from "@/lib/places";
import { t } from "@/i18n";

export function MapPlan({ ov, live, host, plan, selected, onRoom, onDevice, onClose }: { ov: Overview; live: Live | undefined; host: Place; plan: PlanInfo; selected: string | null; onRoom: (id: string) => void; onDevice: (deviceId: string) => void; onClose: () => void }) {
  const rooms = childrenOf(ov.places, host.id).filter((s) => s.kind === "room" || s.kind === "zone");
  const inside = new Set([host.id, ...descendants(ov.places, host.id).map((s) => s.id)]);
  const devices = ov.devices.filter((d) => inside.has(d.assetId));
  // the metrics this floor has values for; the first one colours the rooms
  const available = PLACE_METRICS.filter((m) => spaceValue(host.id, m as PlaceMetric, ov.places, ov.devices, live) !== undefined);
  const [key, setKey] = useState<string | null>(null);
  const metric = (PLACE_METRICS.find((m) => m.key === key) ?? available[0] ?? PLACE_METRICS[0]!) as PlaceMetric;
  return (
    <div className="pointer-events-auto flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-2xl">
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{t("map.plan.title", { place: host.code ? `${host.code} · ${host.name}` : host.name })}</h2>
        {available.length > 1 && (
          <select value={metric.key} onChange={(e) => setKey(e.target.value)} aria-label={t("map.heatMetric")} className="h-7 rounded border bg-background px-1.5 text-xs">
            {available.map((m) => (
              <option key={m.key} value={m.key}>
                {t(`places.metrics.${m.key}`)}
              </option>
            ))}
          </select>
        )}
        <button type="button" onClick={onClose} aria-label={t("common.close")} className="flex size-7 items-center justify-center rounded-full hover:bg-muted">
          <X className="size-4" />
        </button>
      </header>
      <div className="min-h-0 flex-1 p-2">
        <FloorPlan
          plan={plan}
          rooms={rooms}
          devices={devices}
          places={ov.places}
          allDevices={ov.devices}
          live={live}
          metric={metric}
          selected={selected}
          onSelect={(id, kind) => (kind === "room" ? onRoom(id) : onDevice(id))}
        />
      </div>
    </div>
  );
}
