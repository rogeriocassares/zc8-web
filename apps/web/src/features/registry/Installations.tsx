// D86: where a device is installed and has been (Devices, Inventory), and what a place / supply point / equipment has
// been measured by. D100: this is the ONE way a device's location changes, in every app -- Devices, Inventory (a device's
// item) and Places (a place's devices) all call installDevice / show DeviceInstallation; the API refuses any other path.
// Every change is recorded by the database (public.device_installations); installing here also records who and why.
// D129: a device that measures energy / water / gas goes to a supply point (a panel, a circuit, a tank, a water
// entrance) -- pick one, or create it here in the chosen place -- so its history survives swapping the device.
import { useMemo, useState } from "react";
import { EQUIPMENT_TYPES } from "@zc8/types";
import { typeLabel } from "@/features/inventory/type-label";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { fmtDateTime, t } from "@/i18n";
import { registryFetch } from "./api";
import { assetTreeQuery, installDevice, type TreeNode } from "./install";

export type Installation = {
  id: string;
  device_id: string;
  device_model: string;
  serial_number: string | null;
  dev_eui: string | null;
  asset_id: string | null;
  asset_name: string | null;
  installed_at: string;
  removed_at: string | null;
  installed_by: string | null;
  removed_by: string | null;
  note: string | null;
  removal_note: string | null;
};

const deviceKey = (id: string) => ["installations", "device", id];

const assetKey = (id: string) => ["installations", "asset", id];

function Period({ r }: { r: Installation }) {
  return (
    <span className="tabular-nums">
      {fmtDateTime(r.installed_at)} → {r.removed_at ? fmtDateTime(r.removed_at) : <b>{t("install.now")}</b>}
    </span>
  );
}

function Who({ r }: { r: Installation }) {
  const parts = [r.installed_by && t("install.by", { name: r.installed_by }), r.note].filter(Boolean);
  const out = [r.removed_by && t("install.removedBy", { name: r.removed_by }), r.removal_note].filter(Boolean);
  if (!parts.length && !out.length) return null;
  return (
    <span className="block text-xs text-muted-foreground">
      {parts.join(" · ")}
      {out.length ? ` | ${out.join(" · ")}` : ""}
    </span>
  );
}

// A device: where it is now, Install / Move / Remove (canEdit), and where it has been.
const GROUPS = ["supply", "place", "vehicle", "equipment", null] as const;

// Every node with its path ("Campus › Bloco A › QGBT-A"), grouped supply points / places / vehicles / equipment.
function useTargets(assets: TreeNode[] | undefined) {
  return useMemo(() => {
    const byId = new Map((assets ?? []).map((a) => [a.id, a]));
    const path = (a: TreeNode) => {
      const out: string[] = [];
      for (let cur: TreeNode | undefined = a, i = 0; cur && i < 12; cur = cur.parent_asset_id ? byId.get(cur.parent_asset_id) : undefined, i++) out.unshift(cur.asset_name);
      return out.join(" › ");
    };
    // D105: a place's code first ("A-201 · Campus › Bloco A › Lab"), so it can be found by code in the list
    const rows = (assets ?? []).map((a) => ({ id: a.id, category: a.category ?? null, label: a.code ? `${a.code} · ${path(a)}` : path(a) })).sort((x, y) => x.label.localeCompare(y.label, undefined, { numeric: true }));
    return GROUPS.map((g) => ({ group: g, rows: rows.filter((r) => r.category === g) })).filter((g) => g.rows.length);
  }, [assets]);
}

