import { queryOptions } from "@tanstack/react-query";
import { PLACE_METRICS, deviceMetric, rollup, type PlaceMetric, type PlaceMetricKey, type PlaceNumbering } from "@zc8/types";
import { API_URL, apiFetch } from "@/lib/api";
import { fmtNumber } from "@/i18n";

// Places (DECISIONS.md D40, D93, D94; apps/api src/routes/places.ts). It owns the PLACE tree -- sites,
// buildings, floors, rooms, zones and outdoor areas (only Places creates places). A SPACE is a place people
// use (a room, a zone, an outdoor area): it has a use, a capacity, booking and access.
export const PLACE_KINDS = ["site", "building", "floor", "room", "zone", "area"] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];
export const SPACE_KINDS: readonly PlaceKind[] = ["room", "zone", "area"];
export const isSpaceKind = (k: PlaceKind) => SPACE_KINDS.includes(k);
// the kinds with a position and an outline on the map
export const MAPPED_PLACE_KINDS: readonly PlaceKind[] = ["site", "building", "area"];
// indoor uses, then outdoor ones (a soccer field, a parking lot, a garden, a crop field)
export const SPACE_USES = ["classroom", "lab", "office", "meeting", "auditorium", "library", "hallway", "restroom", "kitchen", "restaurant", "storage", "technical", "sports", "parking", "garden", "crop_field", "event", "other"] as const;
export type GeoPolygon = { type: "Polygon"; coordinates: [number, number][][] };
export type Rect = { x: number; y: number; w: number; h: number };

export type Place = {
  id: string;
  kind: PlaceKind;
  name: string;
  // D103: "A-201" -- identifies; the name describes
  code: string | null;
  slug: string;
  parentId: string | null;
  teamId: string | null;
  coords: { latitude: number; longitude: number } | null;
  boundary: GeoPolygon | null;
  // a place people use (room, zone, area)
  space: boolean;
  level: number | null;
  // D125: a room / zone / area's number as written on the door; a building's (or site's) code formats
  number: string | null;
  numbering: PlaceNumbering | null;
  areaM2: number | null;
  capacity: number | null;
  use: string | null;
  shape: Rect | null;
  sort: number;
  booking: BookingMode;
  canEdit: boolean;
  canManageBookings: boolean;
  // D144: the organization's sensor-map view of this place, one per mode (set from the map)
  mapView?: PlaceMapView | null;
};
export type MapView2D = { lat: number; lng: number; zoom: number };
export type MapView3D = { lat: number; lng: number; altitude: number; range: number; tilt: number; heading: number };
export type PlaceMapView = { "2d"?: MapView2D; "3d"?: MapView3D };
export const BOOKING_MODES = ["off", "open", "approval"] as const;
export type BookingMode = (typeof BOOKING_MODES)[number];
export type BDevice = {
  id: string;
  label: string;
  model: string;
  // the place it is in; via = the measurement point or equipment inside it the device is installed at (D94)
  assetId: string;
  via: string | null;
  teamId: string | null;
  allow: boolean;
  sensorTypes: string[];
  placement: { planId: string; x: number; y: number } | null;
  canMove: boolean;
};
export type PlanInfo = { assetId: string; width: number; height: number; url: string; source: { name: string | null; url: string } | null; bytes: number; updatedAt: string };
export type Overview = {
  canCreate: boolean;
  orgAdmin: boolean;
  manager: { admin: boolean; bookings: boolean };
  leadTeams: string[];
  teams: { id: string; slug: string; name: string }[];
  places: Place[];
  devices: BDevice[];
  plans: PlanInfo[];
};
export type Live = Record<string, { lastSeen: number; values: Record<string, number> }>;

const base = (org: string) => `${API_URL}/api/orgs/${org}/places`;

// A failed call keeps the response body (a 409 booking names what's in the way).
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
  }
}
async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError((body as { error?: string } | null)?.error ?? `request failed (${res.status})`, res.status, body);
  return body as T;
}

export const overviewQuery = (org: string) => queryOptions({ queryKey: ["places", org], queryFn: async () => json<Overview>(await apiFetch(base(org))) });
export const liveQuery = (org: string) => queryOptions({ queryKey: ["places", org, "live"], queryFn: async () => json<Live>(await apiFetch(`${base(org)}/live`)), refetchInterval: 30_000 });
export const historyQuery = (org: string, space: string, type: string, hours: number) =>
  queryOptions({
    queryKey: ["places", org, "history", space, type, hours],
    queryFn: async () => json<{ deviceId: string; points: { t: number; v: number }[] }[]>(await apiFetch(`${base(org)}/history?place=${space}&type=${encodeURIComponent(type)}&hours=${hours}`)),
    staleTime: 60_000,
  });
