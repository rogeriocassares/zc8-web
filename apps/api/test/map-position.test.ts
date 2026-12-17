// The Sensor Map places what has no coordinate of its own through the place tree (src/maps/registry-assets.ts):
// several assets sharing one outlined building land at distinct points, all inside the outline.
import { describe, expect, test } from "bun:test";
import { interiorPoint, spreadInside } from "../src/maps/registry-assets";
import { inRing } from "../src/places/locate";

// an L-shaped building: its centroid falls outside, in the notch
const L: [number, number][] = [
  [0, 0], [0.002, 0], [0.002, 0.0005], [0.0005, 0.0005], [0.0005, 0.002], [0, 0.002], [0, 0],
];
const square: [number, number][] = [
  [-46.5745, -23.6475], [-46.5735, -23.6475], [-46.5735, -23.6465], [-46.5745, -23.6465], [-46.5745, -23.6475],
];

describe("map position from the place tree", () => {
  test("the interior point is inside the outline, also for a concave one", () => {
    for (const r of [L, square]) {
      const [x, y] = interiorPoint(r);
      expect(inRing(x, y, r)).toBe(true);
    }
  });

  test("assets sharing an outline get distinct points inside it", () => {
    for (const r of [L, square]) {
      const pts = Array.from({ length: 12 }, (_, n) => spreadInside(r, n));
      for (const p of pts) expect(inRing(p.lng, p.lat, r)).toBe(true);
      expect(new Set(pts.map((p) => `${p.lat.toFixed(7)},${p.lng.toFixed(7)}`)).size).toBe(12);
    }
  });
});
