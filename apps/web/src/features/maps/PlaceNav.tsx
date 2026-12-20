// D136: the sensor map's place navigator (left panel). With no building open it is the whole place tree; with a building
// open, that building's floors, rooms and zones. A click picks the place: the map flies to it, the right panel lists
// the devices in it. Each row counts the devices (shown on the map) in it and below it.
import { useMemo, useState } from "react";
import { ArrowLeft, Building2, ChevronRight, DoorOpen, Layers, MapPinned, PanelLeftClose, Rows3, Trees } from "lucide-react";
import { childrenOf, pathTo, type Place } from "@/lib/places";
import { t } from "@/i18n";

const KIND_ICON = { site: MapPinned, area: Trees, building: Building2, floor: Layers, room: DoorOpen, zone: Rows3 } as const;

export function PlaceNav({
  places,
  building,
  selected,
  counts,
  onPick,
  onBack,
  onCollapse,
}: {
  places: Place[];
  building: Place | null;
  selected: string | null;
  // devices shown on the map, per place, itself and everything below it
  counts: Map<string, number>;
  onPick: (p: Place) => void;
  onBack: () => void;
  onCollapse: () => void;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const inPath = useMemo(() => new Set(selected ? pathTo(places, selected).map((p) => p.id) : []), [places, selected]);
  const roots = building ? childrenOf(places, building.id) : childrenOf(places, null);
  const matches = q.trim()
    ? places.filter((p) => (!building || pathTo(places, p.id).some((x) => x.id === building.id)) && `${p.code ?? ""} ${p.name}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 60)
    : null;

  const row = (p: Place, depth: number): React.ReactNode => {
    const kids = childrenOf(places, p.id);
    const isOpen = open[p.id] ?? (depth === 0 || inPath.has(p.id));
    const Icon = KIND_ICON[p.kind];
    const n = counts.get(p.id) ?? 0;
    return (
      <li key={p.id}>
        <div className={`flex items-center rounded-md pr-2 text-sm ${selected === p.id ? "bg-white/20 font-medium" : "hover:bg-white/10"}`} style={{ paddingLeft: depth * 12 }}>
          <button type="button" aria-label={isOpen ? t("places.collapse") : t("places.expand")} onClick={() => setOpen({ ...open, [p.id]: !isOpen })} className={`flex size-6 shrink-0 items-center justify-center ${kids.length ? "" : "invisible"}`}>
            <ChevronRight className={`size-3.5 transition-transform ${isOpen ? "rotate-90" : ""}`} />
          </button>
          <button type="button" onClick={() => onPick(p)} className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left">
            <Icon className="size-4 shrink-0 text-sky-100/80" />
            {p.code && <span className="rounded bg-white/15 px-1 font-mono text-[10px]">{p.code}</span>}
            <span className="truncate">{p.name}</span>
          </button>
          {n > 0 && <span className="ml-1 rounded-full bg-[#4f46e5] px-1.5 text-[10px] font-semibold tabular-nums">{n}</span>}
        </div>
        {isOpen && kids.length > 0 && <ul>{kids.map((k) => row(k, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col p-3">
      <header className="mb-2 flex items-center gap-2">
        {building ? (
          <button type="button" onClick={onBack} className="flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-white/15" aria-label={t("map.nav.allPlaces")} title={t("map.nav.allPlaces")}>
            <ArrowLeft className="size-4" />
          </button>
        ) : null}
        <button type="button" onClick={() => building && onPick(building)} className="min-w-0 flex-1 text-left">
          <h2 className="truncate font-semibold">{building ? building.name : t("map.nav.title")}</h2>
          <p className="truncate text-[11px] text-sky-100/80">{building ? t("map.nav.buildingHelp") : t("map.nav.help")}</p>
        </button>
        <button type="button" onClick={onCollapse} className="flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-white/15" aria-label={t("map.nav.hide")} title={t("map.nav.hide")}>
          <PanelLeftClose className="size-4" />
        </button>
      </header>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("map.nav.search")} className="mb-2 h-8 rounded-md border border-white/20 bg-white/10 px-2 text-sm text-white placeholder:text-white/50" />
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]">
        {matches ? (
          <ul>
            {matches.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => onPick(p)} className="w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-white/10">
                  <span className="block truncate">{p.code ? `${p.code} · ${p.name}` : p.name}</span>
                  <span className="block truncate text-[11px] text-sky-100/70">{pathTo(places, p.id).slice(0, -1).map((x) => x.name).join(" › ")}</span>
                </button>
              </li>
            ))}
            {!matches.length && <li className="px-2 py-1.5 text-xs text-sky-100/70">{t("map.nav.none")}</li>}
          </ul>
        ) : roots.length ? (
          <ul>{roots.map((r) => row(r, 0))}</ul>
        ) : (
          <p className="px-2 py-1.5 text-xs text-sky-100/70">{building ? t("map.nav.emptyBuilding") : t("map.nav.empty")}</p>
        )}
      </div>
    </div>
  );
}