// D94: sites', buildings' and outdoor areas' outlines for the map (needs the maps app)
export type MapOutline = { id: string; name: string; kind: PlaceKind; use: string | null; boundary: GeoPolygon };
export const outlinesQuery = (org: string) =>
  queryOptions({ queryKey: ["map-outlines", org], queryFn: async () => json<MapOutline[]>(await apiFetch(`${API_URL}/api/orgs/${org}/map/outlines`)), staleTime: 5 * 60_000 });
export const candidatesQuery = (org: string, q: string) =>
  queryOptions({
    queryKey: ["places", org, "candidates", q],
    queryFn: async () => json<{ id: string; label: string; model: string; assetId: string | null; assetName: string | null; teamId: string | null; canMove: boolean }[]>(await apiFetch(`${base(org)}/devices?q=${encodeURIComponent(q)}`)),
  });

export async function placesCall<T = unknown>(org: string, method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  return json<T>(await apiFetch(`${base(org)}${path}`, { method, headers: body !== undefined ? { "Content-Type": "application/json" } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined }));
}
export async function placesUpload(org: string, path: string, data: Blob, type: string) {
  return json(await apiFetch(`${base(org)}${path}`, { method: "PUT", headers: { "Content-Type": type }, body: data }));
}

// The plan image as an object URL (it's private: fetched with the session cookie).
export const planImageQuery = (url: string) =>
  queryOptions({
    queryKey: ["buildings-plan", url],
    queryFn: async () => {
      const res = await apiFetch(`${API_URL}${url}`);
      if (!res.ok) throw new Error(`plan ${res.status}`);
      return URL.createObjectURL(await res.blob());
    },
    staleTime: Infinity,
    gcTime: 10 * 60_000,
  });

// ------------------------------------------------------------------ tree + rollups
export const childrenOf = (places: Place[], id: string | null) =>
  places.filter((s) => s.parentId === id).sort((a, b) => (a.level ?? 0) - (b.level ?? 0) || a.sort - b.sort || a.name.localeCompare(b.name));

export function descendants(places: Place[], id: string): Place[] {
  const out: Place[] = [];
  const walk = (pid: string) => {
    for (const c of places.filter((s) => s.parentId === pid)) {
      out.push(c);
      walk(c.id);
    }
  };
  walk(id);
  return out;
}

// D93: where each kind may sit (apps/api src/places/register.ts PLACE_PARENTS); PLACE_ROOT = may also be at the top.
// The place form and the tree's drag and drop (D102) both follow it; the API checks it again.
export const PLACE_PARENT: Record<PlaceKind, PlaceKind[]> = {
  site: [],
  building: ["site"],
  floor: ["building"],
  room: ["floor", "building"],
  zone: ["floor", "building", "area"],
  area: ["site", "building", "area"],
};
export const PLACE_ROOT: PlaceKind[] = ["site", "building", "area"];

// D103: how a place is shown: "A-201 · Laboratório IoT" (the code identifies, the name describes).
export const placeLabel = (p: { name: string; code?: string | null }) => (p.code ? `${p.code} · ${p.name}` : p.name);

// D103: the next code by the convention, from the parent's code -- a building "A" (next free letter), its floor "A-2"
// (basement "A-S1"), a room on it "A-201" (2-digit sequence; directly in a building "A-001"), a zone / area inside
// a coded place "A-201-01". Empty when the parent has no code (a site: free). The API checks format and uniqueness.
// A code written in the place's name -- "Bloco W" -> W, "Sala U-20" -> U-20, "Bloco W300" -> W300, "Lab H-105" -> H-105:
// the last word made of 1-3 letters and a number (hyphen optional), else a name that is just "Bloco X".
// null when the name has none ("Laboratório de Controles"). The place form fills the code from it and keeps it in step
// with the name until a code is typed by hand.
const LEAD_WORD = /^(bloco|block|predio|edificio|building|torre|tower|sala|room|lab|laboratorio|andar|piso|floor|pavimento|level|nivel)$/i;
export function codeFromName(name: string): string | null {
  const words = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[\s,;:·()]+/)
    .filter(Boolean);
  for (let i = words.length - 1; i >= 0; i--) {
    const w = words[i]!;
    if (/^[A-Za-z]{1,3}-?\d{1,4}[A-Za-z]?$/.test(w) || /^[A-Za-z]{1,3}-\d{1,4}(-[A-Za-z0-9]{1,4})*$/.test(w)) return w.toUpperCase();
  }
  // only the whole name: "Restaurante - Bloco N" is in building N, not building N itself
  if (words.length === 2 && LEAD_WORD.test(words[0]!) && /^[A-Z0-9]{1,3}$/.test(words[1]!)) return words[1]!;
  return null;
}

