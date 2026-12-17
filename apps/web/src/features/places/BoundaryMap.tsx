// D94: draw a place's outline (a site, a building, an outdoor area: a soccer field, a crop field, a parking lot) on the
// satellite map. Stored as a GeoJSON Polygon ([lng, lat]); maps draw it and src/places/locate.ts (apps/api) tells which
// area a vehicle is in.
// D105 editing: click the map to add a corner; drag a corner to move it, drag a midpoint to add one; click a corner to
// select it (ring), then "Delete corner" / Delete key / right-click to remove it. Every change can be undone and redone
// (buttons, Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z), so "Clear" needs no confirmation. "Fit" zooms to the outline.
// The place's pin (its coordinates) is set here too: Pin mode = a click puts the pin, drag it to move it. Until it is
// placed by hand the pin follows the middle of the outline (a place with only an outline gets its pin there).
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { APIProvider, Map, useMap, useMapsLibrary } from "@vis.gl/react-google-maps";
import { Eraser, MapPin, Maximize2, PenLine, Redo2, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { runtimeConfigQuery } from "@/lib/config";
import type { GeoPolygon } from "@/lib/places";
import { fmtNumber, t } from "@/i18n";
import { PLACE_ZOOM, useCurrentLocation } from "@/lib/geolocation";
import { MyLocation } from "@/components/MyLocation";
import { AddressSearch } from "@/components/AddressSearch";

type LatLng = { lat: number; lng: number };

const toPath = (b: GeoPolygon | null): LatLng[] => (b ? b.coordinates[0]!.slice(0, -1).map(([lng, lat]) => ({ lat, lng })) : []);
const toPolygon = (path: LatLng[]): GeoPolygon | null =>
  path.length < 3 ? null : { type: "Polygon", coordinates: [[...path.map((p) => [p.lng, p.lat] as [number, number]), [path[0]!.lng, path[0]!.lat]]] };

// Area of a closed ring in m2 (spherical excess approximation, good enough for a field or a block).
function ringAreaM2(path: LatLng[]) {
  if (path.length < 3) return 0;
  const R = 6378137;
  const rad = (d: number) => (d * Math.PI) / 180;
  let s = 0;
  for (let i = 0; i < path.length; i++) {
    const a = path[i]!,
      b = path[(i + 1) % path.length]!;
    s += rad(b.lng - a.lng) * (2 + Math.sin(rad(a.lat)) + Math.sin(rad(b.lat)));
  }
  return Math.abs((s * R * R) / 2);
}

// The middle of an outline: its centroid when that falls inside (most buildings), else the corners' average.
function outlineCenter(path: LatLng[]): LatLng | null {
  if (!path.length) return null;
  if (path.length < 3) return { lat: path.reduce((s, p) => s + p.lat, 0) / path.length, lng: path.reduce((s, p) => s + p.lng, 0) / path.length };
  let a = 0,
    cx = 0,
    cy = 0;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const p0 = path[j]!,
      p1 = path[i]!;
    const f = p0.lng * p1.lat - p1.lng * p0.lat;
    a += f;
    cx += (p0.lng + p1.lng) * f;
    cy += (p0.lat + p1.lat) * f;
  }
  const avg = { lat: path.reduce((s, p) => s + p.lat, 0) / path.length, lng: path.reduce((s, p) => s + p.lng, 0) / path.length };
  if (a === 0) return avg;
  const c = { lat: cy / (3 * a), lng: cx / (3 * a) };
  return inside(c, path) ? c : avg;
}
function inside(p: LatLng, path: LatLng[]) {
  let r = false;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const a = path[i]!,
      b = path[j]!;
    if (a.lat > p.lat !== b.lat > p.lat && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) r = !r;
  }
  return r;
}

type MapClick = { latLng: { lat(): number; lng(): number } | null };

