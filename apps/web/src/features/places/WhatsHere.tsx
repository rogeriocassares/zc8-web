// What's here (a place's page): the equipment that stands here, the devices installed here and the measurement points
// here (with their meters) -- each with Remove / Uninstall -- and "+ Add here": one search over the organization's
// equipment and devices (the ones in no place first). Go to the room, say what is in it. Equipment moves through its
// placement (history kept, PUT /assets/:id/placement); devices through the one installation route (D100).
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cpu, Gauge, Plus, Wrench, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { registryFetch } from "@/features/registry/api";
import { installDevice } from "@/features/registry/install";
import { PointsIn } from "@/features/registry/Points";
import { typeLabel } from "@/features/inventory/type-label";
import { assetsQuery, deviceLabel, devicesQuery, pathOf, type Node } from "./here";
import { MeasuresPicker } from "@/features/registry/MeasuresPicker";
import { initialMeasures, installArgs, type Measures } from "@/features/registry/measures";
import type { Device } from "@/features/registry/types";

// + Meter on a piece of equipment: a device (the ones not installed first) and what it measures there (D127).
function AddMeter({ equipment, points, devices, byId, busy, onInstall }: { equipment: Node; points: Node[]; devices: Device[]; byId: Map<string, Node>; busy: boolean; onInstall: (d: Device, m: Measures) => void }) {
  const [deviceId, setDeviceId] = useState("");
  const [m, setM] = useState<Measures>(() => initialMeasures(equipment, points));
  const list = [...devices].filter((d) => d.kind !== "gateway").sort((a, b) => Number(!!a.asset_id) - Number(!!b.asset_id) || deviceLabel(a).localeCompare(deviceLabel(b), undefined, { numeric: true }));
  const d = devices.find((x) => x.id === deviceId);
  return (
    <div className="mt-1.5 ml-6 flex flex-wrap items-center gap-1.5 rounded-md bg-muted/40 p-1.5 text-xs">
      <select value={deviceId} onChange={(e) => setDeviceId(e.target.value)} aria-label={t("places.here.meter")} className="h-7 max-w-64 rounded border bg-background px-1.5">
        <option value="">{t("places.here.pickMeter")}</option>
        {list.map((x) => (
          <option key={x.id} value={x.id}>
            {deviceLabel(x)}
            {x.asset_id ? ` (${t("places.here.nowAt", { where: pathOf(byId, x.asset_id) })})` : ""}
          </option>
        ))}
      </select>
      <MeasuresPicker target={equipment} points={points} value={m} onChange={setM} className="h-7 rounded border bg-background px-1.5" />
      <Button type="button" size="xs" disabled={busy || !d} onClick={() => d && onInstall(d, m)}>
        {t("places.here.install")}
      </Button>
    </div>
  );
}

type Hit = { key: string; kind: "equipment" | "device"; id: string; label: string; sub: string; at: string | null };

