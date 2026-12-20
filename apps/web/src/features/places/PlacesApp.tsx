import { createContext, useContext, useMemo, useRef, useState } from "react";
import { treeDrag, type Where } from "@/components/tree-drag";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Building2, CalendarDays, CheckSquare, ChevronRight, Cpu, DoorOpen, Layers, MapPinned, MonitorSmartphone, Pencil, Plus, Rows3, Settings, Trees } from "lucide-react";
import { PLACE_METRICS, band, type PlaceMetric, type PlaceMetricKey } from "@zc8/types";
import {
  addDays,
  bookingNow,
  bookingsQuery,
  childrenOf,
  computersQuery,
  deviceOnline,
  deviceValue,
  fmtMetric,
  liveQuery,
  metricOf,
  overviewQuery,
  pathTo,
  PLACE_PARENT,
  PLACE_ROOT,
  placesCall,
  spaceHas,
  spaceLastSeen,
  spaceValue,
  startOfDay,
  type Live,
  type Overview,
  type Place,
  type PlaceKind,
} from "@/lib/places";
import type { PlacesTab } from "@/routes/$org/places";
import { RoomComputers, SoftwareSearch } from "./Software";
import { WhatsHere } from "./WhatsHere";
import { RoomAgenda, ScheduleTab } from "./Schedule";
import { dateInput, parseDate, useNow } from "./helpers";
import { AccessSheet } from "./AccessSheet";
import { DevicesSheet, GroupPlaceSheet, PlaceSheet } from "./PlaceSheets";
import { PlanPanel } from "./PlanPanel";
import { PlaceName, type PlaceLabelShow } from "./PlaceName";
import { History } from "./History";
import { t, fmtDateTime, fmtNumber, sensorTypeLabel } from "@/i18n";
import { fmtAgo } from "@/features/registry/fmt-ago";

// Places (DECISIONS.md D40): buildings > floors > rooms/zones on the left, the selected
// space on the right -- its live comfort/occupancy/energy, its 2D plan with rooms coloured by the
// chosen metric, its children and devices. ?place= is the selection, ?metric= the plan colouring.
const KIND_ICON = {
  site: MapPinned,
  area: Trees,
  building: Building2,
  floor: Layers,
  room: DoorOpen,
  zone: Rows3,
} as const;
const HEADLINE: PlaceMetricKey[] = ["temperature", "humidity", "co2", "people", "occupied", "power"];
const TONE_TEXT = ["text-emerald-600 dark:text-emerald-400", "text-amber-600 dark:text-amber-400", "text-red-600 dark:text-red-400"] as const;

const TABS: { key: PlacesTab; icon: typeof Building2 }[] = [
  { key: "places", icon: Building2 },
  { key: "schedule", icon: CalendarDays },
  { key: "software", icon: MonitorSmartphone },
];

// No value shown (the chips cleared): nothing in the tree, neutral plans, no history chart.
const NO_METRIC = { key: "none", types: [], agg: "avg", unit: "", digits: 0 } as unknown as PlaceMetric;

// The place tree's width on large screens: dragged (or arrow keys) on its right edge, double-click = default.
// Remembered per browser -- a viewer convenience, so storage may fail silently.
const TREE_W = { min: 224, max: 640, def: 288, key: "zc8.places.treeWidth" };
function useTreeWidth() {
  const [w, setW] = useState(() => {
    try {
      const v = Number(localStorage.getItem(TREE_W.key));
      return v >= TREE_W.min && v <= TREE_W.max ? v : TREE_W.def;
    } catch {
      return TREE_W.def;
    }
  });
  const set = (v: number) => {
    const c = Math.round(Math.min(TREE_W.max, Math.max(TREE_W.min, v)));
    setW(c);
    try {
      localStorage.setItem(TREE_W.key, String(c));
    } catch {
      /* private window: the width just isn't remembered */
    }
  };
  return [w, set] as const;
}

// What the tree's rows show: code and name, only the code, or only the name. Per browser (a viewer convenience).
const LABEL_KEY = "zc8.places.treeLabel";
const TreeLabel = createContext<PlaceLabelShow>("both");
function useTreeLabel() {
  const [v, setV] = useState<PlaceLabelShow>(() => {
    try {
      const x = localStorage.getItem(LABEL_KEY);
      return x === "code" || x === "name" ? x : "both";
    } catch {
      return "both";
    }
  });
  const set = (x: PlaceLabelShow) => {
    setV(x);
    try {
      localStorage.setItem(LABEL_KEY, x);
    } catch {
      /* not remembered */
    }
  };
  return [v, set] as const;
}