export function suggestPlaceCode(places: Place[], kind: PlaceKind, parentId: string | null, level: number | null): string {
  const parent = parentId ? places.find((p) => p.id === parentId) : undefined;
  const pc = parent?.code ?? "";
  const taken = new Set(places.map((p) => p.code).filter(Boolean));
  const next = (prefix: string, digits: number) => {
    for (let n = 1; n < 10 ** digits; n++) {
      const c = `${prefix}${String(n).padStart(digits, "0")}`;
      if (!taken.has(c)) return c;
    }
    return "";
  };
  switch (kind) {
    case "building":
      return [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].find((l) => !taken.has(l)) ?? "";
    case "floor":
      return pc && level !== null ? (level < 0 ? `${pc}-S${-level}` : `${pc}-${level}`) : "";
    case "room":
      return pc ? (parent?.kind === "floor" ? next(pc, 2) : next(`${pc}-`, 3)) : "";
    case "zone":
    case "area":
      return pc ? next(`${pc}-`, 2) : "";
    default:
      return "";
  }
}

export function pathTo(places: Place[], id: string): Place[] {
  const out: Place[] = [];
  for (let cur = places.find((s) => s.id === id), i = 0; cur && i < 10; cur = places.find((s) => s.id === cur!.parentId), i++) out.unshift(cur);
  return out;
}

export const metricOf = (key: PlaceMetricKey) => PLACE_METRICS.find((m) => m.key === key)! as PlaceMetric;
const STALE_MS = 2 * 3_600_000; // a reading older than this doesn't count as "now"

// A space's value for one metric: its own devices' values rolled up (people add up, CO2 takes the
// worst room, temperature averages...), then its children's -- so a floor = its rooms + its own
// devices (a hallway sensor, the floor's energy meter).
export function spaceValue(space: string, metric: PlaceMetric, places: Place[], devices: BDevice[], live: Live | undefined, now = Date.now()): number | undefined {
  if (!live) return undefined;
  const ids = new Set([space, ...descendants(places, space).map((s) => s.id)]);
  const xs = devices
    .filter((d) => ids.has(d.assetId))
    .map((d) => {
      const l = live[d.id];
      return l && now - l.lastSeen < STALE_MS ? deviceMetric(metric, l.values) : undefined;
    })
    .filter((v): v is number => v !== undefined);
  return rollup(metric.agg, xs);
}

// D133: whether anything under a place has ever reported this metric (stale or not) -- a place shows only the metrics
// it really has (no empty CO2 tile where nothing measures CO2).
export function spaceHas(space: string, metric: PlaceMetric, places: Place[], devices: BDevice[], live: Live | undefined): boolean {
  if (!live) return false;
  const ids = new Set([space, ...descendants(places, space).map((s) => s.id)]);
  return devices.some((d) => ids.has(d.assetId) && live[d.id] && deviceMetric(metric, live[d.id]!.values) !== undefined);
}

// When anything under a place last sent data (ms), undefined = never.
export function spaceLastSeen(space: string, places: Place[], devices: BDevice[], live: Live | undefined): number | undefined {
  if (!live) return undefined;
  const ids = new Set([space, ...descendants(places, space).map((s) => s.id)]);
  let best: number | undefined;
  for (const d of devices) if (ids.has(d.assetId) && live[d.id] && (best === undefined || live[d.id]!.lastSeen > best)) best = live[d.id]!.lastSeen;
  return best;
}

export function deviceValue(d: BDevice, metric: PlaceMetric, live: Live | undefined, now = Date.now()) {
  const l = live?.[d.id];
  return l && now - l.lastSeen < STALE_MS ? deviceMetric(metric, l.values) : undefined;
}

export const deviceOnline = (live: Live | undefined, id: string, now = Date.now()) => !!live?.[id] && now - live[id]!.lastSeen < STALE_MS;