// The place's pin: draggable; in Pin mode a click on the map moves it.
function Pin({ at, active, onMove }: { at: LatLng | null; active: boolean; onMove: (p: LatLng) => void }) {
  const map = useMap();
  const marker = useMapsLibrary("marker");
  const cb = useRef({ onMove, active });
  useEffect(() => {
    cb.current = { onMove, active };
  });
  const m = useRef<{ setPosition(p: LatLng | null): void; setVisible(v: boolean): void } | null>(null);
  useEffect(() => {
    if (!map || !marker) return;
    const mk = new marker.Marker({ map, draggable: true, title: t("places.outline.pinTitle") });
    m.current = mk;
    const ls = [
      mk.addListener("dragend", (e: MapClick) => e.latLng && cb.current.onMove({ lat: e.latLng.lat(), lng: e.latLng.lng() })),
      map.addListener("click", (e: MapClick) => cb.current.active && e.latLng && cb.current.onMove({ lat: e.latLng.lat(), lng: e.latLng.lng() })),
    ];
    return () => {
      ls.forEach((l) => l.remove());
      mk.setMap(null);
      m.current = null;
    };
  }, [map, marker]);
  useEffect(() => {
    m.current?.setPosition(at);
    m.current?.setVisible(!!at);
  });
  return null;
}

type PolyEvent = { vertex?: number; latLng?: unknown };