function LabelChips({ value, onChange }: { value: PlaceLabelShow; onChange: (v: PlaceLabelShow) => void }) {
  return (
    <div role="radiogroup" aria-label={t("places.label.title")} className="inline-flex shrink-0 rounded-md border p-0.5 text-[11px]">
      {(["both", "code", "name"] as const).map((k) => (
        <button
          key={k}
          type="button"
          role="radio"
          aria-checked={value === k}
          onClick={() => onChange(k)}
          title={t(`places.label.${k}Help`)}
          className={`rounded px-1.5 py-0.5 ${value === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}
        >
          {t(`places.label.${k}`)}
        </button>
      ))}
    </div>
  );
}

function TreeResizer({ width, onWidth }: { width: number; onWidth: (w: number) => void }) {
  const start = useRef<{ x: number; w: number } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("places.resizeTree")}
      aria-valuemin={TREE_W.min}
      aria-valuemax={TREE_W.max}
      aria-valuenow={width}
      tabIndex={0}
      title={t("places.resizeTree")}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, w: width };
      }}
      onPointerMove={(e) => start.current && onWidth(start.current.w + e.clientX - start.current.x)}
      onPointerUp={() => (start.current = null)}
      onPointerCancel={() => (start.current = null)}
      onDoubleClick={() => onWidth(TREE_W.def)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onWidth(width - 16);
        else if (e.key === "ArrowRight") onWidth(width + 16);
        else return;
        e.preventDefault();
      }}
      className="group absolute top-0 -right-3 z-10 hidden h-full w-3 cursor-col-resize touch-none justify-center lg:flex"
    >
      <span className="h-full w-0.5 rounded-full bg-transparent transition-colors group-hover:bg-primary/40 group-focus-visible:bg-primary group-active:bg-primary" />
    </div>
  );
}

export function PlacesApp({ org, placeId, metricKey, tab, q, day }: { org: string; placeId?: string; metricKey: PlaceMetricKey | "none"; tab: PlacesTab; q: string; day?: string }) {
  const [treeW, setTreeW] = useTreeWidth();
  const [treeLabel, setTreeLabel] = useTreeLabel();
  const { data: ov, error } = useQuery(overviewQuery(org));
  const { data: live } = useQuery(liveQuery(org));
  const navigate = useNavigate({ from: "/$org/places" });
  const qc = useQueryClient();
  const [sheet, setSheet] = useState<null | { edit: Place } | { create: { kind: PlaceKind; parentId: string | null } } | { devices: Place } | { access: true } | { group: Place[] }>(null);
  // D114: Select mode -- tick places in the tree, then edit what they share at once
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const pick = (id: string) => setPicked((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  // D102: drag a place onto another (or onto "All sites" for the top) to move it -- for who may create places
  const [moveMsg, setMoveMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [treeQ, setTreeQ] = useState("");
  const now = useNow();
  const setTab = (next: PlacesTab) =>
    void navigate({
      search: (s) => ({ ...s, tab: next === "places" ? undefined : next }),
    });
  // Opening a room from the schedule or a search result goes to its page.
  const openPlace = (id: string) => void navigate({ search: (s) => ({ ...s, tab: undefined, place: id }) });
  const setQ = (next: string) =>
    void navigate({
      search: (s) => ({ ...s, q: next || undefined }),
      replace: true,
    });
  const dayDate = parseDate(day) ?? startOfDay(new Date(now));
  const setDay = (d: Date) =>
    void navigate({
      search: (s) => ({ ...s, day: dateInput(d) }),
      replace: true,
    });
  const metric = metricKey === "none" ? NO_METRIC : metricOf(metricKey);
  const go = (place?: string) => void navigate({ search: (s) => ({ ...s, place }) });
  const setMetric = (m: PlaceMetricKey | "none") => void navigate({ search: (s) => ({ ...s, metric: m }), replace: true });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["places", org] });

  if (error) return <p className="p-6 text-sm text-destructive">{error.message}</p>;
  if (!ov) return <div className="p-6 text-sm text-muted-foreground">…</div>;
  const sel = ov.places.find((s) => s.id === placeId);
  // D93: the tree starts at the top places (sites, buildings, outdoor areas); the overview cards are every building
  const roots = childrenOf(ov.places, null);
  // code matches first ("A-2" finds A-2, A-201...), then names; accents and case don't matter
  const fold = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const tq = fold(treeQ.trim());
  const found = !tq
    ? []
    : [...ov.places.filter((p) => p.code && fold(p.code).startsWith(tq)).sort((a, b) => (a.code ?? "").localeCompare(b.code ?? "", undefined, { numeric: true })), ...ov.places.filter((p) => !(p.code && fold(p.code).startsWith(tq)) && (fold(p.name).includes(tq) || (p.code && fold(p.code).includes(tq))))].slice(0, 50);
  const buildings = ov.places.filter((s) => s.kind === "building");

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">{t("apps.places")}</h1>
          <p className="text-sm text-muted-foreground">{t("places.lead")}</p>
        </div>
        <div className="flex gap-2">
          {ov.orgAdmin && (
            <button type="button" onClick={() => setSheet({ access: true })} className="inline-flex items-center gap-1 rounded-md border px-3 py-2 text-sm hover:bg-muted">
              <Settings className="size-4" /> {t("places.access.button")}
            </button>
          )}
          {ov.canCreate && tab === "places" && (
            <button
              type="button"
              onClick={() => setSheet({ create: { kind: "building", parentId: null } })}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
            >
              <Plus className="size-4" /> {t("places.newBuilding")}
            </button>
          )}
          {ov.canCreate && tab === "places" && (
            <button type="button" onClick={() => setSheet({ create: { kind: "site", parentId: null } })} className="inline-flex items-center gap-1 rounded-md border px-3 py-2 text-sm hover:bg-muted">
              <Plus className="size-4" /> {t("places.newSite")}
            </button>
          )}
        </div>
      </header>

      <nav role="tablist" aria-label={t("apps.places")} className="-mx-1 flex gap-1 overflow-x-auto border-b px-1">
        {TABS.map(({ key, icon: I }) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm ${tab === key ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            <I className="size-4" /> {t(`places.tabs.${key}`)}
          </button>
        ))}
      </nav>

      {tab === "schedule" && <ScheduleTab org={org} ov={ov} day={dayDate} setDay={setDay} open={openPlace} />}
      {tab === "software" && <SoftwareSearch org={org} ov={ov} live={live} q={q} setQ={setQ} open={openPlace} />}

      {tab === "places" && (
        <>
          <div role="tablist" aria-label={t("places.metric")} className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
            {PLACE_METRICS.filter((m) => m.key !== "battery").map((m) => (
              <button
                key={m.key}
                role="tab"
                aria-selected={m.key === metricKey}
                onClick={() => setMetric(m.key === metricKey ? "none" : m.key)} // a second click hides it
                className={`shrink-0 rounded-full border px-3 py-1 text-sm ${m.key === metricKey ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`}
              >
                {t(`places.metrics.${m.key}`)}
              </button>
            ))}
            {metricKey !== "none" && (
              <button type="button" onClick={() => setMetric("none")} className="shrink-0 rounded-full px-3 py-1 text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                {t("places.clearMetric")}
              </button>
            )}
          </div>

          <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[var(--tree-w)_1fr]" style={{ "--tree-w": `${treeW}px` } as import("react").CSSProperties}>
            <div className="relative min-w-0">
            <TreeResizer width={treeW} onWidth={setTreeW} />
            <nav aria-label={t("places.tree")} className="rounded-xl border bg-card p-2 shadow-xs lg:max-h-[calc(100vh-14rem)] lg:overflow-y-auto">
              <DropTarget
                rows={false}
                accepts={(d) => canDrop(ov, d, null, "into")}
                onDrop={(d) => dropPlace(org, ov, d, null, "into", qc, setMoveMsg)}
                className={`mb-1 w-full rounded-md px-2 py-1.5 text-left text-sm font-medium ${!sel ? "bg-accent" : "hover:bg-muted"}`}
              >
                <button type="button" onClick={() => go(undefined)} className="w-full text-left">
                  {t("places.allSites")}
                </button>
              </DropTarget>
              {ov.canCreate && ov.places.some((p) => p.code) && ov.places.some((p) => !p.code) && (
                <p className="mb-1 px-2 text-[11px] text-muted-foreground" title={t("places.code")}>{t("places.uncoded", { n: ov.places.filter((p) => !p.code).length })}</p>
              )}
              {/* D105: find a place by code or name -- matches listed flat with their path */}
              <input
                type="search"
                value={treeQ}
                onChange={(e) => setTreeQ(e.target.value)}
                placeholder={t("places.findPlace")}
                aria-label={t("places.findPlace")}
                className="mb-1 h-8 w-full rounded-md border bg-background px-2 text-sm"
              />
              <div className="mb-1 flex items-start gap-1">
              <div className="min-w-0 flex-1">
              {ov.places.some((p) => p.canEdit) && (
                <GroupBar
                  ov={ov}
                  sel={sel}
                  picking={picking}
                  picked={picked}
                  onToggle={() => (setPicking(!picking), setPicked(new Set()))}
                  onClear={() => setPicked(new Set())}
                  onAddInside={(id) => setPicked((cur) => new Set([...cur, ...descendants(ov.places, id).filter((p) => p.canEdit).map((p) => p.id)]))}
                  onEdit={() => setSheet({ group: ov.places.filter((p) => picked.has(p.id)) })}
                />
              )}
              </div>
              <LabelChips value={treeLabel} onChange={setTreeLabel} />
              </div>
              {moveMsg && <p className={`mb-1 rounded px-2 py-1 text-xs ${moveMsg.error ? "bg-destructive/10 text-destructive" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"}`}>{moveMsg.text}</p>}
              {treeQ.trim() ? (
                <ul className="grid gap-0.5">
                  {found.map((p) => (
                    <li key={p.id}>
                      {picking && p.canEdit && <input type="checkbox" checked={picked.has(p.id)} onChange={() => pick(p.id)} aria-label={t("places.group.pick", { name: p.name })} className="float-left mt-2 ml-1 mr-1" />}
                      <button type="button" onClick={() => (go(p.id), setTreeQ(""))} className={`w-full rounded-md px-2 py-1 text-left text-sm ${placeId === p.id ? "bg-accent" : "hover:bg-muted"}`}>
                        <PlaceName p={p} show={treeLabel} />
                        <span className="block truncate text-[11px] text-muted-foreground">{pathTo(ov.places, p.id).slice(0, -1).map((x) => x.name).join(" › ")}</span>
                      </button>
                    </li>
                  ))}
                  {!found.length && <li className="px-2 py-1 text-sm text-muted-foreground">{t("places.noMatch")}</li>}
                </ul>
              ) : roots.length ? (
                <TreeLabel.Provider value={treeLabel}>{roots.map((b) => <TreeNode key={b.id} s={b} ov={ov} live={live} metric={metric} sel={placeId} go={go} depth={0} onDrop={(d, target, w) => dropPlace(org, ov, d, target, w, qc, setMoveMsg)} pick={picking ? { picked, toggle: pick } : undefined} />)}</TreeLabel.Provider>
              ) : (
                <p className="p-2 text-sm text-muted-foreground">{t("places.none")}</p>
              )}
            </nav>
            </div>

            <section className="min-w-0">
              {!sel ? (
                <AllBuildings ov={ov} live={live} buildings={buildings} go={go} />
              ) : (
                <PlaceView
                  org={org}
                  ov={ov}
                  live={live}
                  s={sel}
                  metric={metric}
                  go={go}
                  onEdit={() => setSheet({ edit: sel })}
                  onAdd={(kind) => setSheet({ create: { kind, parentId: sel.id } })}
                  onDevices={() => setSheet({ devices: sel })}
                />
              )}
            </section>
          </div>
        </>
      )}

      {sheet && "access" in sheet && <AccessSheet org={org} ov={ov} onClose={() => setSheet(null)} />}
      {sheet && "group" in sheet && (
        <GroupPlaceSheet
          org={org}
          ov={ov}
          places={sheet.group}
          onClose={() => setSheet(null)}
          onSaved={() => {
            setSheet(null);
            setPicking(false);
            setPicked(new Set());
            refresh();
          }}
        />
      )}
      {sheet && "edit" in sheet && (
        <PlaceSheet
          org={org}
          ov={ov}
          place={sheet.edit}
          onClose={() => setSheet(null)}
          onSaved={(id) => {
            setSheet(null);
            refresh();
            if (!id) go(sheet.edit.parentId ?? undefined);
          }}
        />
      )}
      {sheet && "create" in sheet && (
        <PlaceSheet
          org={org}
          ov={ov}
          create={sheet.create}
          onClose={() => setSheet(null)}
          onSaved={(id) => {
            setSheet(null);
            refresh();
            if (id) go(id);
          }}
        />
      )}
      {sheet && "devices" in sheet && <DevicesSheet org={org} ov={ov} place={sheet.devices} onClose={() => setSheet(null)} />}
    </main>
  );
}

function MetricValue({ m, v, className = "" }: { m: PlaceMetric; v: number | undefined; className?: string }) {
  const b = v === undefined ? null : band(m, v);
  return <span className={`tabular-nums ${b !== null ? TONE_TEXT[b] : ""} ${className}`}>{fmtMetric(m, v, t("places.occupied"), t("places.vacant"))}</span>;
}

// D102/D104: the place tree's drag and drop (components/tree-drag.tsx)
const placeDrag = treeDrag<Place>();
const DropTarget = placeDrag.DropTarget;

// May `d` be dropped there? `into` a place = become its child; `before` / `after` a place = a sibling at that spot
// (reorder, or move to that parent). Who may create places, in places they may edit, kinds as PLACE_PARENT, never into
// itself or its own places. Floors reorder too (D105: the tree follows the saved order, not the level number).
function canDrop(ov: Overview, d: Place, target: Place | null, where: Where): boolean {
  if (!ov.canCreate || (target && d.id === target.id)) return false;
  const parentId = where === "into" ? (target?.id ?? null) : (target?.parentId ?? null);
  const parent = parentId ? ov.places.find((p) => p.id === parentId) : undefined;
  if (parentId && !parent) return false;
  if (where === "into" && d.parentId === parentId) return false;
  const fits = parent ? PLACE_PARENT[d.kind].includes(parent.kind) : PLACE_ROOT.includes(d.kind);
  const mayEdit = parent ? parent.canEdit : true;
  const loops = !!parentId && pathTo(ov.places, parentId).some((p) => p.id === d.id);
  return fits && mayEdit && !loops;
}

async function dropPlace(org: string, ov: Overview, d: Place, target: Place | null, where: Where, qc: ReturnType<typeof useQueryClient>, say: (m: { text: string; error?: boolean }) => void) {
  const parentId = where === "into" ? (target?.id ?? null) : (target?.parentId ?? null);
  const siblings = childrenOf(ov.places, parentId).filter((x) => x.id !== d.id);
  let at = siblings.length;
  if (where !== "into" && target) at = siblings.findIndex((x) => x.id === target.id) + (where === "after" ? 1 : 0);
  const ids = [...siblings.slice(0, at).map((x) => x.id), d.id, ...siblings.slice(at).map((x) => x.id)];
  try {
    if (d.parentId !== parentId) await placesCall(org, "PATCH", `/${d.id}`, { parentId });
    await placesCall(org, "PUT", "/order", { parentId, ids });
    const to = parentId ? ov.places.find((p) => p.id === parentId) : null;
    say({ text: d.parentId === parentId ? t("places.reordered", { name: d.name }) : to ? t("places.movedInto", { name: d.name, to: to.name }) : t("places.movedTop", { name: d.name }) });
  } catch (e) {
    say({ text: (e as Error).message, error: true });
  } finally {
    void qc.invalidateQueries({ queryKey: ["places", org] });
  }
}

type Pick = { picked: Set<string>; toggle: (id: string) => void };

// Every place inside one (not the place itself).
function descendants(places: Place[], id: string): Place[] {
  const kids = childrenOf(places, id);
  return kids.flatMap((k) => [k, ...descendants(places, k.id)]);
}

// D114: Select mode's bar on top of the tree -- how many are ticked, tick everything inside the open place, edit them.
function GroupBar({ ov, sel, picking, picked, onToggle, onClear, onAddInside, onEdit }: { ov: Overview; sel?: Place; picking: boolean; picked: Set<string>; onToggle: () => void; onClear: () => void; onAddInside: (id: string) => void; onEdit: () => void }) {
  if (!picking)
    return (
      <button type="button" onClick={onToggle} className="inline-flex w-full items-center gap-1.5 rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground" title={t("places.group.selectHelp")}>
        <CheckSquare className="size-3.5" /> {t("places.group.select")}
      </button>
    );
  const inside = sel ? descendants(ov.places, sel.id).filter((p) => p.canEdit).length : 0;
  return (
    <div className="mb-1 space-y-1 rounded-md border bg-muted/40 p-1.5 text-xs">
      <div className="flex items-center gap-1">
        <span className="font-medium">{t("places.group.selected", { n: picked.size })}</span>
        <button type="button" disabled={!picked.size} onClick={onEdit} className="ml-auto rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground disabled:opacity-50">
          {t("places.group.edit")}
        </button>
        <button type="button" onClick={onToggle} className="rounded-md px-2 py-1 hover:bg-muted">{t("places.group.done")}</button>
      </div>
      <div className="flex flex-wrap gap-1">
        {sel && inside > 0 && (
          <button type="button" onClick={() => onAddInside(sel.id)} className="rounded-full border px-2 py-0.5 hover:bg-muted">
            {t("places.group.addInside", { n: inside, name: sel.name })}
          </button>
        )}
        {picked.size > 0 && (
          <button type="button" onClick={onClear} className="rounded-full border border-dashed px-2 py-0.5 hover:bg-muted">{t("places.group.clear")}</button>
        )}
      </div>
    </div>
  );
}

function TreeNode({ s, ov, live, metric, sel, go, depth, onDrop, pick }: { s: Place; ov: Overview; live: Live | undefined; metric: PlaceMetric; sel?: string; go: (id: string) => void; depth: number; onDrop: (d: Place, target: Place, w: Where) => void; pick?: Pick }) {
  const labelShow = useContext(TreeLabel);
  const canDrag = ov.canCreate && s.canEdit && !pick;
  const kids = childrenOf(ov.places, s.id);
  const inPath = !!sel && pathTo(ov.places, sel).some((p) => p.id === s.id);
  const [open, setOpen] = useState<boolean | null>(null);
  const isOpen = open ?? (depth === 0 || inPath);
  const Icon = KIND_ICON[s.kind];
  const v = spaceValue(s.id, metric, ov.places, ov.devices, live);
  return (
    <div>
      <DropTarget accepts={(d, w) => canDrop(ov, d, s, w)} onDrop={(d, w) => onDrop(d, s, w)} className={`group flex items-center gap-1 rounded-md pr-2 text-sm ${sel === s.id ? "bg-accent font-medium" : "hover:bg-muted"}`} style={{ paddingLeft: depth * 12 }}>
        <button
          type="button"
          aria-label={isOpen ? t("places.collapse") : t("places.expand")}
          onClick={() => setOpen(!isOpen)}
          className={`flex size-6 shrink-0 items-center justify-center ${kids.length ? "" : "invisible"}`}
        >
          <ChevronRight className={`size-3.5 transition-transform ${isOpen ? "rotate-90" : ""}`} />
        </button>
        {pick && (s.canEdit ? <input type="checkbox" checked={pick.picked.has(s.id)} onChange={() => pick.toggle(s.id)} aria-label={t("places.group.pick", { name: s.name })} className="shrink-0" /> : <span className="w-[13px] shrink-0" />)}
        <button
          type="button"
          onClick={() => go(s.id)}
          {...placeDrag.handle(s, canDrag, s.name)}
          title={canDrag ? t("places.dragToMove") : undefined}
          className={`flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left ${canDrag ? "cursor-grab active:cursor-grabbing" : ""}`}
        >
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          <PlaceName p={s} show={labelShow} />
        </button>
        <MetricValue m={metric} v={v} className="shrink-0 text-xs" />
      </DropTarget>
      {isOpen && kids.map((k) => <TreeNode key={k.id} s={k} ov={ov} live={live} metric={metric} sel={sel} go={go} depth={depth + 1} onDrop={onDrop} pick={pick} />)}
    </div>
  );
}

// D133: only the metrics something here measures, and when it last sent data.
function Kpis({ id, ov, live }: { id: string; ov: Overview; live: Live | undefined }) {
  const now = useNow(30_000);
  const shown = HEADLINE.filter((k) => spaceHas(id, metricOf(k), ov.places, ov.devices, live));
  const last = spaceLastSeen(id, ov.places, ov.devices, live);
  if (!shown.length && last === undefined) return null;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
      {shown.map((k) => {
        const m = metricOf(k);
        return (
          <div key={k} className="rounded-xl border bg-card px-3 py-2 shadow-xs">
            <div className="text-xs text-muted-foreground">{t(`places.metrics.${k}`)}</div>
            <MetricValue m={m} v={spaceValue(id, m, ov.places, ov.devices, live)} className="text-lg font-semibold" />
          </div>
        );
      })}
      <LastData at={last} now={now} className="rounded-xl border bg-card px-3 py-2 shadow-xs" big />
    </div>
  );
}

function LastData({ at, now, className, big }: { at: number | undefined; now: number; className?: string; big?: boolean }) {
  return (
    <div className={className} title={at !== undefined ? fmtDateTime(at) : undefined}>
      <div className="text-xs text-muted-foreground">{t("places.lastData")}</div>
      <div className={big ? "text-lg font-semibold" : "font-medium"}>{at !== undefined ? fmtAgo(now - at) : "—"}</div>
    </div>
  );
}

function AllBuildings({ ov, live, buildings, go }: { ov: Overview; live: Live | undefined; buildings: Place[]; go: (id: string) => void }) {
  const nowMs = useNow(30_000); // D133: "last data" ages without calling Date.now() while rendering
  if (!buildings.length)
    return (
      <div className="rounded-xl border border-dashed bg-card/50 p-8 text-center text-sm text-muted-foreground">
        <Building2 className="mx-auto mb-2 size-8" />
        <p className="font-medium text-foreground">{t("places.emptyTitle")}</p>
        <p className="mx-auto mt-1 max-w-md">{t("places.emptyHelp")}</p>
      </div>
    );
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {buildings.map((b) => {
        const floors = childrenOf(ov.places, b.id).filter((s) => s.kind === "floor");
        const rooms = ov.places.filter((s) => (s.kind === "room" || s.kind === "zone") && pathTo(ov.places, s.id)[0]?.id === b.id);
        const occ = metricOf("occupied");
        const occupied = rooms.filter((r) => (spaceValue(r.id, occ, ov.places, ov.devices, live) ?? 0) > 0).length;
        return (
          <button
            key={b.id}
            type="button"
            onClick={() => go(b.id)}
            className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-left shadow-xs transition-colors hover:border-primary/40 hover:bg-accent/40"
          >
            <div className="flex items-center gap-2">
              <Building2 className="size-5 text-muted-foreground" />
              <PlaceName p={b} className="flex-1 font-semibold" />
              <span className="text-xs text-muted-foreground">
                {t("places.floorsRooms", {
                  f: floors.length,
                  r: rooms.length,
                })}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-sm">
              {(["temperature", "co2", "people", "power"] as const)
                .filter((k) => spaceHas(b.id, metricOf(k), ov.places, ov.devices, live))
                .slice(0, 2)
                .map((k) => (
                  <div key={k}>
                    <div className="text-xs text-muted-foreground">{t(`places.metrics.${k}`)}</div>
                    <MetricValue m={metricOf(k)} v={spaceValue(b.id, metricOf(k), ov.places, ov.devices, live)} className="font-medium" />
                  </div>
                ))}
              <LastData at={spaceLastSeen(b.id, ov.places, ov.devices, live)} now={nowMs} />
            </div>
            {rooms.length > 0 && (
              <div>
                <div className="mb-1 flex justify-between text-xs text-muted-foreground">
                  <span>{t("places.roomsOccupied")}</span>
                  <span className="tabular-nums">
                    {occupied}/{rooms.length}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full bg-sky-500" style={{ width: `${(occupied / rooms.length) * 100}%` }} />
                </div>
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
}

function PlaceView({
  org,
  ov,
  live,
  s,
  metric,
  go,
  onEdit,
  onAdd,
  onDevices,
}: {
  org: string;
  ov: Overview;
  live: Live | undefined;
  s: Place;
  metric: PlaceMetric;
  go: (id?: string) => void;
  onEdit: () => void;
  onAdd: (k: PlaceKind) => void;
  onDevices: () => void;
}) {
  const nowMs = useNow(30_000); // D133: "last data" ages without calling Date.now() while rendering
  const path = pathTo(ov.places, s.id);
  const kids = childrenOf(ov.places, s.id);
  const own = ov.devices.filter((d) => d.assetId === s.id);
  // The plan to show: this space's own (building/floor), else -- for a room -- its parent floor's.
  const planHost = s.kind === "building" || s.kind === "floor" ? s : path.at(-2);
  const plan = planHost ? ov.plans.find((p) => p.assetId === planHost.id) : undefined;
  const addKinds: PlaceKind[] = ({ site: ["building", "area"], building: ["floor", "room", "zone", "area"], floor: ["room", "zone"], area: ["zone", "area"], room: [], zone: [] } as Record<PlaceKind, PlaceKind[]>)[s.kind];
  const [hours, setHours] = useState(24);
  const isRoom = s.space; // a space (room, zone or outdoor area, D94): agenda and PCs
  const now = useNow();
  const today = startOfDay(new Date(now));
  const { data: agenda } = useQuery({
    ...bookingsQuery(org, today, addDays(today, 7), { space: s.id }),
    enabled: isRoom,
  });
  const { data: pcs } = useQuery({ ...computersQuery(org), enabled: isRoom });
  const facts = useMemo(
    () =>
      [
        s.level !== null && s.kind === "floor" ? t("places.levelN", { n: s.level }) : null,
        s.areaM2 ? `${s.areaM2} m²` : null,
        s.capacity ? t("places.capacityN", { n: s.capacity }) : null,
        s.use ? t(`places.uses.${s.use as "other"}`) : null,
        s.teamId ? ov.teams.find((tm) => tm.id === s.teamId)?.name : null,
      ].filter(Boolean),
    [s, ov.teams],
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <nav className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            {path.slice(0, -1).map((p) => (
              <span key={p.id} className="flex items-center gap-1">
                <button type="button" onClick={() => go(p.id)} className="hover:text-foreground hover:underline">
                  {p.name}
                </button>
                <ChevronRight className="size-3" />
              </span>
            ))}
          </nav>
          <h2 className="min-w-0 text-lg font-semibold"><PlaceName p={s} /></h2>
          <p className="text-xs text-muted-foreground">{[t(`places.kind.${s.kind}`), ...facts].join(" · ")}</p>
        </div>
        {s.canEdit && (
          <div className="flex flex-wrap gap-2">
            {addKinds.map((k) => (
              <button key={k} type="button" onClick={() => onAdd(k)} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-sm hover:bg-muted">
                <Plus className="size-3.5" /> {t(`places.kind.${k}`)}
              </button>
            ))}
            <button type="button" onClick={onDevices} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-sm hover:bg-muted">
              <Cpu className="size-3.5" /> {t("places.devices")}
            </button>
            <button type="button" onClick={onEdit} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-sm hover:bg-muted">
              <Pencil className="size-3.5" /> {t("common.edit")}
            </button>
          </div>
        )}
      </div>

      <Kpis id={s.id} ov={ov} live={live} />

      {/* What's here: equipment, devices and measurement points in this place -- add, remove, uninstall */}
      <div className="rounded-xl border bg-card p-4">
        <WhatsHere hostId={s.id} canEdit={!!s.canEdit} />
      </div>

      {planHost && (plan || planHost.canEdit) && (
        <PlanPanel key={planHost.id} org={org} ov={ov} live={live} host={planHost} plan={plan} metric={metric} selected={s.id === planHost.id ? null : s.id} go={go} />
      )}

      {kids.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">{s.kind === "building" ? t("places.floorsAndPlaces") : t("places.rooms")}</h3>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {kids.map((k) => {
              const Icon = KIND_ICON[k.kind];
              const v = spaceValue(k.id, metric, ov.places, ov.devices, live);
              const people = spaceValue(k.id, metricOf("people"), ov.places, ov.devices, live);
              return (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => go(k.id)}
                  className="flex items-center gap-3 rounded-xl border bg-card p-3 text-left shadow-xs hover:border-primary/40 hover:bg-accent/40"
                >
                  <Icon className="size-5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <PlaceName p={k} className="font-medium" />
                    <span className="block truncate text-xs text-muted-foreground">
                      {k.kind === "floor"
                        ? t("places.roomsN", {
                            n: childrenOf(ov.places, k.id).length,
                          })
                        : k.capacity
                          ? people !== undefined
                            ? t("places.peopleOf", {
                                n: Math.round(people),
                                c: k.capacity,
                              })
                            : t("places.capacityN", { n: k.capacity })
                          : t(`places.kind.${k.kind}`)}
                    </span>
                  </span>
                  <MetricValue m={metric} v={v} className="text-sm font-semibold" />
                </button>
              );
            })}
          </div>
        </div>
      )}

      {isRoom && <RoomComputers org={org} ov={ov} room={s} computers={pcs ?? []} booking={bookingNow(agenda, s.id, now)} live={live} />}
      {isRoom && <RoomAgenda org={org} ov={ov} room={s} list={agenda} />}

      {metric.agg !== "any" && metric.types.length > 0 && <History org={org} place={s.id} metric={metric} hours={hours} setHours={setHours} ov={ov} />}

      <div>
        <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {t("places.devicesHere")} <span className="font-normal normal-case">({own.length})</span>
        </h3>
        {own.length ? (
          <div className="overflow-x-auto rounded-xl border bg-card shadow-xs">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-normal">{t("places.device")}</th>
                  <th className="px-3 py-2 font-normal">{t("places.readings")}</th>
                  <th className="px-3 py-2 font-normal">{t("places.lastSeen")}</th>
                </tr>
              </thead>
              <tbody>
                {own.map((d) => {
                  const l = live?.[d.id];
                  const vals = PLACE_METRICS.map((m) => ({
                    m,
                    v: deviceValue(d, m, live),
                  })).filter((x) => x.v !== undefined);
                  // D133: and every other type it decoded (its last values), by the sensor type's name
                  const covered = new Set(PLACE_METRICS.flatMap((m) => m.types as readonly string[]));
                  const others = deviceOnline(live, d.id) ? Object.entries(l?.values ?? {}).filter(([k]) => !covered.has(k)).sort(([a], [b]) => a.localeCompare(b)) : [];
                  return (
                    <tr key={d.id} className="border-t align-top">
                      <td className="px-3 py-2">
                        <span className="font-medium uppercase">{d.model}</span> <span className="text-muted-foreground">{d.label}</span>{d.via && <span className="block text-xs text-muted-foreground">{t("places.atPoint", { name: d.via })}</span>}
                      </td>
                      <td className="px-3 py-2">
                        {vals.length || others.length ? (
                          <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                            {vals.map(({ m, v }) => (
                              <span key={m.key} className="whitespace-nowrap">
                                <span className="text-muted-foreground">{t(`places.metrics.${m.key}`)}</span> <MetricValue m={m} v={v} />
                              </span>
                            ))}
                            {others.map(([k, v]) => (
                              <span key={k} className="whitespace-nowrap">
                                <span className="text-muted-foreground">{sensorTypeLabel(k)}</span> <span className="tabular-nums">{fmtNumber(v, { maximumFractionDigits: Math.abs(v) >= 100 ? 1 : 2 })}</span>
                              </span>
                            ))}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">{t("places.noRecent")}</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground" title={l ? fmtDateTime(l.lastSeen) : undefined}>{l ? fmtAgo(nowMs - l.lastSeen) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">{s.canEdit ? t("places.noDevicesHereEdit") : t("places.noDevicesHere")}</p>
        )}
      </div>
    </div>
  );
}
