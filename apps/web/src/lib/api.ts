import { queryOptions } from "@tanstack/react-query";
import type { SensorReadings, SensorsResponse, SensorType } from "@zc8/types";
import { API_URL } from "@/lib/host";
import { writeHappened } from "@/lib/query-client";
import { askAdminVerify } from "@/lib/admin-verify";

// Single SPA now -- no more Server/Client Component split, so no more
// API_INTERNAL_URL (that was only ever for server-side fetches reaching the
// api service's Docker-internal address; everything here runs in the
// browser). VITE_API_URL is this app's own build-time-inlined client env var
// (same role NEXT_PUBLIC_API_URL played).
export { API_URL };

// Every call to apps/api goes through this: credentials "include" sends the Better Auth session
// cookie cross-origin (web and API are different hosts), which the API's data routes now require
// (apps/api/src/access/guard.ts). A plain fetch() would arrive anonymous and get 401/404.
// A successful write (POST/PUT/PATCH/DELETE) refreshes what's on screen (lib/query-client.ts), except calls that only
// read through a POST: the data lake's SQL, exports, or any call made with `readOnly: true` (a query must never be a
// "write", or refreshing would re-run it forever).
const READ_POSTS = [/\/lake\/sql$/, /\/export(\?|$)/];
// The org the page is on (/{org}/...): routes without an :org use it (D119 -- a shared org can't be the session's active
// org). The API only honours it among the person's own orgs.
const pageOrg = () => (typeof window === "undefined" ? null : /^\/([a-z0-9][a-z0-9-]{0,62})(\/|$)/.exec(window.location.pathname)?.[1] ?? null);

export async function apiFetch(input: string, init: RequestInit & { readOnly?: boolean } = {}): Promise<Response> {
  const { readOnly, ...rest } = init;
  const org = pageOrg();
  const headers = new Headers(rest.headers);
  if (org && !headers.has("x-zc8-org")) headers.set("x-zc8-org", org);
  let res = await fetch(input, { ...rest, headers, credentials: "include" });
  // D122: a platform-admin action that needs a newer code: ask for one, then send it again (once)
  if (res.status === 403 && !(rest.body instanceof ReadableStream)) {
    const code = await res
      .clone()
      .json()
      .then((b: { code?: string }) => b?.code)
      .catch(() => undefined);
    if (code === "ADMIN_VERIFY_REQUIRED" && (await askAdminVerify())) res = await fetch(input, { ...rest, headers, credentials: "include" });
  }
  const method = (rest.method ?? "GET").toUpperCase();
  if (res.ok && !readOnly && method !== "GET" && method !== "HEAD" && !READ_POSTS.some((r) => r.test(input.split("#")[0]!))) writeHappened();
  return res;
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await apiFetch(`${API_URL}${path}`);
  if (!res.ok) throw new Error(`${path} responded ${res.status}`);
  return res.json() as Promise<T>;
}

// staleTime 30s -- same freshness window the old `next: { revalidate: 30 }`
// gave these fetches; TanStack Query's own cache does the job here instead.
export const energySensorsQuery = queryOptions({
  queryKey: ["energy", "sensors"],
  queryFn: () => fetchJson<SensorsResponse>("/api/energy/sensors"),
  staleTime: 30_000,
});

export const waterSensorsQuery = queryOptions({
  queryKey: ["water", "sensors"],
  queryFn: () => fetchJson<SensorsResponse>("/api/water/sensors"),
  staleTime: 30_000,
});

export const restaurantsQuery = queryOptions({
  queryKey: ["restaurant", "sensors"],
  queryFn: () => fetchJson<SensorsResponse>("/api/restaurant/sensors"),
  staleTime: 30_000,
});

// Exposed as a plain function too (not just the queryOptions below) - SensorInfoWindow (part of
// the unreachable SensorMap tree, see src/features/maps/SensorMap.tsx's own comment) needs one
// fetch per sensor inside a loop, which can't go through a hook-based useQuery call.
export function fetchSensorReadings(deviceId: string, type: SensorType, limit = 1): Promise<SensorReadings> {
  return fetchJson<SensorReadings>(`/api/${type}/sensors/${deviceId}/readings?limit=${limit}`);
}

export const sensorReadingsQuery = (deviceId: string, type: SensorType, limit = 1) =>
  queryOptions({
    queryKey: ["sensor-readings", type, deviceId, limit],
    queryFn: () => fetchSensorReadings(deviceId, type, limit),
    staleTime: 30_000,
  });

// A one-off download action, not a query -- no caching makes sense for a report PDF.
export async function getRestaurantReport(deviceId: string, date: Date = new Date()): Promise<Blob | undefined> {
  try {
    const query = new URLSearchParams({ date: `${date}` }).toString();
    const response = await apiFetch(`${API_URL}/api/reports/${deviceId}?${query}`);
    return await response.blob();
  } catch (error) {
    console.error("Failed to get the report PDF:", error);
  }
}