// The editable polygon. It owns its path while mounted; undo / redo / delete / clear remount it (key) with the new path.
function Editor({ path, fitTo, onEdit, selected, onSelect, onDeleteVertex, fitTick, adding }: { path: LatLng[]; fitTo?: LatLng[]; onEdit: (p: LatLng[]) => void; selected: number | null; onSelect: (i: number | null) => void; onDeleteVertex: (i: number) => void; fitTick: number; adding: boolean }) {
  const map = useMap();
  const maps = useMapsLibrary("maps");
  const core = useMapsLibrary("core");
  const cb = useRef({ onEdit, onSelect, onDeleteVertex, adding });
  useEffect(() => {
    cb.current = { onEdit, onSelect, onDeleteVertex, adding };
  });

  useEffect(() => {
    if (!map || !maps) return;
    const p = new maps.Polygon({ map, editable: true, strokeColor: "#f59e0b", strokeWeight: 2, fillColor: "#f59e0b", fillOpacity: 0.2 });
    // setPath, not `paths`: with no corners yet `paths: []` leaves the polygon without a path (getPath() undefined)
    p.setPath(path);
    const read = () => cb.current.onEdit(p.getPath().getArray().map((x: { lat(): number; lng(): number }) => ({ lat: x.lat(), lng: x.lng() })));
    const ls = [
      p.getPath().addListener("set_at", read),
      p.getPath().addListener("insert_at", read),
      p.getPath().addListener("remove_at", read),
      p.addListener("click", (e: PolyEvent) => cb.current.onSelect(typeof e.vertex === "number" ? e.vertex : null)),
      p.addListener("contextmenu", (e: PolyEvent) => typeof e.vertex === "number" && cb.current.onDeleteVertex(e.vertex)),
      map.addListener("click", (e: { latLng: Parameters<ReturnType<typeof p.getPath>["push"]>[0] | null }) => {
        cb.current.onSelect(null);
        if (e.latLng && cb.current.adding) p.getPath().push(e.latLng);
      }),
    ];
    return () => {
      ls.forEach((l) => l.remove());
      p.setMap(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, maps]);

  // the selected corner: a ring around it
  useEffect(() => {
    if (!map || !maps || selected === null || !path[selected]) return;
    const ring = new maps.Circle({ map, center: path[selected], radius: 1.6, strokeColor: "#dc2626", strokeWeight: 3, fillOpacity: 0, clickable: false });
    return () => ring.setMap(null);
  }, [map, maps, selected, path]);

  // "Fit": zoom to the outline
  useEffect(() => {
    const pts = path.length >= 2 ? path : (fitTo ?? []);
    if (!fitTick || !map || !core || pts.length < 2) return;
    const b = new core.LatLngBounds();
    pts.forEach((x) => b.extend(x));
    map.fitBounds(b, 40);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitTick, map, core]);
  return null;
}

// The place it is in (a site, a building): its outline drawn dashed for reference, not editable, not clickable.
function Reference({ path }: { path: LatLng[] }) {
  const map = useMap();
  const maps = useMapsLibrary("maps");
  const key = JSON.stringify(path); // a new array every render: redraw only when the outline changes
  useEffect(() => {
    if (!map || !maps || path.length < 3) return;
    const p = new maps.Polygon({ map, paths: path, strokeColor: "#e2e8f0", strokeOpacity: 0.9, strokeWeight: 1.5, fillColor: "#e2e8f0", fillOpacity: 0.06, clickable: false, zIndex: 0 });
    return () => p.setMap(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, maps, key]);
  return null;
}

// A typed position (the place's coordinates) moves the map there while nothing is drawn yet.
function FollowCenter({ to, empty }: { to: LatLng | null; empty: boolean }) {
  const map = useMap();
  const key = to ? `${to.lat},${to.lng}` : "";
  useEffect(() => {
    if (map && to && empty) {
      map.setCenter(to);
      map.setZoom(PLACE_ZOOM);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, key]);
  return null;
}

// center = the place's pin (its coordinates); onPin moves it (null = none).
// within = the place it is in (nearest one with an outline or a pin): a new place's map opens there, its outline shown.
export function BoundaryMap({ org, value, center, onChange, onPin, onLocate, within }: { org: string; value: GeoPolygon | null; center: LatLng | null; onChange: (b: GeoPolygon | null) => void; onPin?: (p: LatLng | null) => void; onLocate?: (p: LatLng) => void; within?: { boundary: GeoPolygon | null; pin: LatLng | null } | null }) {
  const config = useQuery(runtimeConfigQuery(org));
  const [path, setPathState] = useState<LatLng[]>(() => toPath(value));
  // nothing to show yet (a new place): open where the person is, close in
  const ref = toPath(within?.boundary ?? null);
  const refAt = outlineCenter(ref) ?? within?.pin ?? null;
  const geo = useCurrentLocation(!value && !center && !refAt);
  const [past, setPast] = useState<LatLng[][]>([]);
  const [future, setFuture] = useState<LatLng[][]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [gen, setGen] = useState(0); // remounts the editor with a path set from outside (undo, redo, delete, clear)
  // an outline opens fitted to it (not at its first corner)
  const [fitTick, setFitTick] = useState(() => (toPath(value).length >= 2 || ref.length >= 3 ? 1 : 0));
  const [mode, setMode] = useState<"pin" | "outline">(() => (value ? "outline" : "pin"));
  // the pin follows the outline's middle until it is put somewhere by hand (or when it is already there / absent)
  const near = (a: LatLng | null, b: LatLng | null) => !!a && !!b && Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6;
  const [pinAuto, setPinAuto] = useState(() => !center || near(center, outlineCenter(toPath(value))));
  const follow = (next: LatLng[]) => {
    if (pinAuto && onPin && next.length >= 3) onPin(outlineCenter(next));
  };
  // a place with an outline and no pin: its pin goes to the middle (saved with the form)
  useEffect(() => {
    if (!center && path.length >= 3) onPin?.(outlineCenter(path));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const movePin = (p: LatLng | null) => {
    setPinAuto(!p);
    onPin?.(p ?? (path.length >= 3 ? outlineCenter(path) : null));
    if (!p && path.length >= 3) setPinAuto(true);
  };

  // a change: remember the previous outline for Undo, forget Redo
  const commit = (next: LatLng[], remount: boolean) => {
    setPast((h) => [...h.slice(-99), path]);
    setFuture([]);
    setPathState(next);
    onChange(toPolygon(next));
    follow(next);
    if (remount) setGen((g) => g + 1);
  };
  const undo = () => {
    const prev = past.at(-1);
    if (!prev) return;
    setPast(past.slice(0, -1));
    setFuture([path, ...future]);
    setPathState(prev);
    onChange(toPolygon(prev));
    follow(prev);
    setSelected(null);
    setGen((g) => g + 1);
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setFuture(future.slice(1));
    setPast([...past, path]);
    setPathState(next);
    onChange(toPolygon(next));
    follow(next);
    setSelected(null);
    setGen((g) => g + 1);
  };
  const deleteVertex = (i: number) => {
    if (!path[i]) return;
    commit(path.filter((_, j) => j !== i), true);
    setSelected(null);
  };
  const clear = () => {
    if (!path.length) return;
    commit([], true);
    setSelected(null);
  };

  // keyboard, while the pointer is over the drawing (not while typing in the form)
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (!hover) return;
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && k === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((k === "delete" || k === "backspace") && selected !== null) {
        e.preventDefault();
        deleteVertex(selected);
      } else if (k === "escape") setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const key = config.data?.googleMapsApiKey;
  if (!key) return <p className="text-xs text-muted-foreground">{t("places.outline.noKey")}</p>;
  // no outline and no place position: where the person is (asked once), else the whole world
  const start = outlineCenter(path) ?? center ?? refAt ?? geo.pos ?? { lat: 0, lng: 0 };
  const startZoom = path.length ? 18 : center || refAt || geo.pos ? PLACE_ZOOM : 2;
  const area = ringAreaM2(path);
  return (
    <div ref={box} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {onPin && (
        <div role="radiogroup" aria-label={t("places.outline.mode")} className="mb-1.5 inline-flex rounded-md border p-0.5 text-xs">
          {(["pin", "outline"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={mode === k}
              onClick={() => (setMode(k), setSelected(null))}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 ${mode === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}
            >
              {k === "pin" ? <MapPin className="size-3.5" /> : <PenLine className="size-3.5" />} {t(`places.outline.${k}Mode`)}
            </button>
          ))}
        </div>
      )}
      {mode === "pin" && onPin ? (
        <div className="flex flex-wrap items-center gap-1 pb-1.5">
          <Button type="button" size="xs" variant="outline" disabled={!center || (pinAuto && path.length >= 3)} onClick={() => movePin(null)}>
            <Eraser /> {path.length >= 3 ? t("places.outline.pinToMiddle") : t("places.outline.pinClear")}
          </Button>
        </div>
      ) : (
      <div className="flex flex-wrap items-center gap-1 pb-1.5">
        <Button type="button" size="xs" variant="outline" disabled={!past.length} onClick={undo} title={t("places.outline.undoKey")}>
          <Undo2 /> {t("places.outline.undo")}
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={!future.length} onClick={redo} title={t("places.outline.redoKey")}>
          <Redo2 /> {t("places.outline.redo")}
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={selected === null} onClick={() => selected !== null && deleteVertex(selected)} title={t("places.outline.deleteKey")}>
          <Trash2 /> {t("places.outline.deleteCorner")}
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={!path.length} onClick={clear}>
          <Eraser /> {t("places.outline.clear")}
        </Button>
        <span className="flex-1" />
        <Button type="button" size="xs" variant="ghost" disabled={path.length < 2} onClick={() => setFitTick((n) => n + 1)}>
          <Maximize2 /> {t("places.outline.fit")}
        </Button>
      </div>
      )}
      <div className="relative h-80 overflow-hidden rounded-md border">
        <APIProvider apiKey={key}>
          <Map defaultCenter={start} defaultZoom={startZoom} mapTypeId="satellite" disableDefaultUI zoomControl gestureHandling="greedy" clickableIcons={false} style={{ width: "100%", height: "100%" }}>
            <MyLocation follow={!path.length && !center && !refAt ? geo.pos : null} onLocated={onLocate} />
            <Reference path={ref} />
            {/* an address: go there; in Pin mode the pin goes there too */}
            <AddressSearch onFound={mode === "pin" && onPin ? (p) => movePin(p) : undefined} />
            <FollowCenter to={center} empty={!path.length} />
            <Editor key={gen} path={path.length ? path : []} fitTo={path.length >= 2 ? undefined : ref} onEdit={(p) => commit(p, false)} selected={selected} onSelect={setSelected} onDeleteVertex={deleteVertex} fitTick={fitTick} adding={mode === "outline" || !onPin} />
            {onPin && <Pin at={center} active={mode === "pin"} onMove={movePin} />}
          </Map>
        </APIProvider>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {mode === "pin" && onPin
          ? t(pinAuto && path.length >= 3 ? "places.outline.pinFollows" : "places.outline.pinHelp")
          : path.length < 3
            ? t("places.outline.help")
            : t("places.outline.points", { n: path.length, area: fmtNumber(Math.round(area)) })}
        {selected !== null && ` · ${t("places.outline.selected", { n: selected + 1 })}`}
      </p>
    </div>
  );
}
