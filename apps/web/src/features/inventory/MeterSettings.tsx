// D130: a meter's settings, in its Inventory item -- its model (vendor, model: the meter catalog), serial number and, by
// how it is read: RS-485 (Modbus slave id, serial settings; the model's are the default) or pulses (litres per pulse,
// from its emitter's label). And who reads it. A UC100 connects to it from its device view (Meters on the RS-485 bus ›
// Add meter › this meter). API: GET /meters, /meter-models, PUT /meters/:id/config.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { registryFetch } from "@/features/registry/api";
import { utilityOfEquipmentType } from "@zc8/types";
import { meterModelsQuery, metersQuery, serialText, type RatingKind, type Serial } from "@/features/registry/meters-api";

const field = "h-8 rounded border bg-background px-2 text-sm";
const PARITY = [0, 1, 2] as const;
const PARITY_NAME = ["none", "odd", "even"] as const;

export function MeterSettings({ meterId, canEdit }: { meterId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const meters = useQuery(metersQuery);
  const models = useQuery(meterModelsQuery);
  const m = meters.data?.find((x) => x.id === meterId);
  const [draft, setDraft] = useState<{ model: string; serialNumber: string; slaveId: string; serial: Serial | null; ratings: Partial<Record<RatingKind, string>> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  if (!m) return null;
  const d = draft ?? { model: m.model ?? "", serialNumber: m.serialNumber ?? "", slaveId: m.slaveId ? String(m.slaveId) : "", serial: m.serial, ratings: Object.fromEntries(Object.entries(m.ratings ?? {}).map(([k, v]) => [k, String(v)])) };
  const model = models.data?.find((x) => x.code === d.model);
  // D150: only models of what this meter is -- a hydrometer's models for a hydrometer (its type, else its utility)
  const own = utilityOfEquipmentType(m.type);
  const choices = (models.data ?? []).filter((x) => x.code === d.model || (m.type && x.equipmentType === m.type) || (!!own && x.utility === own && !(m.type && (models.data ?? []).some((y) => y.equipmentType === m.type))) || (!m.type && !own));
  const set = (patch: Partial<typeof d>) => setDraft({ ...d, ...patch });
  const serial = d.serial ?? model?.serial ?? null;
  const setSerial = (k: keyof Serial, v: number) => set({ serial: { ...(serial ?? { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 0 }), [k]: v } });

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      await registryFetch(`/meters/${meterId}/config`, {
        method: "PUT",
        body: JSON.stringify({
          model: d.model || null,
          serialNumber: d.serialNumber.trim() || null,
          ...(model?.interface === "rs485" ? { slaveId: d.slaveId ? Number(d.slaveId) : null, serial: d.serial } : {}),
          ...(model?.ratings.length ? { ratings: Object.fromEntries(model.ratings.filter((r) => Number(d.ratings[r.kind]) > 0).map((r) => [r.kind, Number(d.ratings[r.kind])])) } : {}),
        }),
      });
      setDraft(null);
      setMsg({ text: t("meterSettings.saved") });
      await Promise.all([qc.invalidateQueries({ queryKey: ["registry"] }), qc.invalidateQueries({ queryKey: ["inventory"] })]);
    } catch (e) {
      setMsg({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="grid gap-2 rounded-lg border p-3 text-sm">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("meterSettings.title")}</h3>
      <p className="text-xs text-muted-foreground">{t("meterSettings.help")}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-0.5">
          <span className="text-xs text-muted-foreground">{t("meterSettings.model")}</span>
          <select className={field} value={d.model} disabled={!canEdit} onChange={(e) => set({ model: e.target.value })}>
            <option value="">{t("meterSettings.noModel")}</option>
            {choices.map((x) => (
              <option key={x.code} value={x.code}>
                {x.vendor} {x.model}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-0.5">
          <span className="text-xs text-muted-foreground">{t("meterSettings.serialNumber")}</span>
          <input className={field} maxLength={80} value={d.serialNumber} disabled={!canEdit} onChange={(e) => set({ serialNumber: e.target.value })} />
        </label>
        {model?.interface === "rs485" && (
          <>
            <label className="grid gap-0.5">
              <span className="text-xs text-muted-foreground">{t("meterSettings.slaveId")}</span>
              <input type="number" min={1} max={247} className={field} value={d.slaveId} disabled={!canEdit} onChange={(e) => set({ slaveId: e.target.value })} />
            </label>
            <div className="grid gap-0.5">
              <span className="text-xs text-muted-foreground">{t("meterSettings.serial", { model: serialText(model.serial) })}</span>
              <div className="flex flex-wrap gap-1">
                <select className={field} aria-label={t("meterSettings.baud")} value={serial?.baudRate ?? ""} disabled={!canEdit} onChange={(e) => setSerial("baudRate", Number(e.target.value))}>
                  {[1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200].map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
                <select className={field} aria-label={t("meterSettings.dataBits")} value={serial?.dataBits ?? 8} disabled={!canEdit} onChange={(e) => setSerial("dataBits", Number(e.target.value))}>
                  {[7, 8].map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
                <select className={field} aria-label={t("meterSettings.parity")} value={serial?.parity ?? 0} disabled={!canEdit} onChange={(e) => setSerial("parity", Number(e.target.value))}>
                  {PARITY.map((p) => (
                    <option key={p} value={p}>
                      {t(`meterSettings.parityName.${PARITY_NAME[p]}`)}
                    </option>
                  ))}
                </select>
                <select className={field} aria-label={t("meterSettings.stopBits")} value={serial?.stopBits ?? 1} disabled={!canEdit} onChange={(e) => setSerial("stopBits", Number(e.target.value))}>
                  {[1, 2].map((b) => (
                    <option key={b} value={b}>
                      {t("meterSettings.stop", { n: b })}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </>
        )}
        {model?.interface === "pulse" && (
          <div className="grid gap-0.5">
            <span className="text-xs text-muted-foreground">{t("meterSettings.lpp")}</span>
            <span className="h-8 content-center text-sm">{model.litersPerPulse ? t("meterSettings.lppValue", { n: model.litersPerPulse }) : t("meterSettings.lppUnknown")}</span>
            <span className="text-xs text-muted-foreground">{t("meterSettings.lppHelp")}</span>
          </div>
        )}
      </div>
      {/* D130: models that report relative to the meter's configuration (ABB ETE-30) need its primary values */}
      {model && model.ratings.length > 0 && (
        <div className="grid gap-1.5 rounded-md bg-muted/40 p-2">
          <span className="text-xs text-muted-foreground">{t("meterSettings.ratingsHelp")}</span>
          <div className="grid gap-2 sm:grid-cols-3">
            {model.ratings.map((r) => (
              <label key={r.kind} className="grid gap-0.5" title={r.help}>
                <span className="text-xs text-muted-foreground">{t(`meterSettings.rating.${r.kind}`)}</span>
                <input type="number" min={0} step="any" className={field} value={d.ratings[r.kind] ?? ""} disabled={!canEdit} onChange={(e) => set({ ratings: { ...d.ratings, [r.kind]: e.target.value } })} />
                <span className="text-[11px] text-muted-foreground">{r.help}</span>
              </label>
            ))}
          </div>
        </div>
      )}
      {model?.note && <p className="text-xs text-muted-foreground">{model.note}</p>}
      {model?.interface === "rs485" && !model.modbusProfile && <p className="text-xs text-amber-700 dark:text-amber-300">{t("meterSettings.noProfile")}</p>}
      {msg && <p className={`text-xs ${msg.error ? "text-destructive" : "text-muted-foreground"}`}>{msg.text}</p>}
      {/* Save always shown (disabled until something changes): a button that appears only after an edit read as missing */}
      {canEdit && (
        <div className="flex justify-end gap-2">
          {draft && (
            <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
              {t("common.cancel")}
            </Button>
          )}
          <Button type="button" size="sm" disabled={busy || !draft} onClick={() => void save()}>
            {t("meterSettings.save")}
          </Button>
        </div>
      )}
    </section>
  );
}
