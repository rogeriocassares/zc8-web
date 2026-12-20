// D136: where the sensor map flies for a place picked in the navigator (PlaceNav).
// D144: a place's own map view (the organization's, saved from the map) wins; the 3D flight takes its camera exactly.
import { pathTo, type MapView3D, type Place } from "@/lib/places";

export type MapFocus = {
  key: number;
  lat: number;
  lng: number;
  zoom: number;
  bounds?: { north: number; south: number; east: number; west: number };
  view3d?: MapView3D; // the place's saved 3D camera
  altitude?: number; // ground altitude (m above sea level) from the nearest place above with a saved 3D view
  exact?: boolean; // a saved 2D view: this zoom, no fitting
  instant?: boolean; // jump, don't fly (the map opening on the organization's view)
};

// Where the map should go for a place: its saved view, else its outline's bounds, else its coordinate, else the nearest
// place above it that has one (a room usually has neither: its building's position, closer in).
export function placeFocus(places: Place[], id: string): Omit<MapFocus, "key"> | null {
  const chain = pathTo(places, id).reverse();
  const altitude = chain.find((p) => p.mapView?.["3d"])?.mapView?.["3d"]?.altitude;
  const own = chain[0]?.mapView;
  if (own?.["2d"] || own?.["3d"]) {
    const v2 = own["2d"], v3 = own["3d"];
    const at = v2 ?? v3!;
    // no 2D view saved: the 2D zoom that matches the 3D camera's distance
    const zoom = v2?.zoom ?? Math.log2(5e7 / (v3!.range / 2.2));
    return { lat: at.lat, lng: at.lng, zoom, exact: !!v2, ...(v3 ? { view3d: v3 } : {}), ...(altitude !== undefined ? { altitude } : {}) };
  }
  for (const [i, p] of chain.entries()) {
    const ring = p.boundary?.coordinates?.[0];
    // D137: closer than the campus, never street level -- a building fills the screen with its surroundings around it
    const zoom = i === 0 ? ({ site: 15, area: 17, building: 17, floor: 18, room: 18, zone: 18 } as const)[p.kind] : 18;
    const extra = altitude !== undefined ? { altitude } : {};
    if (ring && ring.length >= 3) {
      const xs = ring.map((c) => c[0]), ys = ring.map((c) => c[1]);
      const bounds = { north: Math.max(...ys), south: Math.min(...ys), east: Math.max(...xs), west: Math.min(...xs) };
      return { lat: (bounds.north + bounds.south) / 2, lng: (bounds.east + bounds.west) / 2, zoom, bounds: i === 0 ? bounds : undefined, ...extra };
    }
    if (p.coords) return { lat: p.coords.latitude, lng: p.coords.longitude, zoom, ...extra };
  }
  return null;
}

// D144: the organization's opening view -- the first site (else top place) with a saved view; a viewer's own default
// (the map's "Set default", per browser) still wins
export function orgOpeningFocus(places: Place[]): Omit<MapFocus, "key"> | null {
  const top = places.filter((p) => !p.parentId && p.mapView && (p.mapView["2d"] || p.mapView["3d"]));
  const pick = top.find((p) => p.kind === "site") ?? top[0];
  return pick ? placeFocus(places, pick.id) : null;
}

export const VIEW_STORAGE_KEY = "zc8:mapDefaultView";
export function viewerHasDefault(): boolean {
  try {
    return !!window.localStorage.getItem(VIEW_STORAGE_KEY);
  } catch {
    return false;
  }
}
