// New equipment's measurement points (D126/D127): a panel's inlet, a tank's outlet and level, a silo's level -- proposed
// from its type, each a consumption (it flows: fed by, serves, in the balance) or a condition (a level, a pressure), each
// with its meter if it exists already -- plus, when the points are part of a supply (energy, water, gas), what feeds
// them and the place they serve. Saved by the caller right after the equipment exists (equipment-supply.ts).
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { t } from "@/i18n";
import { registryFetch } from "@/features/registry/api";
import { assetTreeQuery } from "@/features/registry/install";
import { supplyQuery, type Utility } from "@/features/registry/supply-api";
import type { Device } from "@/features/registry/types";
import { input } from "./ItemForm";
import { placeAbove, suggestUpstream, type DraftPoint, type SupplyDraft } from "./equipment-supply";

export function EquipmentSupply({ value, onChange, parentId }: { value: SupplyDraft; onChange: (v: SupplyDraft, edited: { utility?: boolean; points?: boolean }) => void; parentId: string | null }) {
  const tree = useQuery(assetTreeQuery);
  const supply = useQuery({ ...supplyQuery(), enabled: !!value.utility });
  const devices = useQuery({ queryKey: ["registry", "devices"], queryFn: () => registryFetch<Device[]>("/devices"), enabled: value.points.length > 0 });
  const nodes = useMemo(() => tree.data ?? [], [tree.data]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const ofUtility = (supply.data?.points ?? []).filter((p) => p.utility === value.utility && p.measure !== "condition");
  const suggested = suggestUpstream(nodes, supply.data?.points ?? [], value.utility, parentId);
  const up = value.fedBy === undefined ? suggested : value.fedBy;
  const served = placeAbove(nodes, parentId);
  const flows = value.points.some((p) => p.measure === "consumption");
  const pathOf = (id: string) => {
    const out: string[] = [];
    for (let n = byId.get(id), i = 0; n && i < 20; n = n.parent_asset_id ? byId.get(n.parent_asset_id) : undefined, i++) out.unshift(n.code ? `${n.code} · ${n.asset_name}` : n.asset_name);
    return out.join(" › ");
  };
  const devs = (devices.data ?? []).filter((d) => d.kind !== "gateway").sort((a, b) => Number(!!a.asset_id) - Number(!!b.asset_id) || a.device_model.localeCompare(b.device_model));
  const setPoint = (key: string, patch: Partial<DraftPoint>) => onChange({ ...value, points: value.points.map((p) => (p.key === key ? { ...p, ...patch } : p)) }, { points: true });

  return (
    <fieldset className="grid gap-3 rounded-md border p-3 text-sm">
      <legend className="px-1 font-medium">{t("inventory.equipment.supply.title")}</legend>
      <p className="text-xs text-muted-foreground">{t("inventory.equipment.supply.help")}</p>
      {value.points.map((p) => (
        <div key={p.key} className="grid gap-1.5 rounded-md border bg-muted/30 p-2">
          <div className="flex items-center gap-1.5">
            <input className={`${input} flex-1`} maxLength={120} value={p.name} aria-label={t("inventory.equipment.supply.point")} onChange={(e) => setPoint(p.key, { name: e.target.value })} />
            <button type="button" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={t("common.remove")} onClick={() => onChange({ ...value, points: value.points.filter((x) => x.key !== p.key) }, { points: true })}>
              <X className="size-4" />
            </button>
          </div>
          <div className="grid gap-1.5 sm:grid-cols-2">
            <select className={input} value={p.measure} onChange={(e) => setPoint(p.key, { measure: e.target.value as DraftPoint["measure"] })} aria-label={t("supply.measure.label")}>
              <option value="consumption">{t("supply.measure.consumption")}</option>
              <option value="condition">{t("supply.measure.condition")}</option>
            </select>
            <select className={input} value={p.deviceId} onChange={(e) => setPoint(p.key, { deviceId: e.target.value })} aria-label={t("supplyAdd.meter")}>
              <option value="">{t("supplyAdd.noMeter")}</option>
              {devs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.device_model.toUpperCase()} · {d.serial_number ?? d.dev_eui ?? d.id.slice(0, 8)}
                  {d.asset_id ? ` (${t("supplyAdd.installedAt", { where: pathOf(d.asset_id) })})` : ""}
                </option>
              ))}
            </select>
          </div>
        </div>
      ))}
      <button
        type="button"
        className="inline-flex w-fit items-center gap-1 rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
        onClick={() => onChange({ ...value, points: [...value.points, { key: `n${Date.now()}`, name: "", measure: "consumption", deviceId: "" }] }, { points: true })}
      >
        <Plus className="size-3.5" /> {t("inventory.equipment.supply.addPoint")}
      </button>
      {value.points.length > 0 && (
        <>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">{t("inventory.equipment.supply.utility")}</span>
            <select className={input} value={value.utility} onChange={(e) => onChange({ ...value, utility: e.target.value as Utility | "", fedBy: undefined }, { utility: true })}>
              <option value="">{t("inventory.equipment.supply.none")}</option>
              {(["energy", "water", "gas"] as const).map((u) => (
                <option key={u} value={u}>
                  {t(`supply.util.${u}`)}
                </option>
              ))}
            </select>
          </label>
          {value.utility && flows && (
            <>
              <label className="grid gap-1">
                <span className="text-xs text-muted-foreground">{t("inventory.equipment.supply.fedBy")}</span>
                <select className={input} value={up ?? ""} onChange={(e) => onChange({ ...value, fedBy: e.target.value || null }, {})}>
                  <option value="">{t("inventory.equipment.supply.fedByNone")}</option>
                  {ofUtility.map((p) => (
                    <option key={p.id} value={p.id}>
                      {pathOf(p.id) || p.name}
                      {p.id === suggested ? ` (${t("supplyAdd.suggested")})` : ""}
                    </option>
                  ))}
                </select>
              </label>
              {served && (
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1" checked={value.serves} onChange={(e) => onChange({ ...value, serves: e.target.checked }, {})} />
                  <span>{t("inventory.equipment.supply.serves", { place: byId.get(served)?.asset_name ?? "" })}</span>
                </label>
              )}
            </>
          )}
        </>
      )}
    </fieldset>
  );
}