export function DeviceInstallation({ deviceId, assets: given, canEdit, onChanged }: { deviceId: string; assets?: TreeNode[]; canEdit: boolean; onChanged?: () => void }) {
  const qc = useQueryClient();
  const tree = useQuery({ ...assetTreeQuery, enabled: canEdit && !given });
  const assets = given ?? tree.data;
  const q = useQuery({ queryKey: deviceKey(deviceId), queryFn: () => registryFetch<Installation[]>(`/devices/${deviceId}/installations`) });
  const open = q.data?.find((r) => !r.removed_at);
  const [assetId, setAssetId] = useState("");
  const [note, setNote] = useState("");
  const groups = useTargets(assets);
  const chosen = assets?.find((a) => a.id === assetId);
  // D129 option B: a device that measures energy / water / gas by itself goes to a supply point -- made here, in the
  // chosen place (or inside the chosen supply point: a circuit in a panel), when the right one isn't there yet
  const measuresQ = useQuery({ queryKey: ["registry", "measures", deviceId], queryFn: () => registryFetch<{ sensors: { input: string | null; meter: unknown; supply: { utility: string } | null }[] }>(`/devices/${deviceId}/measures`), enabled: canEdit });
  const builtIn = [...new Set((measuresQ.data?.sensors ?? []).filter((s) => s.supply && s.supply.utility !== "any" && !s.input && !s.meter).map((s) => s.supply!.utility))];
  const needsSupply = chosen?.category === "place" && builtIn.length > 0;
  const [newInside, setNewInside] = useState(false); // a new supply point inside the chosen one (a circuit)
  const makeSupply = needsSupply || (chosen?.category === "supply" && newInside);
  const supplyTypes = EQUIPMENT_TYPES.filter((x) => x.role === "supply").sort((a, b) => Number(!builtIn.includes(a.suggests ?? "")) - Number(!builtIn.includes(b.suggests ?? "")));
  const [sp, setSp] = useState({ name: "", type: "", code: "" });
  const spType = sp.type || (chosen?.category === "supply" ? "circuit" : supplyTypes[0]!.code);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function go(target: string | null) {
    setBusy(true);
    setError(null);
    try {
      const supply = target && makeSupply ? { name: sp.name.trim(), type: spType, code: sp.code.trim() || null } : undefined;
      await installDevice(deviceId, target, { note, supply });
      setSp({ name: "", type: "", code: "" });
      setNewInside(false);
      setAssetId("");
      setNote("");
      await Promise.all([qc.invalidateQueries({ queryKey: ["installations"] }), qc.invalidateQueries({ queryKey: ["registry"] }), qc.invalidateQueries({ queryKey: ["inventory"] }), qc.invalidateQueries({ queryKey: ["places"] })]);
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-lg border p-4" aria-label={t("install.title")}>
      <h3 className="mb-2 text-sm font-semibold">{t("install.title")}</h3>
      <p className="mb-3 text-sm">
        {open ? (
          <>
            {t("install.installedOn")} <b>{open.asset_name ?? t("install.deletedAsset")}</b> <span className="text-muted-foreground">({t("install.since", { at: fmtDateTime(open.installed_at) })})</span>
          </>
        ) : (
          <span className="text-muted-foreground">{t("install.notInstalled")}</span>
        )}
      </p>
      {canEdit && assets && (
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <select
            value={assetId}
            onChange={(e) => (setAssetId(e.target.value), setNewInside(false), setSp({ name: "", type: "", code: "" }))}
            aria-label={t("install.asset")} className="max-w-sm rounded border px-2 py-1.5 text-sm">
            <option value="">{t("install.pickAsset")}</option>
            {groups.map((g) => (
              <optgroup key={g.group ?? "none"} label={t(`install.group.${g.group ?? "none"}`)}>
                {g.rows.filter((r) => r.id !== open?.asset_id || r.category === "supply").map((r) => (
                  <option key={r.id} value={r.id}>{r.label}</option>
                ))}
              </optgroup>
            ))}
          </select>
          {chosen?.category === "supply" && builtIn.length > 0 && (
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" checked={newInside} onChange={(e) => setNewInside(e.target.checked)} /> {t("install.newSupply.inside")}
            </label>
          )}
          {makeSupply && (
            <span className="flex w-full flex-wrap items-center gap-2 rounded border border-amber-300 bg-amber-50 p-2 text-xs dark:border-amber-800 dark:bg-amber-950/40">
              <span className="w-full">{needsSupply ? t("install.newSupply.help", { utilities: builtIn.map((u) => t(`supply.util.${u as "energy" | "water" | "gas"}`)).join(", ") }) : t("install.newSupply.insideHelp")}</span>
              <select value={spType} onChange={(e) => setSp({ ...sp, type: e.target.value })} aria-label={t("supplyPoint.type")} className="rounded border bg-background px-2 py-1.5 text-sm">
                {supplyTypes.map((x) => (
                  <option key={x.code} value={x.code}>{typeLabel(x.code)}</option>
                ))}
              </select>
              <input value={sp.name} onChange={(e) => setSp({ ...sp, name: e.target.value })} maxLength={120} placeholder={t("supplyPoint.name")} aria-label={t("supplyPoint.name")} className="w-56 rounded border bg-background px-2 py-1.5 text-sm" />
              <input value={sp.code} onChange={(e) => setSp({ ...sp, code: e.target.value })} maxLength={40} placeholder={t("supplyPoint.code")} aria-label={t("supplyPoint.code")} className="w-32 rounded border bg-background px-2 py-1.5 text-sm" />
            </span>
          )}
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={t("install.note")} aria-label={t("install.note")} className="w-64 rounded border px-2 py-1.5 text-sm" />
          <Button type="button" size="sm" disabled={busy || !assetId || (makeSupply && !sp.name.trim())} onClick={() => go(assetId)}>
            {open ? t("install.move") : t("install.install")}
          </Button>
          {open && (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => go(null)}>
              {t("install.remove")}
            </Button>
          )}
        </div>
      )}
      {error && <p className="mb-2 text-sm text-red-600">{error}</p>}
      <History rows={q.data} loading={q.isLoading} show="asset" />
    </section>
  );
}

// An asset: the devices it has had, and when.
export function AssetInstallations({ assetId }: { assetId: string }) {
  const q = useQuery({ queryKey: assetKey(assetId), queryFn: () => registryFetch<Installation[]>(`/assets/${assetId}/installations`) });
  return <History rows={q.data} loading={q.isLoading} show="device" />;
}

function History({ rows, loading, show }: { rows?: Installation[]; loading: boolean; show: "asset" | "device" }) {
  if (loading) return <p className="text-sm text-muted-foreground">{t("common.loading")}</p>;
  if (!rows?.length) return <p className="text-sm text-muted-foreground">{t("install.noHistory")}</p>;
  return (
    <div>
      <h4 className="mb-1 text-xs font-medium uppercase text-muted-foreground">{show === "asset" ? t("install.historyDevice") : t("install.historyAsset")}</h4>
      <ul className="divide-y text-sm">
        {rows.map((r) => (
          <li key={r.id} className="py-1.5">
            <span className="font-medium">
              {show === "asset" ? (r.asset_name ?? t("install.deletedAsset")) : [r.device_model.toUpperCase(), r.serial_number ?? r.dev_eui].filter(Boolean).join(" · ")}
            </span>{" "}
            <span className="text-muted-foreground">
              <Period r={r} />
            </span>
            <Who r={r} />
          </li>
        ))}
      </ul>
    </div>
  );
}
