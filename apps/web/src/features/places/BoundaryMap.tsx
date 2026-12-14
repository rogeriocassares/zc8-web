// D94: draw a place's outline (a site, a building, an outdoor area: a soccer field, a crop field, a parking lot) on the
// satellite map. Stored as a GeoJSON Polygon ([lng, lat]); maps draw it and src/places/locate.ts (apps/api) tells which
// area a vehicle is in.
// D105 editing: click the map to add a corner; drag a corner to move it, drag a midpoint to add one; click a corner to
// select it (ring), then "Delete corner" / Delete key / right-click to remove it. Every change can be undone and redone
// (buttons, Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z), so "Clear" needs no confirmation. "Fit" zooms to the outline.
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { APIProvider, Map, useMap, useMapsLibrary } from "@vis.gl/react-google-maps";
import { Eraser, Maximize2, Redo2, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { runtimeConfigQuery } from "@/lib/config";
import type { GeoPolygon } from "@/lib/places";
import { fmtNumber, t } from "@/i18n";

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

type PolyEvent = { vertex?: number; latLng?: unknown };

// The editable polygon. It owns its path while mounted; undo / redo / delete / clear remount it (key) with the new path.
function Editor({ path, onEdit, selected, onSelect, onDeleteVertex, fitTick }: { path: LatLng[]; onEdit: (p: LatLng[]) => void; selected: number | null; onSelect: (i: number | null) => void; onDeleteVertex: (i: number) => void; fitTick: number }) {
  const map = useMap();
  const maps = useMapsLibrary("maps");
  const core = useMapsLibrary("core");
  const cb = useRef({ onEdit, onSelect, onDeleteVertex });
  useEffect(() => {
    cb.current = { onEdit, onSelect, onDeleteVertex };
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
        if (e.latLng) p.getPath().push(e.latLng);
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
    if (!fitTick || !map || !core || path.length < 2) return;
    const b = new core.LatLngBounds();
    path.forEach((x) => b.extend(x));
    map.fitBounds(b, 40);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitTick]);
  return null;
}

export function BoundaryMap({ org, value, center, onChange }: { org: string; value: GeoPolygon | null; center: LatLng | null; onChange: (b: GeoPolygon | null) => void }) {
  const config = useQuery(runtimeConfigQuery(org));
  const [path, setPathState] = useState<LatLng[]>(() => toPath(value));
  const [past, setPast] = useState<LatLng[][]>([]);
  const [future, setFuture] = useState<LatLng[][]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [gen, setGen] = useState(0); // remounts the editor with a path set from outside (undo, redo, delete, clear)
  const [fitTick, setFitTick] = useState(0);

  // a change: remember the previous outline for Undo, forget Redo
  const commit = (next: LatLng[], remount: boolean) => {
    setPast((h) => [...h.slice(-99), path]);
    setFuture([]);
    setPathState(next);
    onChange(toPolygon(next));
    if (remount) setGen((g) => g + 1);
  };
  const undo = () => {
    const prev = past.at(-1);
    if (!prev) return;
    setPast(past.slice(0, -1));
    setFuture([path, ...future]);
    setPathState(prev);
    onChange(toPolygon(prev));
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
  // no outline and no place position: the whole world, the user zooms to the place
  const start = path[0] ?? center ?? { lat: 0, lng: 0 };
  const area = ringAreaM2(path);
  return (
    <div ref={box} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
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
      <div className="h-80 overflow-hidden rounded-md border">
        <APIProvider apiKey={key}>
          <Map defaultCenter={start} defaultZoom={path.length || center ? 18 : 2} mapTypeId="satellite" disableDefaultUI zoomControl gestureHandling="greedy" clickableIcons={false} style={{ width: "100%", height: "100%" }}>
            <Editor key={gen} path={path} onEdit={(p) => commit(p, false)} selected={selected} onSelect={setSelected} onDeleteVertex={deleteVertex} fitTick={fitTick} />
          </Map>
        </APIProvider>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {path.length < 3 ? t("places.outline.help") : t("places.outline.points", { n: path.length, area: fmtNumber(Math.round(area)) })}
        {selected !== null && ` · ${t("places.outline.selected", { n: selected + 1 })}`}
      </p>
    </div>
  );
}
