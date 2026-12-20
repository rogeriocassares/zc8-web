// D144: how the sensor map travels to a place.
// 2D: ONE camera path, animated frame by frame (moveCamera): the "optimal path" of van Wijk & Nuij (the one Mapbox's flyTo
// uses) -- nearby it just pans and zooms in; far away (another site, another city) it rises, travels and comes down, in
// one continuous move. Never pan-then-zoom (Google's panTo + setZoom zoomed in, then back out).
// 3D: Google's flyCameraTo for a nearby place; far away a trip in two legs -- up over the midpoint, high enough to see
// both ends, then down onto the place's camera.

import type { useMap } from "@vis.gl/react-google-maps";

type LatLng = { lat: number; lng: number };
type Map2D = NonNullable<ReturnType<typeof useMap>>;

// Web Mercator world coordinates (0..1)
const toWorld = (p: LatLng) => {
  const s = Math.sin((Math.max(-85, Math.min(85, p.lat)) * Math.PI) / 180);
  return { x: (p.lng + 180) / 360, y: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) };
};
const fromWorld = (w: { x: number; y: number }): LatLng => ({ lng: w.x * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * w.y))) * 180) / Math.PI });
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export function distanceM(a: LatLng, b: LatLng) {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Flies the 2D map to `to` at `zoom`; returns a cancel (a new flight, or the user grabbing the map, stops this one).
export function fly2D(map: Map2D, to: LatLng, zoom: number): () => void {
  const c = map.getCenter();
  const z0 = map.getZoom() ?? zoom;
  if (!c) {
    map.moveCamera({ center: to, zoom });
    return () => {};
  }
  const from = { lat: c.lat(), lng: c.lng() };
  const div = map.getDiv();
  const rho = 1.42;
  const scale0 = 256 * 2 ** z0; // pixels per world unit at the start zoom
  const a = toWorld(from), b = toWorld(to);
  if (Math.abs(b.x - a.x) > 0.5) b.x += a.x > b.x ? 1 : -1; // across the antimeridian: the short way
  const u1 = Math.hypot(b.x - a.x, b.y - a.y) * scale0; // distance in start-zoom pixels
  const w0 = Math.max(div.clientWidth, div.clientHeight, 1);
  const w1 = w0 / 2 ** (zoom - z0);
  const rho2 = rho * rho;
  const r = (i: 0 | 1) => {
    const bb = (w1 * w1 - w0 * w0 + (i ? -1 : 1) * rho2 * rho2 * u1 * u1) / (2 * (i ? w1 : w0) * rho2 * u1);
    return Math.log(Math.sqrt(bb * bb + 1) - bb);
  };
  let S: number, wAt: (s: number) => number, uAt: (s: number) => number;
  const r0 = u1 > 1e-3 ? r(0) : NaN;
  const S1 = u1 > 1e-3 ? (r(1) - r0) / rho : NaN;
  if (!Number.isFinite(S1)) {
    // (almost) the same centre: a pure zoom
    const k = w1 < w0 ? -1 : 1;
    S = Math.abs(Math.log(w1 / w0)) / rho;
    wAt = (s) => Math.exp(k * rho * s);
    uAt = () => 0;
  } else {
    S = S1;
    wAt = (s) => Math.cosh(r0) / Math.cosh(r0 + rho * s);
    uAt = (s) => (w0 * ((Math.cosh(r0) * Math.tanh(r0 + rho * s) - Math.sinh(r0)) / rho2)) / u1;
  }
  if (!(S > 0.01)) {
    map.moveCamera({ center: to, zoom });
    return () => {};
  }
  const duration = Math.max(700, Math.min(4500, (S / 1.4) * 1000));
  const start = performance.now();
  let frame = 0;
  let stopped = false;
  const step = (now: number) => {
    if (stopped) return;
    const k = Math.min(1, (now - start) / duration);
    const s = easeInOut(k) * S;
    const u = k >= 1 ? 1 : uAt(s);
    const z = k >= 1 ? zoom : z0 + Math.log2(1 / wAt(s));
    const centre = fromWorld({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u });
    map.moveCamera({ center: k >= 1 ? to : centre, zoom: z });
    if (k < 1) frame = requestAnimationFrame(step);
    else grab.remove();
  };
  const stop = () => {
    stopped = true;
    cancelAnimationFrame(frame);
    grab.remove();
  };
  const grab = map.addListener("dragstart", stop);
  frame = requestAnimationFrame(step);
  return stop;
}

export type Camera3D = { center: { lat: number; lng: number; altitude: number }; range: number; tilt: number; heading: number };
type Map3DLike = HTMLElement & {
  center?: { lat: number; lng: number; altitude?: number } | null;
  range?: number;
  tilt?: number;
  heading?: number;
  flyCameraTo?: (o: { endCamera: Camera3D; durationMillis?: number }) => void;
  stopCameraAnimation?: () => void;
};

const TRIP_M = 3_000; // farther than this: the two-leg trip

// Flies the 3D map to `end`; returns a cancel.
export function fly3D(map: Map3DLike, end: Camera3D): () => void {
  if (!map.flyCameraTo) {
    Object.assign(map, end);
    return () => {};
  }
  map.stopCameraAnimation?.();
  const here = map.center;
  const d = here ? distanceM(here, end.center) : 0;
  if (!here || d < TRIP_M) {
    map.flyCameraTo({ endCamera: end, durationMillis: 1500 });
    return () => map.stopCameraAnimation?.();
  }
  // leg 1: up over the midpoint, both ends in sight, looking almost straight down
  const mid = { lat: (here.lat + end.center.lat) / 2, lng: (here.lng + end.center.lng) / 2, altitude: ((here.altitude ?? 0) + end.center.altitude) / 2 };
  const high = Math.min(8_000_000, Math.max(d * 1.8, (map.range ?? 1000) * 1.5));
  const leg = Math.max(1500, Math.min(3500, 900 + Math.log10(d) * 400));
  let cancelled = false;
  const down = () => {
    map.removeEventListener("gmp-animationend", down);
    if (!cancelled) map.flyCameraTo?.({ endCamera: end, durationMillis: leg });
  };
  map.addEventListener("gmp-animationend", down);
  map.flyCameraTo({ endCamera: { center: mid, range: high, tilt: 15, heading: map.heading ?? 0 }, durationMillis: leg });
  return () => {
    cancelled = true;
    map.removeEventListener("gmp-animationend", down);
    map.stopCameraAnimation?.();
  };
}
