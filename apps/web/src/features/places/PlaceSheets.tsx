import { useState } from "react";
import { FLOOR_CODE_FORMATS, ROOM_CODE_FORMATS, PLACE_NUMBERING_DEFAULT, formatPlaceCode, formattedCode, type PlaceNumbering } from "@zc8/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { installDevice } from "@/features/registry/install";
import { Search, Trash2 } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { PLACE_PARENT, PLACE_ROOT, placeLabel, suggestPlaceCode, codeFromName, placesCall, BOOKING_MODES, candidatesQuery, isSpaceKind, MAPPED_PLACE_KINDS, SPACE_USES, type BookingMode, type GeoPolygon, type Overview, type Place, type PlaceKind } from "@/lib/places";
import { BoundaryMap } from "./BoundaryMap";
import { t } from "@/i18n";

const input = "h-9 w-full rounded-md border bg-background px-3 text-sm";
const label = "mb-1 block text-xs font-medium text-muted-foreground";
const PARENT = PLACE_PARENT;
const ROOT = PLACE_ROOT;
const HAS_COORDS = MAPPED_PLACE_KINDS;

// Create (kind + parent given) or edit (place given) any place. Rooms, zones and areas are spaces (use, capacity,
// booking); sites, buildings and areas have a position and an outline on the map (D94).
// The place a place is in, for its map: the nearest one up the tree with an outline or a pin.
function placeWithin(places: Place[], parentId: string | null) {
  for (let id = parentId, i = 0; id && i < 10; i++) {
    const up = places.find((p) => p.id === id);
    if (!up) break;
    if (up.boundary || up.coords) return { boundary: up.boundary ?? null, pin: up.coords ? { lat: up.coords.latitude, lng: up.coords.longitude } : null };
    id = up.parentId;
  }
  return null;
}

