// D136: where the sensor map flies for a place picked in the navigator (PlaceNav).
import { pathTo, type Place } from "@/lib/places";

export type MapFocus = { key: number; lat: number; lng: number; zoom: number; bounds?: { north: number; south: number; east: number; west: number } };

// Where the map should go for a place: its outline's bounds, else its coordinate, else the nearest place above it
// that has one (a room usually has neither: its building's position, closer in).
export function placeFocus(places: Place[], id: string): Omit<MapFocus, "key"> | null {
  const chain = pathTo(places, id).reverse();
  for (const [i, p] of chain.entries()) {
    const ring = p.boundary?.coordinates?.[0];
    // D137: closer than the campus, never street level -- a building fills the screen with its surroundings around it
    const zoom = i === 0 ? ({ site: 15, area: 17, building: 17, floor: 18, room: 18, zone: 18 } as const)[p.kind] : 18;
    if (ring && ring.length >= 3) {
      const xs = ring.map((c) => c[0]), ys = ring.map((c) => c[1]);
      const bounds = { north: Math.max(...ys), south: Math.min(...ys), east: Math.max(...xs), west: Math.min(...xs) };
      return { lat: (bounds.north + bounds.south) / 2, lng: (bounds.east + bounds.west) / 2, zoom, bounds: i === 0 ? bounds : undefined };
    }
    if (p.coords) return { lat: p.coords.latitude, lng: p.coords.longitude, zoom };
  }
  return null;
}