export function fmtMetric(m: PlaceMetric, v: number | undefined, yes: string, no: string) {
  if (v === undefined) return "—";
  if (m.agg === "any") return v > 0 ? yes : no;
  return `${fmtNumber(v, { maximumFractionDigits: m.digits, minimumFractionDigits: m.digits })}${m.unit ? ` ${m.unit}` : ""}`;
}

// The sensor map's Buildings layer (GET /api/orgs/:org/map/buildings, maps app).
export type MapBuilding = { id: string; name: string; coords: { latitude: number; longitude: number }; floors: number; rooms: number; devices: number; values: Record<string, number>; canOpen: boolean };
export const mapBuildingsQuery = (org: string) =>
  queryOptions({ queryKey: ["places", org, "map"], queryFn: async () => json<MapBuilding[]>(await apiFetch(`${API_URL}/api/orgs/${org}/map/buildings`)), refetchInterval: 60_000 });


// ------------------------------------------------------------------ D42: computers, software, bookings
export type Computer = {
  id: string;
  // D107: the equipment (Inventory) this PC is; spaceId = its room (null: in storage)
  assetId: string | null;
  spaceId: string | null;
  name: string;
  hostname: string | null;
  os: string | null;
  notes: string | null;
  agent: boolean;
  seenAt: string | null;
  inUseSince: string | null;
  software: number;
  online: boolean;
  inUse: boolean | null;
};
export type SoftwareRow = { name: string; version: string | null; publisher: string | null; source: "manual" | "agent" };
export type ComputerDetail = Omit<Computer, "software" | "inUseSince"> & { software: SoftwareRow[]; canEdit: boolean };
export type SearchResult = {
  name: string;
  versions: string[];
  pcs: number;
  rooms: { spaceId: string; computers: { id: string; name: string; version: string | null; online: boolean; inUse: boolean | null }[]; booking: { title: string; endsAt: string } | null }[];
};
export type Booking = {
  id: string;
  spaceId: string;
  title: string;
  notes: string | null;
  startsAt: string;
  endsAt: string;
  status: "confirmed" | "pending";
  seriesId: string | null;
  mine: boolean;
  by: string | null;
  canCancel: boolean;
  canDecide: boolean;
};
export type AccessCfg = { audience: "teams" | "org"; managers: { teamId: string; role: "admin" | "bookings"; scopeId: string | null }[] };

export const computersQuery = (org: string) => queryOptions({ queryKey: ["places", org, "computers"], queryFn: async () => json<Computer[]>(await apiFetch(`${base(org)}/computers`)), refetchInterval: 60_000 });
export const computerQuery = (org: string, id: string) => queryOptions({ queryKey: ["places", org, "computer", id], queryFn: async () => json<ComputerDetail>(await apiFetch(`${base(org)}/computers/${id}`)) });
export const softwareSearchQuery = (org: string, q: string) =>
  queryOptions({
    queryKey: ["places", org, "software", q],
    queryFn: async () => json<{ results: SearchResult[] }>(await apiFetch(`${base(org)}/software?q=${encodeURIComponent(q)}`)),
    enabled: q.trim().length >= 2,
    staleTime: 30_000,
  });
export const bookingsQuery = (org: string, from: Date, to: Date, opts: { space?: string; mine?: boolean; pending?: boolean } = {}) =>
  queryOptions({
    queryKey: ["places", org, "bookings", from.toISOString(), to.toISOString(), opts],
    queryFn: async () => {
      const p = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
      if (opts.space) p.set("space", opts.space);
      if (opts.mine) p.set("mine", "true");
      if (opts.pending) p.set("pending", "true");
      return json<Booking[]>(await apiFetch(`${base(org)}/bookings?${p}`));
    },
    refetchInterval: 60_000,
  });
export const accessQuery = (org: string) => queryOptions({ queryKey: ["places", org, "access"], queryFn: async () => json<AccessCfg>(await apiFetch(`${base(org)}/access`)) });

// The PC's state now: in use / free (agent seen in the last 15 min), or unknown.
export type PcState = "inUse" | "free" | "offline" | "unknown";
export const pcState = (c: { agent?: boolean; online: boolean; inUse: boolean | null }): PcState => (c.online ? (c.inUse ? "inUse" : "free") : c.agent === false ? "unknown" : "offline");

// Local-day helpers for the schedule (the browser's timezone: the campus's, for the people using it).
export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const bookingNow = (list: Booking[] | undefined, spaceId: string, now = Date.now()) =>
  list?.find((b) => b.spaceId === spaceId && b.status === "confirmed" && Date.parse(b.startsAt) <= now && Date.parse(b.endsAt) > now);
