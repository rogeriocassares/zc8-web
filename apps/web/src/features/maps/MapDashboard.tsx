import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Cctv, ListTree, Loader2, MapPin, Save, Waypoints, Wrench, X } from "lucide-react";
import { groupByPlace } from "@zc8/assets";
import type { MapAsset } from "@zc8/assets/types";
import { subjectToken } from "@zc8/types";
import { Button } from "@/components/ui/button";
import { meContextQuery } from "@/lib/me-context";
import { tvCall, mapStreamsQuery, type MapStream } from "@/lib/tvs";
import { mapBuildingsQuery, outlinesQuery, pathTo, placesCall, type Place } from "@/lib/places";
import { flowUid, flowValuesQuery, flowsQuery, saveFlows, type EnergyMetric, type FlowDesign } from "@/lib/flows";
import { StreamFeed } from "@/features/tvs/StreamFeed";
import { PIN_HEX, facilitiesMapQuery, type MapPin as RequestPin } from "@/lib/facilities";
import { FlowEditorPanel } from "@/features/flows/flow-parts";
import { PART_RETRY, everyOrRetry } from "@/lib/part-retry";
import { fmtDateTime, t } from "@/i18n";
import { useAssetTimeseries } from "./use-asset-timeseries";
import { GlassPanel } from "./glass";
import { SeriesCharts } from "./SeriesCharts";
import { SeriesKpis } from "./SeriesKpis";
import { DeviceCommandsSection } from "@/features/devices/DeviceCommands";
import { AssetMap } from "./AssetMap";
import { LayerChips, type LayerKey, type Layers } from "./LayerPanel";
import { PlaceNav } from "./PlaceNav";
import { orgOpeningFocus, placeFocus, viewerHasDefault, type MapFocus } from "./place-focus";
import { BuildingDevices } from "./BuildingDevices";
import { MapPlan } from "./MapPlan";
import { heatSpots } from "./heat";
import { PLACE_METRICS, type PlaceMetric } from "@zc8/types";
import { liveQuery as placesLiveQuery, overviewQuery as placesOverviewQuery } from "@/lib/places";
import { useLiveMap } from "./use-live-map";
import { groupsQuery } from "@/lib/groups";

// The sensor map (DECISIONS.md D15/D28): one map, several layers -- sensors (filterable by
// sensor_type, shining on live NATS readings), energy and water flows (designed here by
// owners/admins), security cameras (placed by dragging; click one to watch it in a side panel), and
// live vehicles/drones moving with their reported latitude/longitude, and Facilities service requests
// (D44: red = waiting, yellow = being worked on, green = resolved lately; "Report a problem here").

const LAYER_STORE = "zc8.map.layers";
const ALL_ON: Layers = { sensors: true, energy: true, water: true, cameras: true, vehicles: true, buildings: true, requests: true, heat: false };

function loadLayers(): Layers {
  try {
    return { ...ALL_ON, ...(JSON.parse(localStorage.getItem(LAYER_STORE) ?? "{}") as Partial<Layers>) };
  } catch {
    return ALL_ON;
  }
}