export function WhatsHere({ hostId, canEdit }: { hostId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const assets = useQuery(assetsQuery);
  const devices = useQuery(devicesQuery);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [meterFor, setMeterFor] = useState<string | null>(null);
  const nodes = useMemo(() => assets.data ?? [], [assets.data]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const devs = useMemo(() => devices.data ?? [], [devices.data]);

  const equipmentHere = nodes.filter((n) => n.parent_asset_id === hostId && n.category === "equipment").sort((a, b) => a.asset_name.localeCompare(b.asset_name, undefined, { numeric: true }));
  const devicesHere = devs.filter((d) => d.asset_id === hostId);
  // what is in / on a piece of equipment: its points (with their meters) and devices installed on it
  const inside = (eqId: string) => {
    const pts = nodes.filter((n) => n.parent_asset_id === eqId && n.category === "point");
    return { pts: pts.map((p) => ({ p, meters: devs.filter((d) => d.asset_id === p.id) })), on: devs.filter((d) => d.asset_id === eqId) };
  };
  // the host and the places above it can't move into it
  const above = new Set<string>();
  for (let n = byId.get(hostId), i = 0; n && i < 20; n = n.parent_asset_id ? byId.get(n.parent_asset_id) : undefined, i++) above.add(n.id);

  const hits: Hit[] = useMemo(() => {
    const all: Hit[] = [
      ...nodes.filter((n) => n.category === "equipment" && n.parent_asset_id !== hostId && !above.has(n.id)).map((n) => ({ key: `e:${n.id}`, kind: "equipment" as const, id: n.id, label: n.asset_name, sub: typeLabel(n.asset_type) || t("places.here.equipment"), at: n.parent_asset_id })),
      ...devs.filter((d) => d.asset_id !== hostId).map((d) => ({ key: `d:${d.id}`, kind: "device" as const, id: d.id, label: deviceLabel(d), sub: d.kind === "gateway" ? t("places.here.gateway") : t("places.here.device"), at: d.asset_id })),
    ];
    const s = q.trim().toLowerCase();
    return all
      .filter((h) => !s || `${h.label} ${h.sub}`.toLowerCase().includes(s))
      .sort((a, b) => Number(!!a.at) - Number(!!b.at) || a.label.localeCompare(b.label, undefined, { numeric: true }))
      .slice(0, 40);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, devs, q, hostId]);

  async function run(text: string, fn: () => Promise<unknown>) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ text });
      await Promise.all([qc.invalidateQueries({ queryKey: ["registry"] }), qc.invalidateQueries({ queryKey: ["places"] }), qc.invalidateQueries({ queryKey: ["inventory"] })]);
    } catch (e) {
      setMsg({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }
  const here = byId.get(hostId)?.asset_name ?? "";
  const add = (h: Hit) =>
    run(t("places.here.added", { what: h.label, where: here }), () =>
      h.kind === "equipment" ? registryFetch(`/assets/${h.id}/placement`, { method: "PUT", body: JSON.stringify({ parent_id: hostId, note: t("places.here.note") }) }) : installDevice(h.id, hostId, { note: t("places.here.note") }),
    );
  const removeEquipment = (id: string, name: string) => run(t("places.here.removed", { what: name }), () => registryFetch(`/assets/${id}/placement`, { method: "PUT", body: JSON.stringify({ parent_id: null, note: t("places.here.note") }) }));
  const installMeter = (e: Node, d: Device, m: Measures) => {
    const a = installArgs(e, m);
    return run(t("places.here.added", { what: deviceLabel(d), where: e.asset_name }), () => installDevice(d.id, a.assetId, { note: t("places.here.note"), point: a.point })).then(() => setMeterFor(null));
  };
  const uninstall = (id: string, label: string) => run(t("places.here.uninstalled", { what: label }), () => installDevice(id, null, { note: t("places.here.note") }));

  const Uninstall = ({ id, label }: { id: string; label: string }) =>
    canEdit ? (
      <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void uninstall(id, label)}>
        <X /> {t("places.here.uninstall")}
      </Button>
    ) : null;

  return (
    <section className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("places.here.title")}</h3>
        <span className="flex-1" />
        {canEdit && (
          <Button type="button" size="xs" variant={adding ? "default" : "outline"} onClick={() => (setAdding(!adding), setQ(""))}>
            <Plus /> {t("places.here.add")}
          </Button>
        )}
      </div>
      {msg && <p className={`text-xs ${msg.error ? "text-destructive" : "text-muted-foreground"}`}>{msg.text}</p>}

      {adding && (
        <div className="rounded-lg border bg-muted/30 p-2">
          <input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("places.here.search")} aria-label={t("places.here.search")} className="mb-1.5 h-8 w-full rounded-md border bg-background px-2 text-sm" />
          <ul className="max-h-72 divide-y overflow-y-auto rounded-md border bg-background text-sm">
            {hits.map((h) => (
              <li key={h.key}>
                <button type="button" disabled={busy} onClick={() => void add(h)} className="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-muted disabled:opacity-60">
                  {h.kind === "equipment" ? <Wrench className="size-4 shrink-0 text-muted-foreground" /> : <Cpu className="size-4 shrink-0 text-muted-foreground" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{h.label}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {h.sub} · {h.at ? t("places.here.nowAt", { where: pathOf(byId, h.at) }) : t("places.here.nowhere")}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-primary">{h.at ? t("places.here.moveHere") : t("places.here.addHere")}</span>
                </button>
              </li>
            ))}
            {!hits.length && <li className="px-2 py-3 text-center text-xs text-muted-foreground">{t("places.here.noMatch")}</li>}
          </ul>
        </div>
      )}

      {equipmentHere.length === 0 && devicesHere.length === 0 && <p className="text-sm text-muted-foreground">{t("places.here.empty")}</p>}

      {equipmentHere.length > 0 && (
        <ul className="grid gap-1.5">
          {equipmentHere.map((e) => {
            const x = inside(e.id);
            return (
              <li key={e.id} className="rounded-md border p-2 text-sm">
                <div className="flex items-center gap-2">
                  <Wrench className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-medium">{e.asset_name}</span>
                  <span className="text-xs text-muted-foreground">{typeLabel(e.asset_type)}</span>
                  {canEdit && (
                    <Button type="button" size="xs" variant={meterFor === e.id ? "default" : "ghost"} onClick={() => setMeterFor(meterFor === e.id ? null : e.id)}>
                      <Gauge /> {t("places.here.addMeter")}
                    </Button>
                  )}
                  {canEdit && (
                    <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void removeEquipment(e.id, e.asset_name)}>
                      <X /> {t("places.here.remove")}
                    </Button>
                  )}
                </div>
                {meterFor === e.id && <AddMeter equipment={e} points={x.pts.map((y) => y.p)} devices={devs} byId={byId} busy={busy} onInstall={(d, m) => void installMeter(e, d, m)} />}
                {(x.pts.length > 0 || x.on.length > 0) && (
                  <ul className="mt-1 ml-6 grid gap-0.5 text-xs">
                    {x.pts.map(({ p, meters }) => (
                      <li key={p.id} className="flex flex-wrap items-center gap-x-2">
                        <span className="text-muted-foreground">● {p.asset_name}</span>
                        {p.measure === "condition" && <span className="rounded bg-muted px-1 text-[10px]">{t("places.here.condition")}</span>}
                        {meters.length ? meters.map((d) => (
                          <span key={d.id} className="inline-flex items-center gap-1">
                            ◄ {deviceLabel(d)} <Uninstall id={d.id} label={deviceLabel(d)} />
                          </span>
                        )) : <span className="text-amber-700 dark:text-amber-300">{t("places.here.noMeter")}</span>}
                      </li>
                    ))}
                    {x.on.map((d) => (
                      <li key={d.id} className="flex items-center gap-2">
                        <span className="text-muted-foreground">{t("places.here.onIt")}</span> {deviceLabel(d)} <Uninstall id={d.id} label={deviceLabel(d)} />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {devicesHere.length > 0 && (
        <ul className="grid gap-1">
          {devicesHere.map((d) => (
            <li key={d.id} className="flex items-center gap-2 rounded-md border px-2 py-1 text-sm">
              <Cpu className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{deviceLabel(d)}</span>
              <Uninstall id={d.id} label={deviceLabel(d)} />
            </li>
          ))}
        </ul>
      )}

      {/* measurement points here (what is measured in this place itself), their meters and supply */}
      <PointsIn parentId={hostId} canEdit={canEdit} withDevices={false} />
    </section>
  );
}
