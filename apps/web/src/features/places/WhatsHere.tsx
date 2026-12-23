// What's here (a place's page), D129: three lists, each with how to fill it --
//   Supply points: the panels, circuits, tanks and water entrances of this place, where energy and water are measured
//                  (+ Supply point; install a device at one and it is measured);
//   Devices installed here: the devices measuring the place itself (an air sensor, a people counter) -- a place with a
//                  device is measured too;
//   Meters, vehicles and equipment kept or standing here.
// "+ Add here" searches the organization's devices and things (the ones in no place first). Things move through their
// placement (history kept, PUT /assets/:id/placement); devices through the one installation route (D100).
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cpu, Droplet, Flame, Plus, Wrench, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { registryFetch } from "@/features/registry/api";
import { installDevice } from "@/features/registry/install";
import { NewSupplyPoint, SupplyPointsIn } from "@/features/registry/SupplyPoints";
import { typeLabel } from "@/features/inventory/type-label";
import { assetsQuery, deviceLabel, devicesQuery, pathOf } from "./here";

// the things a place holds besides supply points: meters (kept here), vehicles (their home), other equipment
const THINGS = new Set(["meter", "vehicle", "equipment"]);

type Hit = { key: string; kind: "equipment" | "device"; id: string; label: string; sub: string; at: string | null };

export function WhatsHere({ hostId, canEdit }: { hostId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const assets = useQuery(assetsQuery);
  const devices = useQuery(devicesQuery);
  const [adding, setAdding] = useState(false);
  const [newSupply, setNewSupply] = useState(false);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const nodes = useMemo(() => assets.data ?? [], [assets.data]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const devs = useMemo(() => devices.data ?? [], [devices.data]);

  const supplyHere = nodes.some((n) => n.parent_asset_id === hostId && n.category === "supply");
  const thingsHere = nodes.filter((n) => n.parent_asset_id === hostId && THINGS.has(n.category ?? "")).sort((a, b) => a.asset_name.localeCompare(b.asset_name, undefined, { numeric: true }));
  const devicesHere = devs.filter((d) => d.asset_id === hostId);
  // the host and the places above it can't move into it
  const above = new Set<string>();
  for (let n = byId.get(hostId), i = 0; n && i < 20; n = n.parent_asset_id ? byId.get(n.parent_asset_id) : undefined, i++) above.add(n.id);

  const hits: Hit[] = useMemo(() => {
    const all: Hit[] = [
      ...nodes.filter((n) => THINGS.has(n.category ?? "") && n.parent_asset_id !== hostId && !above.has(n.id)).map((n) => ({ key: `e:${n.id}`, kind: "equipment" as const, id: n.id, label: n.asset_name, sub: typeLabel(n.asset_type) || t("places.here.equipment"), at: n.parent_asset_id })),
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
  const removeThing = (id: string, name: string) => run(t("places.here.removed", { what: name }), () => registryFetch(`/assets/${id}/placement`, { method: "PUT", body: JSON.stringify({ parent_id: null, note: t("places.here.note") }) }));
  const uninstall = (id: string, label: string) => run(t("places.here.uninstalled", { what: label }), () => installDevice(id, null, { note: t("places.here.note") }));
  const section = "text-xs font-semibold tracking-wide text-muted-foreground uppercase";

  return (
    <section className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={section}>{t("places.here.title")}</h3>
        <span className="flex-1" />
        {canEdit && (
          <Button type="button" size="xs" variant={newSupply ? "default" : "outline"} onClick={() => setNewSupply(!newSupply)} title={t("supplyPoint.newHelp")}>
            <Zap className="text-amber-500" />
            <Droplet className="-ml-1.5 text-sky-500" />
            <Flame className="-ml-1.5 text-orange-600" /> {t("places.here.newSupply")}
          </Button>
        )}
        {canEdit && (
          <Button type="button" size="xs" variant={adding ? "default" : "outline"} onClick={() => (setAdding(!adding), setQ(""))} title={t("places.here.addHelp")}>
            <Plus /> {t("places.here.addDevice")}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t("places.here.help")}</p>
      {msg && <p className={`text-xs ${msg.error ? "text-destructive" : "text-muted-foreground"}`}>{msg.text}</p>}
      {newSupply && <NewSupplyPoint parentId={hostId} onDone={(m) => (setMsg({ text: m }), setNewSupply(false))} onCancel={() => setNewSupply(false)} />}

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

      {/* supply points: where energy and water are measured */}
      <div className="grid gap-1.5">
        <h4 className={section}>{t("places.here.supplyTitle")}</h4>
        {supplyHere ? <SupplyPointsIn parentId={hostId} canEdit={canEdit} onMessage={setMsg} /> : <p className="text-xs text-muted-foreground">{t("places.here.noSupply")}</p>}
      </div>

      {/* devices installed in the place itself: it is measured by them */}
      <div className="grid gap-1">
        <h4 className={section}>{t("places.here.devicesTitle")}</h4>
        {devicesHere.length ? (
          <ul className="grid gap-1">
            {devicesHere.map((d) => (
              <li key={d.id} className="flex items-center gap-2 rounded-md border px-2 py-1 text-sm">
                <Cpu className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{deviceLabel(d)}</span>
                {canEdit && (
                  <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void uninstall(d.id, deviceLabel(d))}>
                    <X /> {t("places.here.uninstall")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">{t("places.here.noDevices")}</p>
        )}
      </div>

      {/* meters kept here, vehicles based here, other equipment */}
      {thingsHere.length > 0 && (
        <div className="grid gap-1">
          <h4 className={section}>{t("places.here.thingsTitle")}</h4>
          <ul className="grid gap-1">
            {thingsHere.map((e) => {
              const on = devs.filter((d) => d.asset_id === e.id);
              return (
                <li key={e.id} className="rounded-md border px-2 py-1 text-sm">
                  <div className="flex items-center gap-2">
                    <Wrench className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-medium">{e.asset_name}</span>
                    <span className="text-xs text-muted-foreground">{typeLabel(e.asset_type)}</span>
                    {canEdit && (
                      <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void removeThing(e.id, e.asset_name)}>
                        <X /> {t("places.here.remove")}
                      </Button>
                    )}
                  </div>
                  {e.category === "meter" && <p className="ml-6 text-xs text-amber-700 dark:text-amber-300">{t("places.here.meterKept")}</p>}
                  {on.map((d) => (
                    <div key={d.id} className="ml-6 flex items-center gap-2 text-xs text-muted-foreground">
                      <Cpu className="size-3.5" /> {deviceLabel(d)}
                    </div>
                  ))}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
