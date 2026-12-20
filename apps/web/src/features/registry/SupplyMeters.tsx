// D137: what measures a supply point -- METERS, never the devices that only read them. A meter is either a meter of
// Inventory (a KRON Mult-K NG, a hydrometer: it sends nothing, it stands at the supply point) or a device that is a meter
// itself (a KS3000). A meter of Inventory is read by a device -- a UC100 over RS-485 (attached from the meter, D140) or a pulse input (EM300-DI, a KS3000's EDP): the data comes from that device but is registered as the meter's
// (sensors.meter_id / modbus_channels.meter_asset_id) and measures where the meter stands (D128 attributeDevice).
// Placing a meter: PUT /assets/:id/placement (re-attributes its readers' sensors); a meter device: installDevice (D100).
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Gauge, Plus, Radio, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { registryFetch } from "./api";
import { installDevice } from "./install";
import { METER_TYPES, attachMeter, devLabel, meterLabel, useMeterChoices } from "./supply-meters-api";
import { MeterReaders } from "./MeterReaders";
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
  const [reader, setReader] = useState<{ meter: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const here = (meters.data ?? []).filter((m) => m.parent === supplyId);
  const devicesHere = (devices.data ?? []).filter((d) => d.asset_id === supplyId);
  const refresh = () => qc.invalidateQueries({ queryKey: ["registry"] });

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
          <li key={m.id} className="rounded border bg-background p-2 text-xs">
            <div className="flex items-start gap-2">
              <Gauge className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{meterLabel(m, modelOf(m))}</span>
                {m.readBy.length ? (
                  <span className="block text-muted-foreground">
                    {t("supplyMeters.readBy", { list: m.readBy.map((r) => `${r.model.toUpperCase()} ${r.label}${r.slaveId ? ` #${r.slaveId}` : r.input ? ` (${r.input})` : ""}`).join(", ") })}
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="size-3" /> {t("supplyMeters.notRead")}
                  </span>
                )}
              </span>
              {canEdit && (
                <>
                  <Button type="button" size="xs" variant="ghost" onClick={() => setReader(reader?.meter === m.id ? null : { meter: m.id })}>
                    <Radio /> {t("supplyMeters.setReader")}
                  </Button>
                  <button type="button" disabled={busy} title={t("supplyMeters.remove")} aria-label={t("supplyMeters.remove")} onClick={() => window.confirm(t("supplyMeters.removeConfirm")) && void run(() => registryFetch(`/assets/${m.id}/placement`, { method: "PUT", body: JSON.stringify({ parent_id: null }) }))} className="text-muted-foreground hover:text-destructive">
                    <X className="size-3.5" />
                  </button>
                </>
              )}
            </div>
            {reader?.meter === m.id && (
              <div className="mt-2 border-t pt-2">
                {/* D140: the meter's own panel -- attach a UC100 (its settings, sensor types, downlink) or wire a pulse input */}
                <MeterReaders meterId={m.id} canEdit={canEdit} />
              </div>
            )}
          </li>
        ))}
        {devicesHere.map((d) => (
          <li key={d.id} className="flex items-start gap-2 rounded border bg-background p-2 text-xs">
            <Gauge className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{devLabel(d)}</span>
              <span className="block text-muted-foreground">{d.equipment_type && METER_TYPES.has(d.equipment_type) ? t("supplyMeters.ownData") : t("supplyMeters.installedDevice")}</span>
            </span>
            {canEdit && (
              <button type="button" disabled={busy} title={t("supplyMeters.uninstall")} aria-label={t("supplyMeters.uninstall")} onClick={() => window.confirm(t("supplyMeters.uninstallConfirm")) && void run(() => installDevice(d.id, null, { note: t("supplyMeters.uninstall") }))} className="text-muted-foreground hover:text-destructive">
                <X className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <div className="flex gap-2">
          <div className="min-w-0 flex-1">
            <MeterPicker utility={utility} supplyId={supplyId} value={pick} onChange={setPick} />
          </div>
          <Button type="button" size="sm" variant="outline" disabled={!pick || busy} onClick={() => void run(async () => (await attachMeter(pick, supplyId), setPick("")))}>
            <Plus /> {t("supplyMeters.add")}
          </Button>
        </div>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