export function MapDashboard({
  apiKey,
  mapId,
  assets,
  assetsStatus = "ready",
  onRetryAssets,
  org,
}: {
  apiKey: string;
  mapId: string;
  assets: MapAsset[];
  // The page draws the map before the asset list arrives (routes/$org/maps.tsx).
  assetsStatus?: "loading" | "error" | "ready";
  onRetryAssets?: () => void;
  org: string;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: me } = useQuery(meContextQuery);
  const myOrg = me?.orgs.find((o) => o.slug === org);
  const orgAdmin = me?.user.platformRole === "admin" || myOrg?.role === "owner" || myOrg?.role === "admin";
  const hasFlows = !!myOrg?.apps.includes("flows");
  const hasFacilities = !!myOrg?.apps.includes("facilities");
  const hasTelemetry = !!myOrg?.teams.some((tm) => tm.apps.includes("telemetry"));
  const memberTeams = useMemo(() => (myOrg?.teams ?? []).filter((tm) => tm.isMember).map((tm) => tm.id), [myOrg]);

  // Layers load after the base map has drawn (AssetMap's onReady): their requests, the NATS live
  // feed and hundreds of markers used to compete with Google's own script/tiles on first paint.
  const [mapReady, setMapReady] = useState(false);
  // A failed layer retries itself every 30 s (and has a reload button in the layer panel); the
  // others keep working and the page is never reloaded.
  const camerasQ = useQuery({ ...mapStreamsQuery(org), enabled: mapReady, ...PART_RETRY, refetchInterval: everyOrRetry(false) });
  const buildingsQ = useQuery({ ...mapBuildingsQuery(org), enabled: mapReady, ...PART_RETRY, refetchInterval: everyOrRetry(false) });
  // D94: sites', buildings' and outdoor areas' outlines (drawn in Places)
  const outlinesQ = useQuery({ ...outlinesQuery(org), enabled: mapReady, ...PART_RETRY });
  const requestsQ = useQuery({ ...facilitiesMapQuery(org), enabled: mapReady && hasFacilities, ...PART_RETRY, refetchInterval: everyOrRetry(60_000) });
  const cameras = useMemo(() => camerasQ.data ?? [], [camerasQ.data]);
  const buildings = useMemo(() => buildingsQ.data ?? [], [buildingsQ.data]);
  const requestMap = requestsQ.data;
  const requestPins = requestMap?.pins ?? [];
  const [requestId, setRequestId] = useState<string | null>(null);
  const flowsQ = useQuery({ ...flowsQuery(org), enabled: mapReady && hasFlows, ...PART_RETRY, refetchInterval: everyOrRetry(false) });
  // D135: the Energy flow's chips (voltage / current / power), remembered per viewer
  const [energyMetric, setEnergyMetric] = useState<EnergyMetric>(() => {
    try {
      const v = localStorage.getItem("zc8.map.energyMetric");
      return v === "vi" || v === "voltage" || v === "current" ? "vi" : "power";
    } catch {
      return "power";
    }
  });
  const flowValuesQ = useQuery({ ...flowValuesQuery(org, energyMetric), enabled: mapReady && hasFlows, ...PART_RETRY, refetchInterval: everyOrRetry(30_000) });
  const flowData = flowsQ.data;
  const flowValues = useMemo(() => flowValuesQ.data ?? {}, [flowValuesQ.data]);

  const [layers, setLayers] = useState<Layers>(loadLayers);
  // the Heat layer: places colored by a metric (Places' overview + latest values; read only while it is on)
  const [heatMetric, setHeatMetric] = useState<string>(() => {
    try {
      return localStorage.getItem("zc8.map.heatMetric") || "temperature";
    } catch {
      return "temperature";
    }
  });
  // D136: the place tree feeds the navigator (left panel) and the Heat layer
  const heatOv = useQuery({ ...placesOverviewQuery(org), enabled: mapReady, ...PART_RETRY });
  const [buildingId, setBuildingId] = useState<string | null>(null);
  const heatLive = useQuery({ ...placesLiveQuery(org), enabled: mapReady && (layers.heat || !!buildingId) });
  const heat = useMemo(() => {
    if (!layers.heat || !heatOv.data) return null;
    const metric = PLACE_METRICS.find((m) => m.key === heatMetric) ?? PLACE_METRICS[0]!;
    return { metric: metric as PlaceMetric, spots: heatSpots(metric as PlaceMetric, heatOv.data.places, heatOv.data.devices, heatLive.data) };
  }, [layers.heat, heatOv.data, heatLive.data, heatMetric]);
  const [typeFilter, setTypeFilter] = useState<string[]>([]);
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [cameraId, setCameraId] = useState<string | null>(null);
  const [editing, setEditing] = useState<"flows" | "cameras" | "report" | null>(null);
  const [draft, setDraft] = useState<FlowDesign | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [placingNode, setPlacingNode] = useState(false);
  const [placingCamera, setPlacingCamera] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // D136: the navigator -- the place picked (inside the open building, or any place), shown or hidden, where the camera goes
  const [navPlaceId, setNavPlaceId] = useState<string | null>(null);
  const [navOpen, setNavOpen] = useState(() => typeof window === "undefined" || window.innerWidth >= 1024);
  const [focus, setFocus] = useState<MapFocus | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(LAYER_STORE, JSON.stringify(layers));
    } catch {
      // per-viewer convenience only
    }
  }, [layers]);

  // Live feed: device token -> asset name, for vehicle labels.
  const labels = useMemo(() => new Map(assets.map((a) => [subjectToken(a.deviceId), a.name])), [assets]);
  const live = useLiveMap({ orgId: myOrg?.id, teamIds: memberTeams, can: mapReady && hasTelemetry, labels });

  const sensorTypes = useMemo(() => {
    const n = new Map<string, number>();
    for (const a of assets) for (const s of a.sensors) n.set(s.type, (n.get(s.type) ?? 0) + 1);
    return [...n].map(([type, count]) => ({ type, count })).sort((a, b) => a.type.localeCompare(b.type));
  }, [assets]);
  // Groups (D58) the viewer may see: a device group matches by device, an asset group by asset, a sensor group by sensor.
  const groups = useQuery({ ...groupsQuery(org), staleTime: 60_000 }).data?.groups ?? [];
  const group = groups.find((g) => g.id === groupFilter) ?? null;
  const shownAssets = useMemo(() => {
    if (!layers.sensors) return [];
    let out = typeFilter.length ? assets.filter((a) => a.sensors.some((s) => typeFilter.includes(s.type))) : assets;
    if (group) {
      const m = new Set(group.members);
      out = out.filter((a) => (group.kind === "device" ? m.has(a.deviceId) : group.kind === "asset" ? m.has(a.id) : a.sensors.some((s) => m.has(s.id))));
    }
    return out;
  }, [assets, layers.sensors, typeFilter, group]);
  // D136: a device inside a building with a map pin is grouped into that pin (its count shows on it); the open building
  // shows its own devices again, spread inside it
  const pinned = useMemo(() => new Set(buildings.map((b) => b.id)), [buildings]);
  const buildingCounts = useMemo(() => {
    const per = new Map<string, Set<string>>();
    for (const a of shownAssets) if (a.buildingId && pinned.has(a.buildingId)) per.set(a.buildingId, (per.get(a.buildingId) ?? new Set()).add(a.deviceId));
    return new Map([...per].map(([id, ds]) => [id, ds.size]));
  }, [shownAssets, pinned]);
  const onMap = useMemo(() => shownAssets.filter((a) => !a.buildingId || !pinned.has(a.buildingId) || a.buildingId === buildingId), [shownAssets, pinned, buildingId]);
  const places = useMemo(() => groupByPlace(onMap), [onMap]);
  const allPlaces = useMemo(() => groupByPlace(assets), [assets]);
  const asset = assets.find((a) => a.id === selectedId) ?? null;
  const place = allPlaces.find((p) => p.assets.some((a) => a.id === selectedId)) ?? null;
  const { data, loading, error: seriesError } = useAssetTimeseries(selectedId);

  // A live reading from the selected asset's device reloads its charts (at most every 15 s).
  const lastReload = useRef(0);
  const selectedPulse = asset ? live.pulses.get(subjectToken(asset.deviceId)) : undefined;
  useEffect(() => {
    if (!selectedPulse || !selectedId || selectedPulse - lastReload.current < 15_000) return;
    lastReload.current = selectedPulse;
    void queryClient.invalidateQueries({ queryKey: ["asset-timeseries", selectedId] });
  }, [selectedPulse, selectedId, queryClient]);

  const design = draft ?? flowData?.design ?? null;
  const flows = useMemo(() => {
    if (!design || (!layers.energy && !layers.water && editing !== "flows")) return null;
    const edges = design.edges.filter((e) => editing === "flows" || layers[e.layer]);
    const used = new Set(edges.flatMap((e) => [e.from, e.to]));
    return { nodes: editing === "flows" ? design.nodes : design.nodes.filter((n) => used.has(n.id)), edges, values: flowValues };
  }, [design, layers, editing, flowValues]);

  const visibleCameras = layers.cameras || editing === "cameras" ? cameras : [];
  const camera = cameras.find((c) => c.id === cameraId) ?? null;
  const placeCameras = place ? cameras.filter((c) => c.assetId && place.assets.some((a) => a.id === c.assetId)) : [];

  const building = buildings.find((b) => b.id === buildingId) ?? null;
  const placeList = useMemo(() => heatOv.data?.places ?? [], [heatOv.data]);
  const rootPlace = placeList.find((p) => p.id === buildingId) ?? null;
  const navPlace = placeList.find((p) => p.id === navPlaceId) ?? rootPlace;
  // devices shown on the map per place, itself and everything below it
  const navCounts = useMemo(() => {
    const per = new Map<string, Set<string>>();
    const byId = new Map(placeList.map((p) => [p.id, p]));
    for (const a of shownAssets)
      for (let cur = a.placeId ? byId.get(a.placeId) : undefined, i = 0; cur && i < 12; cur = cur.parentId ? byId.get(cur.parentId) : undefined, i++) per.set(cur.id, (per.get(cur.id) ?? new Set()).add(a.deviceId));
    return new Map([...per].map(([id, ds]) => [id, ds.size]));
  }, [shownAssets, placeList]);
  const flyTo = (id: string) => {
    const f = placeFocus(placeList, id);
    if (f) setFocus({ ...f, key: Date.now() });
  };
  // a place picked (navigator or a building pin): its building opens (or the place itself, outside buildings), the map flies there
  const pickPlace = (p: Place) => {
    const b = pathTo(placeList, p.id).find((x) => x.kind === "building");
    setBuildingId(b?.id ?? p.id);
    setNavPlaceId(p.id);
    setSelectedId(null);
    setCameraId(null);
    setRequestId(null);
    flyTo(p.id);
  };
  // D144: the map opens on the organization's view (its first site's saved view) unless this viewer set their own default
  const [opened, setOpened] = useState(false);
  if (!opened && placeList.length) {
    setOpened(true);
    const f = viewerHasDefault() ? null : orgOpeningFocus(placeList);
    if (f) setFocus({ ...f, key: -1, instant: true }); // set while rendering, once the places arrive
  }
  // D144: the picked place's map view -- its editors save the camera as the organization's view of it
  const placeView = navPlace?.canEdit
    ? {
        name: navPlace.code ? `${navPlace.code} · ${navPlace.name}` : navPlace.name,
        onSave: async (mode: "2d" | "3d", view: object) => {
          await placesCall(org, "PUT", `/${navPlace.id}/map-view`, { [mode]: view });
          await queryClient.invalidateQueries({ queryKey: placesOverviewQuery(org).queryKey });
        },
      }
    : null;
  // D139: the engineering plan of the picked place, or of the nearest place above it that has one (a room -> its floor)
  const planFor = useMemo(() => {
    if (!navPlace || !heatOv.data) return null;
    for (const p of pathTo(placeList, navPlace.id).reverse()) {
      const plan = heatOv.data.plans.find((x) => x.assetId === p.id);
      if (plan) return { host: p, plan };
    }
    return null;
  }, [navPlace, heatOv.data, placeList]);
  const [planOpen, setPlanOpen] = useState(false);
  const closeRoot = () => (setBuildingId(null), setNavPlaceId(null), setSelectedId(null));
  const inRoot = !!asset && !!buildingId && (asset.buildingId === buildingId || (!!asset.placeId && pathTo(placeList, asset.placeId).some((x) => x.id === buildingId)));
  const request = requestPins.find((r) => r.id === requestId) ?? null;
  // A layer whose load failed stays listed (with its reload button) even if it would be hidden empty.
  const available: LayerKey[] = [
    "sensors",
    ...(buildings.length || buildingsQ.isError ? (["buildings"] as const) : []),
    ...(hasFlows ? (["energy", "water"] as const) : []),
    ...(cameras.length || orgAdmin || camerasQ.isError ? (["cameras"] as const) : []),
    ...(hasFacilities ? (["requests"] as const) : []),
    "vehicles",
    "heat",
  ];

  type Q = { isPending: boolean; isError: boolean; isFetching: boolean; data: unknown; refetch: () => unknown; fetchStatus: string };
  const state = (...qs: Q[]) => ({
    loading: qs.some((q) => q.isPending && q.fetchStatus === "fetching"),
    failed: qs.some((q) => q.isError && q.data === undefined),
    busy: qs.some((q) => q.isFetching),
    retry: () => qs.filter((q) => q.isError).forEach((q) => void q.refetch()),
  });
  const layerStatus = {
    sensors: { loading: assetsStatus === "loading", failed: assetsStatus === "error", retry: onRetryAssets },
    buildings: state(buildingsQ),
    cameras: state(camerasQ),
    requests: state(requestsQ),
    energy: state(flowsQ, flowValuesQ),
    water: state(flowsQ, flowValuesQ),
    heat: state(heatOv),
  };

  const saveDesign = useMutation({
    mutationFn: () => saveFlows(org, draft!),
    onMutate: () => setError(null),
    onSuccess: () => {
      setDraft(null);
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: ["flows", org] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
  });
  const moveCamera = useMutation({
    mutationFn: ({ cam, lat, lng }: { cam: MapStream; lat: number | null; lng: number | null }) => tvCall(org, undefined, "PATCH", cam.id, { lat, lng }),
    onMutate: () => setError(null),
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["cameras", org] }),
  });
  const patchDesign = (fn: (d: FlowDesign) => FlowDesign) => setDraft(fn(draft ?? flowData?.design ?? { nodes: [], edges: [] }));

  const ACTIONS = (
    <>
      {!editing && (hasFacilities || (hasFlows && orgAdmin && !flowData?.generated)) && (
          <>
            {hasFacilities && (
              <Button size="sm" variant="secondary" className="h-8 shrink-0 rounded-full bg-white text-gray-700 shadow-md hover:bg-gray-50" onClick={() => (setEditing("report"), setSelectedId(null), setCameraId(null), closeRoot(), setRequestId(null))}>
                <Wrench className="size-4" /> {t("facilities.map.report")}
              </Button>
            )}
            {hasFlows && orgAdmin && !flowData?.generated && (
              <Button size="sm" variant="secondary" className="h-8 shrink-0 rounded-full bg-white text-gray-700 shadow-md hover:bg-gray-50" onClick={() => (setEditing("flows"), setDraft(flowData?.design ?? { nodes: [], edges: [] }))}>
                <Waypoints className="size-4" /> {t("map.editFlows")}
              </Button>
            )}
          </>
        )}
    </>
  );

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div className="absolute inset-0">
        <AssetMap
          apiKey={apiKey}
          mapId={mapId}
          onReady={() => setMapReady(true)}
          places={places}
          selectedAssetId={selectedId}
          onSelectAsset={(id) => {
            setSelectedId(id);
            if (id) setCameraId(null);
            // D136: a device of the open building keeps it open (its charts show in the building's panel)
            const a = id ? assets.find((x) => x.id === id) : null;
            if (id && a?.buildingId !== buildingId) {
              setBuildingId(null);
              setNavPlaceId(null);
            }
            if (id) setRequestId(null);
          }}
          pulses={live.pulses}
          now={live.now}
          cameras={visibleCameras}
          selectedCameraId={cameraId}
          onSelectCamera={(id) => {
            setCameraId(id);
            if (id) setSelectedId(null);
            setBuildingId(null);
            if (id) setRequestId(null);
          }}
          buildings={buildings.filter((b) => layers.buildings || buildingCounts.has(b.id))}
          outlines={layers.buildings ? (outlinesQ.data ?? []) : []}
          selectedBuildingId={buildingId}
          onSelectBuilding={(id) => {
            const p = id ? placeList.find((x) => x.id === id) : null;
            if (p) return pickPlace(p);
            setBuildingId(id);
            setNavPlaceId(id);
            if (id) {
              setSelectedId(null);
              setCameraId(null);
              setRequestId(null);
              const b = buildings.find((x) => x.id === id);
              if (b) setFocus({ key: Date.now(), lat: b.coords.latitude, lng: b.coords.longitude, zoom: 19 });
            }
          }}
          focus={focus}
          placeView={editing ? null : placeView}
          buildingCounts={buildingCounts}
          requests={layers.requests && editing !== "report" ? requestPins : []}
          selectedRequestId={requestId}
          onSelectRequest={(id) => {
            setRequestId(id);
            if (id) {
              setSelectedId(null);
              setCameraId(null);
              setBuildingId(null);
            }
          }}
          flows={flows}
          vehicles={layers.vehicles ? live.vehicles : []}
          heat={heat}
          editing={editing}
          selectedNodeId={selectedNode}
          onSelectNode={setSelectedNode}
          onMoveNode={(id, lat, lng) => patchDesign((d) => ({ ...d, nodes: d.nodes.map((n) => (n.id === id ? { ...n, lat, lng } : n)) }))}
          onMoveCamera={(id, lat, lng) => {
            const cam = cameras.find((c) => c.id === id);
            if (cam) moveCamera.mutate({ cam, lat, lng });
          }}
          onMapClick={(lat, lng) => {
            if (editing === "flows" && placingNode) {
              const label = prompt(t("flows.nodeName"));
              if (label) patchDesign((d) => ({ ...d, nodes: [...d.nodes, { id: flowUid("n"), label, kind: "building", lat, lng }] }));
              setPlacingNode(false);
            } else if (editing === "report") {
              setEditing(null);
              void navigate({ to: "/$org/facilities", params: { org }, search: { new: true, lat: Number(lat.toFixed(7)), lng: Number(lng.toFixed(7)) } as never });
            } else if (editing === "cameras" && placingCamera) {
              const cam = cameras.find((c) => c.id === placingCamera);
              if (cam) moveCamera.mutate({ cam, lat, lng });
              setPlacingCamera(null);
            }
          }}
        />
      </div>

      {assetsStatus !== "ready" && (
        <div className="absolute left-1/2 top-3 z-20 -translate-x-1/2">
          <div role="status" className="flex items-center gap-3 rounded-full border border-white/40 bg-white/90 px-4 py-2 text-sm text-gray-700 shadow-lg backdrop-blur">
            {assetsStatus === "loading" ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t("maps.loadingAssets")}
              </>
            ) : (
              <>
                <span>{t("maps.assetsFailed")}</span>
                <Button size="sm" variant="outline" onClick={onRetryAssets}>
                  {t("maps.retry")}
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {/* D136: the layers as chips across the top, as in Google Maps */}
      <div className="pointer-events-none absolute inset-x-3 top-3 z-30">
        <LayerChips
          layers={layers}
          onLayers={setLayers}
          available={available}
          counts={{ requests: requestPins.length, buildings: buildings.length, sensors: new Set(shownAssets.map((a) => a.deviceId)).size, cameras: cameras.filter((c) => c.lat !== null).length, vehicles: live.vehicles.length, energy: design?.edges.filter((e) => e.layer === "energy").length, water: design?.edges.filter((e) => e.layer === "water").length }}
          sensorTypes={sensorTypes}
          typeFilter={typeFilter}
          onTypeFilter={setTypeFilter}
          groups={groups.filter((g) => g.members.length)}
          groupFilter={groupFilter}
          onGroupFilter={setGroupFilter}
          status={layerStatus}
          heatMetric={heatMetric}
          onHeatMetric={(k) => {
            setHeatMetric(k);
            try {
              localStorage.setItem("zc8.map.heatMetric", k);
            } catch {
              /* not remembered */
            }
          }}
          energyMetric={energyMetric}
          onEnergyMetric={(m) => {
            setEnergyMetric(m);
            try {
              localStorage.setItem("zc8.map.energyMetric", m);
            } catch {
              /* not remembered */
            }
          }}
          heatNote={heat ? (heat.spots.length ? t("map.heatNote", { n: heat.spots.length }) : t("map.heatNone")) : null}
          actions={ACTIONS}
        />
      </div>

      <div className="pointer-events-none absolute left-1/2 top-14 z-10 flex -translate-x-1/2 flex-col items-center gap-2">
        {editing === "report" && (
          <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-red-600 px-3 py-1 text-xs text-white shadow">
            {t("facilities.map.clickToReport")}
            <button type="button" onClick={() => setEditing(null)} aria-label={t("common.cancel")}>
              <X className="size-3.5" />
            </button>
          </div>
        )}
        {(placingNode || placingCamera) && <div className="pointer-events-auto rounded-full bg-primary px-3 py-1 text-xs text-primary-foreground shadow">{t("flows.clickToPlace")}</div>}
        {error && <div className="pointer-events-auto max-w-80 rounded-lg bg-destructive px-3 py-1.5 text-xs text-white shadow">{error}</div>}
      </div>

      {editing === "flows" && flowData && (
        <aside className="absolute bottom-20 right-3 top-16 z-10 w-80 overflow-y-auto rounded-xl border bg-card p-4 shadow-xl">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-semibold">
              <Waypoints className="size-4 text-primary" /> {t("map.editFlows")}
            </h2>
            <div className="flex gap-1">
              <Button size="sm" variant="outline" onClick={() => (setEditing(null), setDraft(null), setPlacingNode(false))} aria-label={t("common.cancel")}>
                <X className="size-4" />
              </Button>
              <Button size="sm" disabled={saveDesign.isPending || !draft} onClick={() => saveDesign.mutate()}>
                <Save className="size-4" /> {t("common.save")}
              </Button>
            </div>
          </div>
          <p className="mb-3 text-xs text-muted-foreground">{t("map.editFlowsHelp")}</p>
          <FlowEditorPanel
            data={flowData}
            design={design ?? { nodes: [], edges: [] }}
            patch={patchDesign}
            selected={selectedNode}
            setSelected={setSelectedNode}
            placing={placingNode}
            setPlacing={setPlacingNode}
          />
        </aside>
      )}

      {editing === "cameras" && (
        <aside className="absolute bottom-20 right-3 top-16 z-10 w-80 overflow-y-auto rounded-xl border bg-card p-4 shadow-xl">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-semibold">
              <Cctv className="size-4 text-primary" /> {t("map.placeCameras")}
            </h2>
            <Button size="sm" variant="outline" onClick={() => (setEditing(null), setPlacingCamera(null))}>
              {t("common.close")}
            </Button>
          </div>
          <p className="mb-3 text-xs text-muted-foreground">{t("map.placeCamerasHelp")}</p>
          <ul className="divide-y text-sm">
            {cameras
              .filter((c) => c.canManage)
              .map((c) => (
                <li key={c.id} className="flex items-center gap-2 py-2">
                  <span className={`size-2.5 shrink-0 rounded-full ${c.lat !== null ? "bg-pink-500" : "bg-muted-foreground/40"}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{c.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{c.lat !== null ? t("map.onMap") : t("map.notPlaced")}</span>
                  </span>
                  <Button size="xs" variant={placingCamera === c.id ? "default" : "outline"} onClick={() => setPlacingCamera(placingCamera === c.id ? null : c.id)}>
                    <MapPin className="size-3" /> {t("map.place")}
                  </Button>
                  {c.lat !== null && (
                    <Button size="xs" variant="ghost" onClick={() => moveCamera.mutate({ cam: c, lat: null, lng: null })}>
                      {t("common.remove")}
                    </Button>
                  )}
                </li>
              ))}
          </ul>
        </aside>
      )}

      {/* D136: the navigator -- the whole place tree, or the open building's floors and rooms */}
      {!editing && placeList.length > 0 && !(asset && !inRoot) && (navOpen ? (
        <div className="pointer-events-none absolute inset-x-2 bottom-2 top-1/2 z-10 flex flex-col max-lg:pointer-events-auto lg:bottom-20 lg:left-3 lg:right-auto lg:top-16 lg:w-[240px] xl:w-[260px] 2xl:w-[280px]">
          <GlassPanel side="left">
            <PlaceNav
              places={placeList}
              building={rootPlace?.kind === "building" ? rootPlace : null}
              selected={navPlace?.id ?? null}
              counts={navCounts}
              onPick={pickPlace}
              onBack={() => (closeRoot(), setFocus(null))}
              onCollapse={() => setNavOpen(false)}
            />
          </GlassPanel>
        </div>
      ) : (
        <button type="button" onClick={() => setNavOpen(true)} className="pointer-events-auto absolute bottom-8 left-[88px] z-10 flex h-9 items-center lg:left-3 gap-1.5 rounded-full bg-white px-3 text-sm font-medium text-gray-700 shadow-md hover:bg-gray-50 lg:bottom-auto lg:top-16">
          <ListTree className="size-4" /> {rootPlace?.kind === "building" ? rootPlace.name : t("map.nav.title")}
        </button>
      ))}

      {/* D136: an open building (or place): its numbers and devices; a device opens its charts here */}
      {rootPlace && navPlace && !editing && (!asset || inRoot) && (
        <div className="pointer-events-none absolute inset-x-2 bottom-2 top-1/2 z-10 flex flex-col max-lg:pointer-events-auto lg:inset-3 lg:bottom-20 lg:left-auto lg:top-16 lg:w-[300px] xl:w-[330px] 2xl:w-[380px]">
          <GlassPanel side="right">
            {asset && inRoot ? (
              <>
                <div className="flex items-center gap-2 px-4 pt-3">
                  <button type="button" onClick={() => setSelectedId(null)} className="flex items-center gap-1 rounded-full px-2 py-1 text-xs text-sky-100 hover:bg-white/15">
                    <ArrowLeft className="size-3.5" /> {navPlace.name}
                  </button>
                </div>
                <SeriesKpis series={data?.series ?? null} loading={loading} error={seriesError} />
                <SeriesCharts
                  asset={asset}
                  siblings={place?.assets ?? [asset]}
                  placeName={place?.name ?? asset.name}
                  series={data?.series ?? null}
                  loading={loading}
                  error={seriesError}
                  truncated={data?.truncated ?? false}
                  requests={data?.requests ?? []}
                  via={data?.via}
                  onSelectAsset={setSelectedId}
                  onClose={() => setSelectedId(null)}
                />
                <DeviceCommandsSection org={org} deviceId={asset.deviceId} deviceName={asset.name} className="border-t border-white/15 p-4" />
              </>
            ) : (
              <BuildingDevices
                org={org}
                building={rootPlace}
                pin={building}
                place={navPlace}
                places={placeList}
                assets={shownAssets.filter((a) => a.placeId && pathTo(placeList, a.placeId).some((x) => x.id === rootPlace.id))}
                live={heatLive.data}
                pulses={live.pulses}
                now={live.now}
                onSelectAsset={setSelectedId}
                onClose={() => (closeRoot(), setPlanOpen(false))}
                bdevices={heatOv.data?.devices ?? []}
                onPlan={planFor ? () => setPlanOpen(!planOpen) : undefined}
                planOpen={planOpen && !!planFor}
              />
            )}
          </GlassPanel>
        </div>
      )}

      {request && !editing && (
        <div className="pointer-events-none absolute inset-x-2 bottom-2 top-1/2 flex flex-col gap-2 max-lg:pointer-events-auto lg:inset-3 lg:bottom-20 lg:left-auto lg:top-16 lg:w-[300px] xl:w-[330px] 2xl:w-[380px]">
          <GlassPanel side="right">
            <RequestPanel r={request} org={org} onClose={() => setRequestId(null)} />
          </GlassPanel>
        </div>
      )}

      {camera && !editing && (
        <div className="pointer-events-none absolute inset-x-2 bottom-2 top-1/2 flex flex-col gap-2 max-lg:pointer-events-auto lg:inset-3 lg:bottom-20 lg:left-auto lg:top-16 lg:w-[340px] xl:w-[380px] 2xl:w-[440px]">
          <GlassPanel side="right">
            <CameraPanel camera={camera} org={org} onClose={() => setCameraId(null)} />
          </GlassPanel>
        </div>
      )}

      {/* D139: the Plan view, between the side panels */}
      {planOpen && planFor && rootPlace && heatOv.data && !editing && (!asset || inRoot) && (
        <div className="pointer-events-none absolute inset-x-2 top-16 bottom-1/2 z-20 flex lg:bottom-20 lg:left-[276px] lg:right-[320px] xl:left-[296px] xl:right-[350px] 2xl:left-[316px] 2xl:right-[400px]">
          <MapPlan
            ov={heatOv.data}
            live={heatLive.data}
            host={planFor.host}
            plan={planFor.plan}
            selected={navPlace?.id ?? null}
            onRoom={(id) => {
              const p = placeList.find((x) => x.id === id);
              if (p) {
                setNavPlaceId(p.id);
                setSelectedId(null);
              }
            }}
            onDevice={(deviceId) => {
              const a = assets.find((x) => x.deviceId === deviceId);
              if (a) setSelectedId(a.id);
            }}
            onClose={() => setPlanOpen(false)}
          />
        </div>
      )}

      {asset && !inRoot && !editing && (
        <div className="pointer-events-none absolute inset-x-2 bottom-2 top-1/2 flex flex-col gap-2 overflow-y-auto max-lg:pointer-events-auto lg:inset-3 lg:bottom-20 lg:top-16 lg:flex-row lg:justify-between lg:overflow-visible">
          <GlassPanel side="left">
            <SeriesCharts
              asset={asset}
              siblings={place?.assets ?? [asset]}
              placeName={place?.name ?? asset.name}
              series={data?.series ?? null}
              loading={loading}
              error={seriesError}
              truncated={data?.truncated ?? false}
              requests={data?.requests ?? []}
              via={data?.via}
              onSelectAsset={setSelectedId}
              onClose={() => setSelectedId(null)}
            />
            {placeCameras.length > 0 && (
              <div className="space-y-2 px-4 pb-4">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-sky-100/90">
                  <Cctv className="size-3.5" /> {t("map.camerasHere", { n: placeCameras.length })}
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  {placeCameras.map((c) => (
                    <button key={c.id} type="button" onClick={() => (setCameraId(c.id), setSelectedId(null))} className="overflow-hidden rounded-lg border border-white/20 bg-black text-left">
                      <div className="aspect-video">
                        <StreamFeed key={`${c.kind}|${c.url}`} camera={c} />
                      </div>
                      <div className="truncate px-1.5 py-1 text-[11px] text-white">{c.name}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </GlassPanel>
          <GlassPanel side="right">
            <SeriesKpis series={data?.series ?? null} loading={loading} error={seriesError} />
            <DeviceCommandsSection org={org} deviceId={asset.deviceId} deviceName={asset.name} className="border-t border-white/15 p-4" />
          </GlassPanel>
        </div>
      )}
    </div>
  );
}

// A service request opened from its map pin (D44): what, where it stands, the way into Facilities.
function RequestPanel({ r, org, onClose }: { r: RequestPin; org: string; onClose: () => void }) {
  return (
    <div className="space-y-3 p-4 text-white">
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <span className="size-3 shrink-0 rounded-full border border-white" style={{ background: PIN_HEX[r.color] }} /> <span className="truncate">{r.title}</span>
          </h2>
          <p className="text-xs text-sky-100/90">
            <span className="font-mono">{r.code}</span> · {t(`facilities.category.${r.category}`)} · {t(`facilities.priority.${r.priority}`)}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label={t("common.close")} className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-slate-300 bg-slate-900 text-2xl leading-none">
          ×
        </button>
      </header>
      <div className="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm">
        <div className="font-medium">{t(`facilities.status.${r.status}`)}</div>
        <div className="text-xs text-white/70">
          {r.resolvedAt ? t("facilities.map.resolvedAt", { at: fmtDateTime(r.resolvedAt) }) : t("facilities.map.reportedAt", { at: fmtDateTime(r.createdAt) })}
        </div>
      </div>
      <Link to="/$org/facilities" params={{ org }} search={{ request: r.id } as never} className="flex items-center justify-center gap-1.5 rounded-lg border border-white/30 bg-white/10 px-3 py-2 text-sm hover:bg-white/20">
        <Wrench className="size-4" /> {t("facilities.map.open")}
      </Link>
    </div>
  );
}

// A camera opened from its map pin: live view + where it is + the way to the full video wall.
function CameraPanel({ camera, org, onClose }: { camera: MapStream; org: string; onClose: () => void }) {
  return (
    <div className="space-y-3 p-4">
      <header className="flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <span className="size-2.5 animate-pulse rounded-full bg-red-500" /> {camera.name}
          </h2>
          {camera.location && <p className="text-xs text-sky-100/90">{camera.location}</p>}
        </div>
        <button type="button" onClick={onClose} aria-label={t("common.close")} className="inline-flex size-9 items-center justify-center rounded-full border border-slate-300 bg-slate-900 text-2xl leading-none text-white">
          ×
        </button>
      </header>
      <div className="aspect-video overflow-hidden rounded-xl bg-black">
        <StreamFeed key={`${camera.kind}|${camera.url}`} camera={camera} />
      </div>
      <Link to="/$org/tvs" params={{ org }} search={{ team: camera.team ?? undefined }} className="flex items-center justify-center gap-1.5 rounded-lg border border-white/30 bg-white/10 px-3 py-2 text-sm text-white hover:bg-white/20">
        <Cctv className="size-4" /> {t("map.openWall")}
      </Link>
    </div>
  );
}
