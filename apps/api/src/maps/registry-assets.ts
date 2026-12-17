// The maps app's asset list from the registry (DECISIONS.md D15) instead of the static IMT-only
// @zc8/assets package: an org's assets that have at least one sensor (a sensor counts for
// its *effective* asset, sensors.asset_id ?? devices.asset_id), each with its sensors, the device
// that reports for it, and its map position. Same Asset shape the web map already renders.
// Position (D93): where the device is installed -- the asset's own asset_coords, else the place tree's: the nearest
// ancestor with a coordinate, else the nearest outlined one (site / building / area), where the assets that take its
// position are spread inside the outline so the map's clustering can tell them apart. `via` names that ancestor.
import { sql } from "drizzle-orm";
import type { Asset, AssetLocation } from "@zc8/assets/types";
import { db } from "../db/client";
import type { GeoPolygon } from "../db/schema";
import { inRing } from "../places/locate";
import type { DeviceScope } from "../access/app-view";

type Row = {
  asset_id: string;
  asset_name: string;
  coords: { latitude?: number; longitude?: number } | null;
  map_icon: string | null;
  ancestors: string[] | null;
  device_id: string;
  dev_eui: string | null;
  team_id: string | null;
  visibility: string;
  sensor_id: string;
  sensor_type: string;
};

// scope: what the caller's view of the maps app shows (src/access/app-view.ts, D43) -- devices
// restricted to other teams never reach the map; a team's view keeps its grant's devices.
async function rows(orgId: string, assetId?: string, scope?: DeviceScope | null): Promise<Row[]> {
  const res = (await db.execute(sql`
    select a.id as asset_id, a.asset_name, a.asset_coords as coords, a.map_icon, a.ancestors,
           d.id as device_id, d.dev_eui, d.team_id, d.visibility, s.id as sensor_id, s.sensor_type
    from public.sensors s
    join public.devices d on d.id = s.device_id
    join public.assets a on a.id = coalesce(s.asset_id, d.asset_id)
    where a.organization_id = ${orgId} and s.allow and d.allow
      ${assetId ? sql`and a.id = ${assetId}` : sql``}
    order by a.asset_name, s.sensor_type`)) as unknown as Row[];
  if (!scope) return res;
  const parents = new Map(
    ((await db.execute(sql`select id, parent_asset_id from public.assets where organization_id = ${orgId}`)) as unknown as { id: string; parent_asset_id: string | null }[]).map((a) => [a.id, a.parent_asset_id]),
  );
  const chain = (id: string) => {
    const out: string[] = [];
    for (let cur: string | null | undefined = id, i = 0; cur && i < 12; cur = parents.get(cur), i++) out.push(cur);
    return out;
  };
  return res.filter((r) => scope.sees({ id: r.device_id, team_id: r.team_id, visibility: r.visibility }, chain(r.asset_id)));
}

type Up = { name: string; coords: { lat: number; lng: number } | null; ring: [number, number][] | null };
const coordsOf = (raw: unknown) => {
  const c = (typeof raw === "string" ? JSON.parse(raw) : raw) as { latitude?: number; longitude?: number } | null;
  return c && typeof c.latitude === "number" && typeof c.longitude === "number" ? { lat: c.latitude, lng: c.longitude } : null;
};

// The ancestors' positions (one query for the whole map).
async function ancestorsOf(orgId: string, list: Row[]): Promise<Map<string, Up>> {
  const ids = [...new Set(list.flatMap((r) => (coordsOf(r.coords) ? [] : (r.ancestors ?? []))))];
  if (!ids.length) return new Map();
  const res = (await db.execute(sql`
    select id, asset_name, asset_coords as coords, boundary from public.assets
    where organization_id = ${orgId} and id = any(${sql.raw(`array[${ids.map((i) => `'${i.replace(/[^0-9a-f-]/gi, "")}'`).join(",")}]::uuid[]`)})
      and (asset_coords is not null or boundary is not null)`)) as unknown as { id: string; asset_name: string; coords: unknown; boundary: unknown }[];
  return new Map(
    res.map((a) => {
      const b = (typeof a.boundary === "string" ? JSON.parse(a.boundary) : a.boundary) as GeoPolygon | null;
      const ring = b?.coordinates?.[0]?.length && b.coordinates[0].length >= 3 ? b.coordinates[0] : null;
      return [a.id, { name: a.asset_name, coords: coordsOf(a.coords), ring }];
    }),
  );
}

// A point inside the outline: its centroid when that is inside (convex, most buildings), else the vertex average,
// else the first vertex.
export function interiorPoint(ring: [number, number][]): [number, number] {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x0, y0] = ring[j]!, [x1, y1] = ring[i]!;
    const f = x0 * y1 - x1 * y0;
    a += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  if (a !== 0) {
    const c: [number, number] = [cx / (3 * a), cy / (3 * a)];
    if (inRing(c[0], c[1], ring)) return c;
  }
  const avg: [number, number] = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  return inRing(avg[0], avg[1], ring) ? avg : ring[0]!;
}

// The n-th of several assets sharing one outline: a sunflower spiral around its interior point, kept inside the outline.
export function spreadInside(ring: [number, number][], n: number): { lat: number; lng: number } {
  const [cx, cy] = interiorPoint(ring);
  if (n === 0) return { lat: cy, lng: cx };
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  const step = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 0.09;
  // the n-th spiral point that falls inside (k = 0 is the interior point itself)
  for (let k = 1, found = 0; k < 40 * (n + 10); k++) {
    const r = step * Math.sqrt(k), th = k * 2.399963229728653;
    const x = cx + r * Math.cos(th), y = cy + r * Math.sin(th);
    if (inRing(x, y, ring) && ++found === n) return { lat: y, lng: x };
  }
  return { lat: cy, lng: cx };
}

function build(list: Row[], ups: Map<string, Up>): { assets: Asset[]; locations: Record<string, AssetLocation> } {
  const byId = new Map<string, Asset>();
  const locations: Record<string, AssetLocation> = {};
  const shared = new Map<string, number>(); // outlined ancestor -> assets placed in it so far
  for (const r of list) {
    let a = byId.get(r.asset_id);
    if (!a) {
      a = { id: r.asset_id, name: r.asset_name, deviceId: r.device_id, devEui: r.dev_eui ?? undefined, sensors: [] };
      byId.set(r.asset_id, a);
      const icon = r.map_icon ? { icon: r.map_icon } : {};
      const own = coordsOf(r.coords);
      if (own) locations[r.asset_id] = { ...own, ...icon };
      else {
        // nearest first: ancestors are stored root first
        for (const id of [...(r.ancestors ?? [])].reverse()) {
          const up = ups.get(id);
          if (!up) continue;
          if (up.coords) {
            locations[r.asset_id] = { ...up.coords, via: up.name, ...icon };
            break;
          }
          if (up.ring) {
            const n = shared.get(id) ?? 0;
            shared.set(id, n + 1);
            locations[r.asset_id] = { ...spreadInside(up.ring, n), via: up.name, ...icon };
            break;
          }
        }
      }
    }
    a.sensors.push({ id: r.sensor_id, type: r.sensor_type });
  }
  return { assets: [...byId.values()], locations };
}

export async function listMapAssets(orgId: string, scope: DeviceScope | null = null) {
  const list = await rows(orgId, undefined, scope);
  return build(list, await ancestorsOf(orgId, list));
}

export async function getMapAsset(orgId: string, assetId: string, scope: DeviceScope | null = null): Promise<Asset | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(assetId)) return undefined;
  const list = await rows(orgId, assetId, scope);
  return build(list, await ancestorsOf(orgId, list)).assets[0];
}
