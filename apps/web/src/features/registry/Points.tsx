import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, Plug, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { registryFetch } from "./api";
import { assetTreeQuery, installDevice } from "./install";
import type { Device } from "./types";
import { AssetInstallations } from "./Installations";
import { SupplyEditor } from "./Supply";

// D101: the measurement points inside one place (Places' place view) or one piece of equipment (Inventory's
// equipment view) -- "Water inlet - Bloco A": what a meter measures, and where. They are made when a meter is installed
// (the Installation panel); here they are renamed or deleted (a point still measured by a device can't be deleted).
export function PointsIn({ parentId, canEdit, withDevices = true }: { parentId: string; canEdit: boolean; withDevices?: boolean }) {
  const qc = useQueryClient();
  const tree = useQuery(assetTreeQuery);
  const points = (tree.data ?? []).filter((a) => a.parent_asset_id === parentId && a.category === "point");
  // each point's meters (the devices installed at it), uninstalled from here
  const devices = useQuery({ queryKey: ["registry", "devices"], queryFn: () => registryFetch<Device[]>("/devices") });
  const metersAt = (id: string) => (devices.data ?? []).filter((d) => d.asset_id === id);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const [supplyOf, setSupplyOf] = useState<string | null>(null); // D108: the point whose supply is being edited
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newMeasure, setNewMeasure] = useState<"consumption" | "condition">("consumption"); // D127
  const done = async () => {
    setEditing(null);
    await Promise.all([qc.invalidateQueries({ queryKey: ["registry"] }), qc.invalidateQueries({ queryKey: ["places"] }), qc.invalidateQueries({ queryKey: ["inventory"] })]);
  };
  const act = (fn: () => Promise<unknown>) => {
    setError(null);
    fn()
      .then(done)
      .catch((e: Error) => setError(e.message));
  };
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("points.title")}</h3>
      {tree.isSuccess && points.length === 0 && <p className="text-sm text-muted-foreground">{t("points.none")}</p>}
      <ul className="grid gap-1">
        {points.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-2 text-sm">
            {editing?.id === p.id ? (
              <form
                className="flex flex-1 items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (editing.name.trim()) act(() => registryFetch(`/assets/${p.id}`, { method: "PATCH", body: JSON.stringify({ asset_name: editing.name.trim() }) }));
                }}
              >
                <input autoFocus maxLength={120} value={editing.name} onChange={(e) => setEditing({ id: p.id, name: e.target.value })} aria-label={t("points.name")} className="h-7 flex-1 rounded border bg-background px-2 text-sm" />
                <button type="submit" aria-label={t("points.save")} className="text-primary">
                  <Check className="size-4" />
                </button>
                <button type="button" aria-label={t("points.cancel")} onClick={() => setEditing(null)} className="text-muted-foreground">
                  <X className="size-4" />
                </button>
              </form>
            ) : (
              <>
                <button type="button" className="flex-1 truncate text-left hover:underline" aria-expanded={historyOf === p.id} title={t("points.history")} onClick={() => setHistoryOf(historyOf === p.id ? null : p.id)}>
                  {p.asset_name}
                </button>
                {metersAt(p.id).map((d) => (
                  <span key={d.id} className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    ◄ {d.device_model.toUpperCase()} · {d.serial_number ?? d.dev_eui ?? d.id.slice(0, 8)}
                    {canEdit && (
                      <button type="button" className="rounded px-1 hover:bg-muted hover:text-foreground" title={t("places.here.uninstall")} onClick={() => act(() => installDevice(d.id, null, { note: t("places.here.note") }))}>
                        <X className="size-3" />
                      </button>
                    )}
                  </span>
                ))}
                {devices.isSuccess && metersAt(p.id).length === 0 && <span className="text-xs text-amber-700 dark:text-amber-300">{t("places.here.noMeter")}</span>}
                <button type="button" title={t("points.feedsHelp")} onClick={() => setSupplyOf(supplyOf === p.id ? null : p.id)} className="flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground">
                  <Plug className="size-3.5" /> {t("points.feeds")}
                </button>
                {canEdit && (
                  <>
                    <button type="button" aria-label={t("points.rename")} onClick={() => setEditing({ id: p.id, name: p.asset_name })} className="text-muted-foreground hover:text-foreground">
                      <Pencil className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("points.delete")}
                      onClick={() => window.confirm(t("points.deleteConfirm", { name: p.asset_name })) && act(() => registryFetch(`/assets/${p.id}`, { method: "DELETE" }))}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </>
                )}
              </>
            )}
            {supplyOf === p.id && (
              <div className="basis-full">
                <SupplyEditor pointId={p.id} onDone={() => setSupplyOf(null)} />
              </div>
            )}
            {historyOf === p.id && (
              <div className="basis-full pl-2">
                <AssetInstallations assetId={p.id} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {/* A point without a meter yet (a panel, an inlet): its supply can be wired before the meters arrive */}
      {canEdit && (
        <form
          className="mt-2 flex flex-wrap items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            const name = newName.trim();
            if (!name) return;
            setError(null);
            registryFetch<{ id?: string }>("/points", { method: "POST", body: JSON.stringify({ name, parent_id: parentId, measure: newMeasure }) })
              .then(async (r) => {
                setNewName("");
                await done();
                const id = (r as { id?: string } | null)?.id;
                if (id) setSupplyOf(id); // straight to "what feeds it"
              })
              .catch((err: Error) => setError(err.message));
          }}
        >
          <input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={120} placeholder={t("points.newPlaceholder")} aria-label={t("points.add")} className="h-7 min-w-48 flex-1 rounded border bg-background px-2 text-sm" />
          <select value={newMeasure} onChange={(e) => setNewMeasure(e.target.value as "consumption" | "condition")} aria-label={t("supply.measure.label")} title={t(`supply.measure.${newMeasure}Help`)} className="h-7 rounded border bg-background px-1.5 text-xs">
            <option value="consumption">{t("supply.measure.consumption")}</option>
            <option value="condition">{t("supply.measure.condition")}</option>
          </select>
          <Button type="submit" size="xs" variant="outline" disabled={!newName.trim()}>
            <Plus /> {t("points.add")}
          </Button>
        </form>
      )}
      {error && <p className="mt-1 text-sm text-destructive">{error}</p>}
      {withDevices && (
        <>
          <h3 className="mt-4 mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("points.devicesHere")}</h3>
          <AssetInstallations assetId={parentId} />
        </>
      )}
    </section>
  );
}
