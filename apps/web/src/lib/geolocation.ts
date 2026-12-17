import { useEffect, useState } from "react";

// Where the person is, for maps that place something new (a place's outline, a request's pin): they open there, close
// in, instead of on the whole world. Asked once per page load and shared; the browser asks the person the first time.
// Needs a secure origin (https, or localhost) -- elsewhere, or when refused, the map keeps its own start.
export type LatLng = { lat: number; lng: number };
export type GeoState = { pos: LatLng | null; status: "idle" | "asking" | "ok" | "denied" | "unavailable" };

// The zoom a new place is drawn at: buildings and fields at a glance on satellite.
export const PLACE_ZOOM = 19;

let shared: GeoState = { pos: null, status: "idle" };
let pending: Promise<GeoState> | null = null;
const listeners = new Set<(s: GeoState) => void>();
const publish = (s: GeoState) => {
  shared = s;
  listeners.forEach((l) => l(s));
};

export function locate(): Promise<GeoState> {
  if (shared.status === "ok") return Promise.resolve(shared);
  if (pending) return pending;
  if (typeof navigator === "undefined" || !navigator.geolocation || (typeof window !== "undefined" && !window.isSecureContext)) {
    publish({ pos: null, status: "unavailable" });
    return Promise.resolve(shared);
  }
  publish({ ...shared, status: "asking" });
  pending = new Promise<GeoState>((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => {
        publish({ pos: { lat: p.coords.latitude, lng: p.coords.longitude }, status: "ok" });
        pending = null;
        resolve(shared);
      },
      (err) => {
        publish({ pos: null, status: err.code === err.PERMISSION_DENIED ? "denied" : "unavailable" });
        pending = null;
        resolve(shared);
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 5 * 60_000 },
    );
  });
  return pending;
}

// The person's position; `ask` = request it now (a map with nothing to show yet).
export function useCurrentLocation(ask: boolean): GeoState {
  const [s, setS] = useState(shared);
  useEffect(() => {
    listeners.add(setS);
    if (ask) void locate();
    return () => void listeners.delete(setS);
  }, [ask]);
  return s;
}
