// The sensor map's Heat layer: one spot per place that has its own position (its pin, else the middle of its outline),
// colored by a place metric (temperature, humidity, CO2...) -- the place's value rolled up from its devices and the
// places inside it, as Places' chips do (spaceValue). Rooms without a position count in the place above that has one.
import { band, type PlaceMetric } from "@zc8/types";
import { spaceValue, type BDevice, type Live, type Place } from "@/lib/places";

export type HeatSpot = { id: string; name: string; lat: number; lng: number; ring: { lat: number; lng: number }[] | null; value: number; tone: 0 | 1 | 2 | null; scale: number };

function middle(ring: [number, number][]): { lat: number; lng: number } {
  const pts = ring.slice(0, -1);
  return { lat: pts.reduce((s, p) => s + p[1], 0) / pts.length, lng: pts.reduce((s, p) => s + p[0], 0) / pts.length };
}

export function heatSpots(metric: PlaceMetric, places: Place[], devices: BDevice[], live: Live | undefined): HeatSpot[] {
  const raw: Omit<HeatSpot, "scale">[] = [];
  for (const p of places) {
    const ring = p.boundary?.coordinates?.[0];
    const at = p.coords ? { lat: p.coords.latitude, lng: p.coords.longitude } : ring && ring.length >= 4 ? middle(ring) : null;
    if (!at) continue;
    const v = spaceValue(p.id, metric, places, devices, live);
    if (v === undefined) continue;
    raw.push({ id: p.id, name: p.name, ...at, ring: ring && ring.length >= 4 ? ring.map(([lng, lat]) => ({ lat, lng })) : null, value: v, tone: band(metric, v) });
  }
  // metrics without bands (people, light): a scale from the lowest to the highest value shown
  const vs = raw.map((r) => r.value);
  const lo = Math.min(...vs), hi = Math.max(...vs);
  return raw.map((r) => ({ ...r, scale: hi > lo ? (r.value - lo) / (hi - lo) : 0.5 }));
}
