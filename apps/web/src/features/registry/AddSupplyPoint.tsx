// One place to wire a utility's supply (Energy Center / Aqua Center › Supply): where (a place or equipment -- or a new
// one), the measurement point (new, or one already there), what feeds it, the places it serves, and the meter (one of
// the organization's devices). API: POST /api/registry/v0.1/supply/points (apps/api src/routes/supply.ts), then the
// meter through the one way a device moves (installDevice, D100).
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { t } from "@/i18n";
import { registryFetch } from "./api";
import { assetTreeQuery, installDevice, type TreeNode } from "./install";
import { supplyQuery, type Utility } from "./supply-api";
import type { Device } from "./types";
import { TypeSelect } from "@/features/inventory/TypeSelect";

type WhereMode = "existing" | "newPlace" | "newEquipment";
const NEW_PLACE_KINDS = ["building", "floor", "room", "area", "site"] as const;
const field = "h-9 w-full rounded border bg-background px-2 text-sm";

export function AddSupplyPoint({ utility, onClose }: { utility: Utility; onClose: () => void }) {
  const qc = useQueryClient();
  const tree = useQuery(assetTreeQuery);
  const supply = useQuery(supplyQuery());
  const devices = useQuery({ queryKey: ["registry", "devices"], queryFn: () => registryFetch<Device[]>("/devices") });
  const nodes = useMemo(() => tree.data ?? [], [tree.data]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const pathOf = (id: string | null | undefined): string => {
    const out: string[] = [];
    for (let n = id ? byId.get(id) : undefined, i = 0; n && i < 20; n = n.parent_asset_id ? byId.get(n.parent_asset_id) : undefined, i++) out.unshift(n.code ? `${n.code} · ${n.asset_name}` : n.asset_name);
    return out.join(" › ");
  };
  const wheres = nodes.filter((n) => n.category === "place" || n.category === "equipment").map((n) => ({ id: n.id, label: pathOf(n.id), category: n.category })).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  const places = wheres.filter((w) => w.category === "place");

  const [mode, setMode] = useState<WhereMode>("existing");
  const [whereId, setWhereId] = useState("");
  const [search, setSearch] = useState("");
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<(typeof NEW_PLACE_KINDS)[number]>("building");
  const [newType, setNewType] = useState("electrical_panel");
  const [pointId, setPointId] = useState(""); // "" = a new point
  const [pointName, setPointName] = useState<string | null>(null);
  const [fedBy, setFedBy] = useState<string | null | undefined>(undefined);
  const [servesOwn, setServesOwn] = useState(true);
  const [measure, setMeasure] = useState<"consumption" | "condition">("consumption"); // D127
  const [deviceId, setDeviceId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const anchor = whereId ? byId.get(whereId) : undefined; // the existing place / equipment (or the new one's parent)
  const whereLabel = mode === "existing" ? (anchor?.asset_name ?? "") : newName.trim();
  const utilLabel = t(`supply.util.${utility}`);
  const pointsHere = mode === "existing" && whereId ? nodes.filter((n) => n.parent_asset_id === whereId && n.category === "point") : [];
  const ofUtility = (supply.data?.points ?? []).filter((p) => p.utility === utility && p.measure !== "condition");
  // suggested upstream: the nearest point of this utility in a place above (the building's inlet, then the site's)
  const suggested = useMemo(() => {
    const anc: string[] = [];
    for (let n = anchor, i = 0; n && i < 20; n = n.parent_asset_id ? byId.get(n.parent_asset_id) : undefined, i++) anc.push(n.id);
    for (const a of mode === "existing" ? anc.slice(1) : anc) {
      const hit = ofUtility.find((p) => byId.get(p.id)?.parent_asset_id === a && p.id !== pointId);
      if (hit) return hit.id;
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor, mode, pointId, supply.data]);
  const up = fedBy === undefined ? suggested : fedBy;
  // the place it serves by default: the place it's in (equipment: the place the equipment stands in)
  const servedPlace = mode === "newPlace" ? null : anchor?.category === "place" ? anchor.id : anchor?.parent_asset_id ?? null;
  const name = pointName ?? (whereLabel ? `${whereLabel} · ${utilLabel}` : "");
  const devs = (devices.data ?? []).filter((d) => d.kind !== "gateway").sort((a, b) => Number(!!a.asset_id) - Number(!!b.asset_id) || a.device_model.localeCompare(b.device_model));
  const devLabel = (d: Device) => `${d.device_model.toUpperCase()} · ${d.serial_number ?? d.dev_eui ?? d.id.slice(0, 8)}${d.asset_id ? ` (${t("supplyAdd.installedAt", { where: pathOf(d.asset_id) })})` : ""}`;

  const ready = (mode === "existing" ? !!whereId : !!newName.trim() && (mode === "newPlace" || !!whereId)) && (!!pointId || !!name.trim());

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const where = mode === "existing" ? { id: whereId } : mode === "newPlace" ? { newPlace: { name: newName.trim(), kind: newKind, parentId: whereId || null } } : { newEquipment: { name: newName.trim(), type: newType.trim() || null, parentId: whereId } };
      const r = await registryFetch<{ pointId: string; at: string | null }>("/supply/points", {
        method: "POST",
        body: JSON.stringify({ utility, where, point: pointId ? { id: pointId, measure } : { name: name.trim(), measure }, ...(measure === "consumption" ? { fedBy: up ?? null, serves: servesOwn && mode !== "newPlace" && servedPlace ? [servedPlace] : [] } : {}) }),
      });
      // a new place serves itself: set once it exists
      if (measure === "consumption" && servesOwn && mode === "newPlace" && r.at) await registryFetch(`/points/${r.pointId}/supply`, { method: "PUT", body: JSON.stringify({ serves: [r.at] }) });
      if (deviceId) {
        try {
          await installDevice(deviceId, r.pointId, { note: t("supplyAdd.installNote") });
        } catch (e) {
          setError(t("supplyAdd.meterFailed", { error: (e as Error).message }));
          await qc.invalidateQueries({ queryKey: ["registry"] });
          return;
        }
      }
      await qc.invalidateQueries({ queryKey: ["registry"] });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const filtered = search.trim() ? wheres.filter((w) => w.label.toLowerCase().includes(search.trim().toLowerCase())) : wheres;
  const parentChoices = mode === "newEquipment" ? places : wheres.filter((w) => w.category === "place");

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{t("supplyAdd.title", { utility: utilLabel })}</SheetTitle>
          <SheetDescription>{t("supplyAdd.help")}</SheetDescription>
        </SheetHeader>
        <div className="grid gap-4 px-4 pb-6 text-sm">
          {/* 1. where */}
          <fieldset className="grid gap-2">
            <legend className="mb-1 font-medium">{t("supplyAdd.where")}</legend>
            <div className="flex flex-wrap gap-3 text-xs">
              {(["existing", "newPlace", "newEquipment"] as WhereMode[]).map((m) => (
                <label key={m} className="flex items-center gap-1">
                  <input type="radio" checked={mode === m} onChange={() => (setMode(m), setWhereId(""), setPointId(""), setFedBy(undefined))} /> {t(`supplyAdd.mode.${m}`)}
                </label>
              ))}
            </div>
            {mode === "existing" ? (
              <>
                <input className={field} placeholder={t("supplyAdd.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
                <select className={field} size={6} value={whereId} onChange={(e) => (setWhereId(e.target.value), setPointId(""), setFedBy(undefined))}>
                  {filtered.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.category === "equipment" ? "⚙ " : ""}
                      {w.label}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <input className={field} placeholder={mode === "newPlace" ? t("supplyAdd.newPlaceName") : t("supplyAdd.newEquipmentName")} value={newName} onChange={(e) => setNewName(e.target.value)} />
                {mode === "newPlace" ? (
                  <select className={field} value={newKind} onChange={(e) => setNewKind(e.target.value as (typeof NEW_PLACE_KINDS)[number])}>
                    {NEW_PLACE_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {t(`places.kind.${k}`)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <TypeSelect className={field} value={newType} onChange={setNewType} />
                )}
                <select className={field} value={whereId} onChange={(e) => (setWhereId(e.target.value), setFedBy(undefined))}>
                  <option value="">{mode === "newPlace" ? t("supplyAdd.topLevel") : t("supplyAdd.pickPlace")}</option>
                  {parentChoices.map((w) => (
                    <option key={w.id} value={w.id}>
                      {t("supplyAdd.inside", { where: w.label })}
                    </option>
                  ))}
                </select>
              </>
            )}
          </fieldset>

          {/* 2. the point */}
          <fieldset className="grid gap-2">
            <legend className="mb-1 font-medium">{t("supplyAdd.point")}</legend>
            {pointsHere.length > 0 && (
              <select className={field} value={pointId} onChange={(e) => (setPointId(e.target.value), setFedBy(undefined))}>
                <option value="">{t("supplyAdd.newPoint")}</option>
                {pointsHere.map((p: TreeNode) => (
                  <option key={p.id} value={p.id}>
                    {t("supplyAdd.usePoint", { name: p.asset_name })}
                  </option>
                ))}
              </select>
            )}
            {!pointId && <input className={field} value={name} onChange={(e) => setPointName(e.target.value)} placeholder={t("points.newPlaceholder")} />}
            <select className={field} value={measure} onChange={(e) => setMeasure(e.target.value as "consumption" | "condition")} aria-label={t("supply.measure.label")}>
              <option value="consumption">{t("supply.measure.consumption")}</option>
              <option value="condition">{t("supply.measure.condition")}</option>
            </select>
            <span className="text-xs text-muted-foreground">{t(`supply.measure.${measure}Help`)}</span>
          </fieldset>

          {/* 3. what feeds it, what it serves (a condition is neither, D127) */}
          {measure === "consumption" && (
          <fieldset className="grid gap-2">
            <legend className="mb-1 font-medium">{t("supply.fedBy")}</legend>
            <select className={field} value={up ?? ""} onChange={(e) => setFedBy(e.target.value || null)}>
              <option value="">{t("supply.top")}</option>
              {ofUtility
                .filter((p) => p.id !== pointId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code ? `${p.code} · ` : ""}
                    {p.name}
                    {p.path.length ? ` (${p.path.join(" › ")})` : ""}
                    {p.id === suggested ? ` — ${t("supplyAdd.suggested")}` : ""}
                  </option>
                ))}
            </select>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" checked={servesOwn} onChange={(e) => setServesOwn(e.target.checked)} /> {t("supplyAdd.servesOwn")}
            </label>
          </fieldset>
          )}

          {/* 4. the meter */}
          <fieldset className="grid gap-2">
            <legend className="mb-1 font-medium">{t("supplyAdd.meter")}</legend>
            <select className={field} value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
              <option value="">{t("supplyAdd.noMeter")}</option>
              {devs.map((d) => (
                <option key={d.id} value={d.id}>
                  {devLabel(d)}
                </option>
              ))}
            </select>
            <span className="text-xs text-muted-foreground">{t("supplyAdd.meterHelp")}</span>
          </fieldset>

          {error && <p className="rounded bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={!ready || busy} onClick={() => void save()}>
              {t("supplyAdd.save")}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