export function PlaceSheet({
  org,
  ov,
  place,
  create,
  onClose,
  onSaved,
}: {
  org: string;
  ov: Overview;
  place?: Place;
  create?: { kind: PlaceKind; parentId: string | null };
  onClose: () => void;
  onSaved: (id?: string) => void;
}) {
  const kind = place?.kind ?? create!.kind;
  const isSpace = isSpaceKind(kind);
  const [boundary, setBoundary] = useState<GeoPolygon | null | undefined>(undefined); // undefined = unchanged
  const [f, setF] = useState({
    name: place?.name ?? "",
    code: place?.code ?? "",
    parentId: place?.parentId ?? create?.parentId ?? null,
    teamId: place?.teamId ?? (create?.parentId ? undefined : ov.orgAdmin ? null : (ov.leadTeams[0] ?? null)),
    level: place?.level?.toString() ?? "",
    number: place?.number ?? "",
    numbering: (place?.numbering ?? null) as PlaceNumbering | null,
    areaM2: place?.areaM2?.toString() ?? "",
    capacity: place?.capacity?.toString() ?? "",
    use: place?.use ?? "",
    booking: (place?.booking ?? "off") as BookingMode,
    lat: place?.coords?.latitude.toString() ?? "",
    lng: place?.coords?.longitude.toString() ?? "",
  });
  const parents = ov.places.filter((s) => PARENT[kind].includes(s.kind) && s.id !== place?.id);
  // D125: the code is formatted from the floor's level / the room's number and the building's numbering; else (D103) it
  // follows a code written in the name ("Bloco W" -> W); else a new place's is suggested from its parent -- all until the
  // user types one. Editing: a code that is what the format (or the name) gave keeps following; one typed by hand stays.
  const formatted = formattedCode(ov.places, place?.id ?? "", {
    kind,
    parentId: f.parentId,
    level: kind === "floor" && f.level.trim() !== "" ? Number(f.level) : null,
    number: f.number,
    numbering: f.numbering,
  });
  const [codeTyped, setCodeTyped] = useState(!!place?.code && place.code !== codeFromName(place.name) && place.code !== formattedCode(ov.places, place.id));
  const suggested = suggestPlaceCode(ov.places, kind, f.parentId, kind === "floor" && f.level.trim() !== "" ? Number(f.level) : null);
  const fromName = codeFromName(f.name);
  // A building's (or site's) next letter is only a guess: shown as a hint, never filled in. Floors, rooms, zones and areas
  // follow their parent's code, so theirs is filled in until the user types.
  const guessOnly = kind === "building" || kind === "site";
  // the old next-free suggestion only where no format applies (a zone or area without a number); floors and rooms follow
  // the building's numbering, "No code" included
  const fallback = kind === "zone" || kind === "area" ? suggested : "";
  const code = codeTyped ? f.code : (formatted ?? fromName ?? (place?.code || (guessOnly ? f.code : fallback)));
  // what this building's numbering makes, as an example (its own code, floor 3, room 308 / unit 08)
  const example = (n: PlaceNumbering) => {
    const b = code.trim() || null;
    return { floor: formatPlaceCode(n, "floor", { building: b, level: 3, number: null }), room: formatPlaceCode(n, "room", { building: b, level: 3, number: n.room === "floorUnit" ? "08" : "308" }) };
  };
  const within = placeWithin(ov.places, f.parentId);
  const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));
  const save = useMutation({
    mutationFn: async () => {
      const lat = num(f.lat),
        lng = num(f.lng);
      const body: Record<string, unknown> = {
        name: f.name,
        code: code.trim() || null,
        level: kind === "floor" ? num(f.level) : undefined,
        number: isSpace ? f.number.trim() || null : undefined,
        numbering: guessOnly ? f.numbering : undefined,
        areaM2: num(f.areaM2),
        capacity: isSpace ? num(f.capacity) : undefined,
        use: isSpace ? f.use || null : undefined,
        // Who may book it (D42); only on edit -- a new room starts "off" until someone opens it.
        booking: place && isSpace ? f.booking : undefined,
        coords: HAS_COORDS.includes(kind) ? (lat !== null && lng !== null ? { latitude: lat, longitude: lng } : null) : undefined,
        boundary: HAS_COORDS.includes(kind) ? boundary : undefined,
      };
      if (PARENT[kind].length) body.parentId = f.parentId;
      if (f.teamId !== undefined) body.teamId = f.teamId;
      if (place) {
        await placesCall(org, "PATCH", `/${place.id}`, body);
        return place.id;
      }
      return (await placesCall<{ id: string }>(org, "POST", "", { kind, ...body })).id;
    },
    onSuccess: (id) => onSaved(id),
  });
  const del = useMutation({
    mutationFn: () => placesCall(org, "DELETE", `/${place!.id}`),
    onSuccess: () => onSaved(undefined),
  });
  const teamChoices = ov.orgAdmin ? ov.teams : ov.teams.filter((tm) => ov.leadTeams.includes(tm.id));

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{place ? t("places.editPlace", { kind: t(`places.kind.${kind}`) }) : t("places.newPlace", { kind: t(`places.kind.${kind}`) })}</SheetTitle>
          <SheetDescription>{t(`places.kindHelp.${kind}`)}</SheetDescription>
        </SheetHeader>
        <form
          className="flex flex-col gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <label>
            <span className={label}>{t("places.name")}</span>
            <input required autoFocus maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={input} />
          </label>
          <label>
            <span className={label}>{t("places.code")}</span>
            <input
              maxLength={40}
              value={code}
              placeholder={guessOnly && suggested ? suggested : t("places.codePlaceholder")}
              onChange={(e) => {
                setCodeTyped(true);
                setF({ ...f, code: e.target.value.toUpperCase() });
              }}
              className={`${input} font-mono uppercase`}
            />
            <span className="mt-1 block text-xs text-muted-foreground">{!codeTyped && formatted ? t("places.codeFormatted") : !codeTyped && fromName ? t("places.codeFromName") : codeTyped || guessOnly || !suggested || place?.code ? t("places.codeHelp") : t("places.codeSuggested")}</span>
          </label>
          {isSpace && (
            <label>
              <span className={label}>{t("places.number.label")}</span>
              <input maxLength={20} value={f.number} onChange={(e) => setF({ ...f, number: e.target.value.toUpperCase() })} placeholder={t("places.number.placeholder")} className={`${input} font-mono uppercase`} />
              <span className="mt-1 block text-xs text-muted-foreground">{t("places.number.help")}</span>
            </label>
          )}
          {guessOnly && (
            <fieldset className="rounded-md border p-3">
              <legend className="px-1 text-sm font-medium">{t("places.numbering.title")}</legend>
              <div className="grid grid-cols-2 gap-3">
                <label>
                  <span className={label}>{t("places.numbering.floors")}</span>
                  <select value={(f.numbering ?? PLACE_NUMBERING_DEFAULT).floor} onChange={(e) => setF({ ...f, numbering: { ...(f.numbering ?? PLACE_NUMBERING_DEFAULT), floor: e.target.value as PlaceNumbering["floor"] } })} className={input}>
                    {FLOOR_CODE_FORMATS.map((k) => (
                      <option key={k} value={k}>
                        {t(`places.numbering.floor.${k}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className={label}>{t("places.numbering.rooms")}</span>
                  <select value={(f.numbering ?? PLACE_NUMBERING_DEFAULT).room} onChange={(e) => setF({ ...f, numbering: { ...(f.numbering ?? PLACE_NUMBERING_DEFAULT), room: e.target.value as PlaceNumbering["room"] } })} className={input}>
                    {ROOM_CODE_FORMATS.map((k) => (
                      <option key={k} value={k}>
                        {t(`places.numbering.room.${k}`)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {(() => {
                const ex = example(f.numbering ?? PLACE_NUMBERING_DEFAULT);
                return (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {t("places.numbering.example", { floor: ex.floor ?? "—", room: ex.room ?? "—" })}
                  </p>
                );
              })()}
              <p className="mt-1 text-xs text-muted-foreground">{t("places.numbering.help")}</p>
            </fieldset>
          )}
          {PARENT[kind].length > 0 && (
            <label>
              <span className={label}>{t("places.inside")}</span>
              <select required={!ROOT.includes(kind)} value={f.parentId ?? ""} onChange={(e) => setF({ ...f, parentId: e.target.value || null })} className={input}>
                <option value="" disabled={!ROOT.includes(kind)}>
                  {ROOT.includes(kind) ? t("places.atTop") : "—"}
                </option>
                {parents.map((p) => (
                  <option key={p.id} value={p.id}>
                    {t(`places.kind.${p.kind}`)}: {placeLabel(p)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            <span className={label}>{t("places.team")}</span>
            <select
              value={f.teamId === undefined ? "_inherit" : (f.teamId ?? "")}
              onChange={(e) =>
                setF({
                  ...f,
                  teamId: e.target.value === "_inherit" ? undefined : e.target.value || null,
                })
              }
              className={input}
            >
              {!place && kind !== "building" && <option value="_inherit">{t("places.teamInherit")}</option>}
              {ov.orgAdmin && <option value="">{t("places.teamOrg")}</option>}
              {teamChoices.map((tm) => (
                <option key={tm.id} value={tm.id}>
                  {tm.name}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs text-muted-foreground">{t("places.teamHelp")}</span>
          </label>
          <div className="grid grid-cols-2 gap-3">
            {kind === "floor" && (
              <label>
                <span className={label}>{t("places.level")}</span>
                <input type="number" step={1} value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })} className={input} />
              </label>
            )}
            <label>
              <span className={label}>{t("places.area")}</span>
              <input inputMode="decimal" value={f.areaM2} onChange={(e) => setF({ ...f, areaM2: e.target.value })} className={input} />
            </label>
            {isSpace && (
              <label>
                <span className={label}>{t("places.capacity")}</span>
                <input type="number" min={0} value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} className={input} />
              </label>
            )}
          </div>
          {isSpace && (
            <label>
              <span className={label}>{t("places.use")}</span>
              <select value={f.use} onChange={(e) => setF({ ...f, use: e.target.value })} className={input}>
                <option value="">—</option>
                {SPACE_USES.map((u) => (
                  <option key={u} value={u}>
                    {t(`places.uses.${u}`)}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-xs text-muted-foreground">{t("places.spaceHelp")}</span>
            </label>
          )}
          {place && isSpace && (
            <label>
              <span className={label}>{t("places.sched.mode")}</span>
              <select value={f.booking} onChange={(e) => setF({ ...f, booking: e.target.value as BookingMode })} className={input}>
                {BOOKING_MODES.map((m) => (
                  <option key={m} value={m}>
                    {t(`places.sched.modes.${m}`)}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-xs text-muted-foreground">{t(`places.sched.modeHelp.${f.booking}`)}</span>
            </label>
          )}
          {HAS_COORDS.includes(kind) && (
            <div>
              <span className={label}>{t("places.coords")}</span>
              <div className="grid grid-cols-2 gap-3">
                <input placeholder={t("places.lat")} inputMode="decimal" value={f.lat} onChange={(e) => setF({ ...f, lat: e.target.value })} className={input} />
                <input placeholder={t("places.lng")} inputMode="decimal" value={f.lng} onChange={(e) => setF({ ...f, lng: e.target.value })} className={input} />
              </div>
              <span className="mt-1 block text-xs text-muted-foreground">{t("places.coordsHelp")}</span>
            </div>
          )}
          {HAS_COORDS.includes(kind) && (
            <div>
              <span className={label}>{t("places.outline.title")}</span>
              <BoundaryMap
                org={org}
                value={place?.boundary ?? null}
                center={num(f.lat) !== null && num(f.lng) !== null ? { lat: num(f.lat)!, lng: num(f.lng)! } : null}
                within={within}
                onChange={setBoundary}
                onPin={(p) => setF((cur) => ({ ...cur, lat: p ? p.lat.toFixed(7) : "", lng: p ? p.lng.toFixed(7) : "" }))}
                // "My location" on a place without coordinates fills them in
                onLocate={(p) => setF((cur) => (!cur.lat.trim() && !cur.lng.trim() ? { ...cur, lat: p.lat.toFixed(6), lng: p.lng.toFixed(6) } : cur))}
              />
            </div>
          )}
          {(save.error || del.error) && <p className="text-sm text-destructive">{(save.error ?? del.error)!.message}</p>}
          <div className="mt-2 flex items-center justify-between gap-2">
            {place ? (
              <button
                type="button"
                disabled={del.isPending}
                onClick={() => confirm(t("places.confirmDelete", { name: place.name })) && del.mutate()}
                className="inline-flex items-center gap-1 rounded-md px-3 py-2 text-sm text-destructive hover:bg-destructive/10"
              >
                <Trash2 className="size-4" /> {t("common.delete")}
              </button>
            ) : (
              <span />
            )}
            <button type="submit" disabled={save.isPending} className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
              {t("common.save")}
            </button>
          </div>
        </form>
        {/* the measurement points are on the place's page now (PlacesApp PlaceView) */}
      </SheetContent>
    </Sheet>
  );
}

// The devices mounted in one place (devices.asset_id): tick to mount, untick to take out. Mounting
// a device that sits on another asset moves it here (it has one home). D100: saved device by device through the one
// installation call (installDevice), with the note, like every other app.
export function DevicesSheet({ org, ov, place, onClose }: { org: string; ov: Overview; place: Place; onClose: () => void }) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const cands = useQuery(candidatesQuery(org, q));
  const [sel, setSel] = useState<Set<string>>(() => new Set(ov.devices.filter((d) => d.assetId === place.id && !d.via).map((d) => d.id)));
  const [note, setNote] = useState("");
  const before = new Set(ov.devices.filter((d) => d.assetId === place.id && !d.via).map((d) => d.id));
  const save = useMutation({
    mutationFn: async () => {
      for (const id of sel) if (!before.has(id)) await installDevice(id, place.id, { note });
      for (const id of before) if (!sel.has(id)) await installDevice(id, null, { note });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["places", org] });
      void qc.invalidateQueries({ queryKey: ["installations"] });
      void qc.invalidateQueries({ queryKey: ["registry"] });
      void qc.invalidateQueries({ queryKey: ["inventory"] });
    },
    onSuccess: onClose,
  });
  const list = [...(cands.data ?? [])].sort((a, b) => Number(sel.has(b.id)) - Number(sel.has(a.id)));
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{t("places.devicesIn", { name: place.name })}</SheetTitle>
          <SheetDescription>{t("places.devicesHelp")}</SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          <label className="relative block">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("places.searchDevices")} className={`${input} pl-9`} />
          </label>
          <div className="min-h-0 flex-1 overflow-y-auto rounded-md border">
            {list.map((d) => {
              const elsewhere = d.assetId && d.assetId !== place.id;
              return (
                <label key={d.id} className={`flex items-center gap-3 border-b px-3 py-2 text-sm last:border-0 ${d.canMove ? "cursor-pointer hover:bg-muted/50" : "opacity-60"}`}>
                  <input
                    type="checkbox"
                    disabled={!d.canMove}
                    checked={sel.has(d.id)}
                    onChange={(e) => {
                      const n = new Set(sel);
                      if (e.target.checked) n.add(d.id);
                      else n.delete(d.id);
                      setSel(n);
                    }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      <span className="uppercase">{d.model}</span> · {d.label}
                    </span>
                    {elsewhere && (
                      <span className="block truncate text-xs text-muted-foreground">
                        {sel.has(d.id)
                          ? t("places.movesFrom", {
                              name: d.assetName ?? "?",
                            })
                          : t("places.mountedAt", {
                              name: d.assetName ?? "?",
                            })}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
            {cands.data && !list.length && <p className="p-4 text-sm text-muted-foreground">{t("places.noDevices")}</p>}
          </div>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={t("install.note")} aria-label={t("install.note")} className={input} />
          {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
          <div className="flex justify-end">
            <button type="button" disabled={save.isPending} onClick={() => save.mutate()} className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
              {t("places.saveDevices", { n: sel.size })}
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// D114: one change to several places (the tree's Select mode). Only what they share: the owning team, where they are
// (a parent every selected kind may sit in), the area, and -- when every one is a space -- use, capacity and booking.
// Every field starts at "keep as is"; only the ones changed are sent, all or nothing (PATCH /places).
const KEEP = "_keep";
export function GroupPlaceSheet({ org, ov, places, onClose, onSaved }: { org: string; ov: Overview; places: Place[]; onClose: () => void; onSaved: () => void }) {
  const kinds = [...new Set(places.map((p) => p.kind))];
  const spaces = places.every((p) => isSpaceKind(p.kind));
  const ids = new Set(places.map((p) => p.id));
  // a parent every selected kind accepts, that isn't one of them or inside one of them
  const insideSelected = (p: Place) => { for (let cur: Place | undefined = p; cur; cur = ov.places.find((x) => x.id === cur!.parentId)) if (ids.has(cur.id)) return true; return false; };
  const parents = ov.places.filter((p) => kinds.every((k) => PARENT[k].includes(p.kind)) && !insideSelected(p) && p.canEdit);
  const canTop = kinds.every((k) => ROOT.includes(k));
  const movable = kinds.every((k) => PARENT[k].length > 0);
  const same = <T,>(get: (p: Place) => T) => (places.every((p) => get(p) === get(places[0]!)) ? get(places[0]!) : undefined);
  const [f, setF] = useState({ teamId: KEEP, parentId: KEEP, areaM2: "", capacity: "", use: KEEP, booking: KEEP });
  const num = (v: string) => Number(v.replace(",", "."));
  const set: Record<string, unknown> = {};
  if (f.teamId !== KEEP) set.teamId = f.teamId || null;
  if (f.parentId !== KEEP) set.parentId = f.parentId || null;
  if (f.areaM2.trim() !== "") set.areaM2 = num(f.areaM2);
  if (spaces && f.capacity.trim() !== "") set.capacity = Math.round(num(f.capacity));
  if (spaces && f.use !== KEEP) set.use = f.use || null;
  if (spaces && f.booking !== KEEP) set.booking = f.booking;
  const changes = Object.keys(set).length;
  const save = useMutation({ mutationFn: () => placesCall(org, "PATCH", "", { ids: [...ids], set }), onSuccess: () => onSaved() });
  // all of them, or none (places inside another selected one go with it)
  const del = useMutation({ mutationFn: () => placesCall(org, "DELETE", "", { ids: [...ids] }), onSuccess: () => onSaved() });
  const teamChoices = ov.orgAdmin ? ov.teams : ov.teams.filter((tm) => ov.leadTeams.includes(tm.id));
  const sameTeam = same((p) => p.teamId);
  const sameArea = same((p) => p.areaM2);
  const sameCap = same((p) => p.capacity);
  const keep = (current: string | undefined) => (current === undefined ? t("places.group.keepMixed") : t("places.group.keepNow", { v: current }));
  const teamName = (id: string | null) => (id ? (ov.teams.find((tm) => tm.id === id)?.name ?? "…") : t("places.teamOrg"));

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t("places.group.title", { n: places.length })}</SheetTitle>
          <SheetDescription>{t("places.group.help")}</SheetDescription>
        </SheetHeader>
        <form
          className="flex flex-col gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (changes) save.mutate();
          }}
        >
          <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto rounded-md border p-2">
            {places.map((p) => (
              <span key={p.id} className="rounded-full bg-muted px-2 py-0.5 text-xs">
                {t(`places.kind.${p.kind}`)}: {placeLabel(p)}
              </span>
            ))}
          </div>
          <label>
            <span className={label}>{t("places.team")}</span>
            <select value={f.teamId} onChange={(e) => setF({ ...f, teamId: e.target.value })} className={input}>
              <option value={KEEP}>{keep(sameTeam === undefined ? undefined : teamName(sameTeam))}</option>
              {ov.orgAdmin && <option value="">{t("places.teamOrg")}</option>}
              {teamChoices.map((tm) => (
                <option key={tm.id} value={tm.id}>{tm.name}</option>
              ))}
            </select>
          </label>
          {movable && (
            <label>
              <span className={label}>{t("places.inside")}</span>
              <select value={f.parentId} onChange={(e) => setF({ ...f, parentId: e.target.value })} className={input}>
                <option value={KEEP}>{t("places.group.keep")}</option>
                {canTop && <option value="">{t("places.atTop")}</option>}
                {parents.map((p) => (
                  <option key={p.id} value={p.id}>{t(`places.kind.${p.kind}`)}: {placeLabel(p)}</option>
                ))}
              </select>
              {!parents.length && !canTop && <span className="mt-1 block text-xs text-muted-foreground">{t("places.group.noParent")}</span>}
            </label>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label>
              <span className={label}>{t("places.area")}</span>
              <input inputMode="decimal" value={f.areaM2} placeholder={keep(sameArea === undefined ? undefined : (sameArea?.toString() ?? "—"))} onChange={(e) => setF({ ...f, areaM2: e.target.value })} className={input} />
            </label>
            {spaces && (
              <label>
                <span className={label}>{t("places.capacity")}</span>
                <input type="number" min={0} value={f.capacity} placeholder={keep(sameCap === undefined ? undefined : (sameCap?.toString() ?? "—"))} onChange={(e) => setF({ ...f, capacity: e.target.value })} className={input} />
              </label>
            )}
          </div>
          {spaces ? (
            <>
              <label>
                <span className={label}>{t("places.use")}</span>
                <select value={f.use} onChange={(e) => setF({ ...f, use: e.target.value })} className={input}>
                  <option value={KEEP}>{keep((() => { const u = same((p) => p.use); return u === undefined ? undefined : u ? t(`places.uses.${u as (typeof SPACE_USES)[number]}`) : "—"; })())}</option>
                  <option value="">—</option>
                  {SPACE_USES.map((u) => (
                    <option key={u} value={u}>{t(`places.uses.${u}`)}</option>
                  ))}
                </select>
              </label>
              <label>
                <span className={label}>{t("places.sched.mode")}</span>
                <select value={f.booking} onChange={(e) => setF({ ...f, booking: e.target.value })} className={input}>
                  <option value={KEEP}>{keep((() => { const b = same((p) => p.booking); return b === undefined ? undefined : t(`places.sched.modes.${b}`); })())}</option>
                  {BOOKING_MODES.map((m) => (
                    <option key={m} value={m}>{t(`places.sched.modes.${m}`)}</option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">{t("places.group.spacesOnly")}</p>
          )}
          {(save.error || del.error) && <p className="text-sm text-destructive">{(save.error ?? del.error)!.message}</p>}
          <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={del.isPending || save.isPending}
              onClick={() => confirm(t("places.group.deleteConfirm", { n: places.length })) && del.mutate()}
              className="mr-auto inline-flex items-center gap-1 rounded-md px-3 py-2 text-sm text-destructive hover:bg-destructive/10"
              title={t("places.group.deleteHelp")}
            >
              <Trash2 className="size-4" /> {t("places.group.delete", { n: places.length })}
            </button>
            <span className="text-xs text-muted-foreground">{changes ? t("places.group.changes", { n: changes }) : t("places.group.nothing")}</span>
            <button type="button" onClick={onClose} className="rounded-md px-3 py-2 text-sm hover:bg-muted">{t("common.cancel")}</button>
            <button type="submit" disabled={!changes || save.isPending} className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
              {t("places.group.apply", { n: places.length })}
            </button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
