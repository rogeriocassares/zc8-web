// D137/D150: what measures a supply point -- METERS of its utility, never the devices that only read them. A meter is
// either a meter of Inventory (a KRON Mult-K NG, a hydrometer: it sends nothing, it stands at the supply point) or a device
// that is a meter itself (a KS3000, a level sensor). A meter of Inventory is read by a device -- a UC100 over RS-485 or a
// pulse input (EM300-DI, a KS3000's EDP) -- and D155 sets that HERE, at the supply point (Places / Energy-Water › Supply):
// with Meters open, each meter shows Who reads it (MeterReaders), each meter device its inputs (DeviceMeasures) and outputs
// (DeviceOutputs). Inventory keeps only the item's own data. A reader installed straight at a supply point (before D150) is
// shown with a warning: its readings count only once it is attached to a meter.
// Placing a meter: PUT /assets/:id/placement (the API refuses a meter of another utility); a meter device: installDevice.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Gauge, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { registryFetch } from "./api";
import { installDevice } from "./install";
import { MeterReaders } from "./MeterReaders";
import { DeviceMeasures } from "./DeviceMeasures";
import { DeviceOutputs } from "./DeviceOutputs";
import { METER_TYPES, TRANSMITTERS, attachMeter, devLabel, meterLabel, useMeterChoices } from "./supply-meters-api";
import type { Utility } from "./supply-api";

export function MeterPicker({ utility, supplyId, value, onChange }: { utility: Utility | null; supplyId?: string; value: string; onChange: (v: string) => void }) {
  const { meterList, deviceList, modelOf } = useMeterChoices(utility, supplyId);
  return (
    <select className="h-9 w-full rounded border bg-background px-2 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("supplyMeters.none")}</option>
      {meterList.length > 0 && (
        <optgroup label={t("supplyMeters.inventoryMeters")}>
          {meterList.map((m) => (
            <option key={m.id} value={`m:${m.id}`}>
              {meterLabel(m, modelOf(m))}
              {m.at ? ` (${t("supplyMeters.nowAt", { at: m.at })})` : ""}
            </option>
          ))}
        </optgroup>
      )}
      {deviceList.length > 0 && (
        <optgroup label={t("supplyMeters.meterDevices")}>
          {deviceList.map((d) => (
            <option key={d.id} value={`d:${d.id}`}>
              {devLabel(d)}
              {d.asset_id ? ` (${t("supplyAdd.moves")})` : ""}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

export function SupplyMeters({ supplyId, utility, canEdit }: { supplyId: string; utility: Utility | null; canEdit: boolean }) {
  const qc = useQueryClient();
  const { meters, devices, modelOf } = useMeterChoices(utility, supplyId);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const here = (meters.data ?? []).filter((m) => m.parent === supplyId);
  const devicesHere = (devices.data ?? []).filter((d) => d.asset_id === supplyId);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["registry"] }), qc.invalidateQueries({ queryKey: ["places"] }), qc.invalidateQueries({ queryKey: ["inventory"] })]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-2">
      <span className="text-xs text-muted-foreground">{t("supplyMeters.title")}</span>
      {!here.length && !devicesHere.length && <p className="text-xs text-muted-foreground">{t("supplyMeters.empty")}</p>}
      <ul className="grid gap-1.5">
        {here.map((m) => (
          <li key={m.id} className="flex items-start gap-2 rounded border bg-background p-2 text-xs">
            <Gauge className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <span className="block font-medium">{meterLabel(m, modelOf(m))}</span>
              {canEdit ? (
                <div className="mt-1">
                  <MeterReaders meterId={m.id} canEdit />
                </div>
              ) : m.readBy.length ? (
                <span className="block text-muted-foreground">
                  {t("supplyMeters.readBy", { list: m.readBy.map((r) => `${r.model.toUpperCase()} ${r.label}${r.slaveId ? ` #${r.slaveId}` : r.input ? ` (${r.input})` : ""}`).join(", ") })}
                </span>
              ) : (
                <span className="flex flex-wrap items-center gap-1 text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="size-3" /> {t("supplyMeters.notRead")} {t("supplyMeters.attachHere")}
                </span>
              )}
            </div>
            {canEdit && (
              <button type="button" disabled={busy} title={t("supplyMeters.remove")} aria-label={t("supplyMeters.remove")} onClick={() => window.confirm(t("supplyMeters.removeConfirm")) && void run(() => registryFetch(`/assets/${m.id}/placement`, { method: "PUT", body: JSON.stringify({ parent_id: null }) }))} className="text-muted-foreground hover:text-destructive">
                <X className="size-3.5" />
              </button>
            )}
          </li>
        ))}
        {devicesHere.map((d) => {
          const reader = TRANSMITTERS.has(d.equipment_type ?? "");
          return (
            <li key={d.id} className={`flex items-start gap-2 rounded border p-2 text-xs ${reader ? "border-amber-500/40 bg-amber-500/5" : "bg-background"}`}>
              {reader ? <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" /> : <Gauge className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
              <div className="min-w-0 flex-1">
                <span className="block font-medium">{devLabel(d)}</span>
                {reader ? (
                  <span className="block text-amber-700 dark:text-amber-400">{t("supplyMeters.readerHere")}</span>
                ) : (
                  <span className="block text-muted-foreground">{d.equipment_type && METER_TYPES.has(d.equipment_type) ? t("supplyMeters.ownData") : t("supplyMeters.installedDevice")}</span>
                )}
                {/* D155: a meter device's pulse inputs (KS3000 EDP-1/2 -> water / gas meters) and relay outputs, wired here */}
                {!reader && canEdit && (
                  <div className="mt-1 grid gap-1.5">
                    <DeviceMeasures deviceId={d.id} canEdit />
                    <DeviceOutputs deviceId={d.id} canEdit />
                  </div>
                )}
              </div>
              {canEdit && (
                <button type="button" disabled={busy} title={t("supplyMeters.uninstall")} aria-label={t("supplyMeters.uninstall")} onClick={() => window.confirm(t("supplyMeters.uninstallConfirm")) && void run(() => installDevice(d.id, null, { note: t("supplyMeters.uninstall") }))} className="text-muted-foreground hover:text-destructive">
                  <X className="size-3.5" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {canEdit && (
        <>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <MeterPicker utility={utility} supplyId={supplyId} value={pick} onChange={setPick} />
            </div>
            <Button type="button" size="sm" variant="outline" disabled={!pick || busy} onClick={() => void run(async () => (await attachMeter(pick, supplyId), setPick("")))}>
              <Plus /> {t("supplyMeters.add")}
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">{utility ? t("supplyMeters.pickHelpUtility", { utility: t(`supply.util.${utility}`) }) : t("supplyMeters.pickHelp")}</p>
        </>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
