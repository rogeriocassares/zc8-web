// D130: the meter catalog (platform admins, /admin › Catalog): models of meters -- they measure and send nothing -- with
// what reads them (interface), their default RS-485 serial settings and the UC100 register profile they use (profiles come
// only from the UC100 workbook, apps/api src/modbus/profiles.json). API: /api/platform/meter-models.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EQUIPMENT_TYPES } from "@zc8/types";
import { Button } from "@/components/ui/button";
import { adminCall } from "@/lib/admin-api";
import { t } from "@/i18n";
import { typeLabel } from "@/features/inventory/type-label";
import { serialText, type MeterModel, type Serial } from "@/features/registry/meters-api";

const input = "h-8 rounded border bg-background px-2 text-sm";
const METER_TYPES = EQUIPMENT_TYPES.filter((x) => x.role === "meter");
const query = { queryKey: ["admin", "meter-models"] as const, queryFn: () => adminCall("GET", "/api/platform/meter-models") as Promise<{ models: MeterModel[]; profiles: { code: string; vendor: string; model: string }[] }> };
type Draft = { code: string; vendor: string; model: string; equipmentType: string; interface: MeterModel["interface"]; modbusProfile: string; serial: Serial | null; lpp: string; note: string };
const empty: Draft = { code: "", vendor: "", model: "", equipmentType: "energy_meter", interface: "rs485", modbusProfile: "", serial: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 0 }, lpp: "", note: "" };

export function MeterCatalogAdmin({ vendors }: { vendors: { code: string; name: string }[] }) {
  const qc = useQueryClient();
  const q = useQuery(query);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
    onSuccess: () => setDraft(null),
    onSettled: () => qc.invalidateQueries({ queryKey: ["admin", "meter-models"] }),
  });
  const set = (patch: Partial<Draft>) => setDraft({ ...(draft ?? empty), ...patch });
  const edit = (m: MeterModel) => setDraft({ code: m.code, vendor: m.vendorCode, model: m.model, equipmentType: m.equipmentType, interface: m.interface, modbusProfile: m.modbusProfile ?? "", serial: m.serial, lpp: m.litersPerPulse ? String(m.litersPerPulse) : "", note: m.note ?? "" });
  const save = (d: Draft) =>
    run.mutate(() =>
      adminCall("PUT", `/api/platform/meter-models/${encodeURIComponent(d.code)}`, {
        vendor: d.vendor,
        model: d.model,
        equipmentType: d.equipmentType,
        interface: d.interface,
        modbusProfile: d.interface === "rs485" ? d.modbusProfile || null : null,
        serial: d.interface === "rs485" ? d.serial : null,
        litersPerPulse: d.interface === "pulse" && Number(d.lpp) > 0 ? Number(d.lpp) : null,
        note: d.note || null,
      }),
    );
  const sr = (draft?.serial ?? empty.serial)!;
  const setSerial = (k: keyof Serial, v: number) => set({ serial: { ...sr, [k]: v } });

  return (
    <section className="mt-4 rounded-xl border bg-card p-4 shadow-xs">
      <div className="mb-1 flex items-center gap-2">
        <h2 className="flex-1 font-semibold">{t("meterCatalog.title")}</h2>
        <Button size="sm" variant="outline" onClick={() => setDraft(empty)}>
          + {t("meterCatalog.add")}
        </Button>
      </div>
      <p className="mb-3 text-sm text-muted-foreground">{t("meterCatalog.help")}</p>
      {error && <div className="mb-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>}
      {draft && (
        <form
          className="mb-3 grid gap-2 rounded-lg border bg-muted/30 p-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            save(draft);
          }}
        >
          <input required placeholder={t("meterCatalog.code")} value={draft.code} onChange={(e) => set({ code: e.target.value })} className={input} />
          <select required value={draft.vendor} onChange={(e) => set({ vendor: e.target.value })} className={input}>
            <option value="">{t("meterCatalog.vendor")}</option>
            {vendors.map((v) => (
              <option key={v.code} value={v.code}>
                {v.name}
              </option>
            ))}
          </select>
          <input required placeholder={t("meterCatalog.model")} value={draft.model} onChange={(e) => set({ model: e.target.value })} className={input} />
          <select value={draft.equipmentType} onChange={(e) => set({ equipmentType: e.target.value })} className={input}>
            {METER_TYPES.map((x) => (
              <option key={x.code} value={x.code}>
                {typeLabel(x.code)}
              </option>
            ))}
          </select>
          <select value={draft.interface} onChange={(e) => set({ interface: e.target.value as Draft["interface"] })} className={input}>
            {(["rs485", "pulse", "analog", "mbus"] as const).map((i) => (
              <option key={i} value={i}>
                {t(`meterCatalog.interface.${i}`)}
              </option>
            ))}
          </select>
          {draft.interface === "rs485" && (
            <>
              <select value={draft.modbusProfile} onChange={(e) => set({ modbusProfile: e.target.value })} className={input}>
                <option value="">{t("meterCatalog.noProfile")}</option>
                {(q.data?.profiles ?? []).map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.vendor} {p.model} ({p.code})
                  </option>
                ))}
              </select>
              <div className="flex flex-wrap gap-1 sm:col-span-2">
                <span className="self-center text-xs text-muted-foreground">{t("meterCatalog.serial")}</span>
                <select aria-label={t("meterSettings.baud")} value={sr.baudRate} onChange={(e) => setSerial("baudRate", Number(e.target.value))} className={input}>
                  {[1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200].map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
                <select aria-label={t("meterSettings.dataBits")} value={sr.dataBits} onChange={(e) => setSerial("dataBits", Number(e.target.value))} className={input}>
                  {[7, 8].map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
                <select aria-label={t("meterSettings.parity")} value={sr.parity} onChange={(e) => setSerial("parity", Number(e.target.value))} className={input}>
                  {(["none", "odd", "even"] as const).map((p, i) => (
                    <option key={p} value={i}>
                      {t(`meterSettings.parityName.${p}`)}
                    </option>
                  ))}
                </select>
                <select aria-label={t("meterSettings.stopBits")} value={sr.stopBits} onChange={(e) => setSerial("stopBits", Number(e.target.value))} className={input}>
                  {[1, 2].map((b) => (
                    <option key={b} value={b}>
                      {t("meterSettings.stop", { n: b })}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
          {draft.interface === "pulse" && <input type="number" min={0} step="any" placeholder={t("meterCatalog.lpp")} value={draft.lpp} onChange={(e) => set({ lpp: e.target.value })} className={input} />}
          <input placeholder={t("meterCatalog.note")} value={draft.note} onChange={(e) => set({ note: e.target.value })} className={`${input} sm:col-span-2`} />
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={run.isPending}>
              {t("meterCatalog.save")}
            </Button>
          </div>
        </form>
      )}
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <th className="py-1 pr-2 font-medium">{t("meterCatalog.model")}</th>
            <th className="py-1 pr-2 font-medium">{t("meterCatalog.type")}</th>
            <th className="py-1 pr-2 font-medium">{t("meterCatalog.read")}</th>
            <th className="py-1 font-medium" />
          </tr>
        </thead>
        <tbody>
          {(q.data?.models ?? []).map((m) => (
            <tr key={m.code} className="border-t align-top">
              <td className="py-1 pr-2">
                <div className="font-medium">
                  {m.vendor} {m.model}
                </div>
                <div className="font-mono text-xs text-muted-foreground">{m.code}</div>
                {m.note && <div className="text-xs text-muted-foreground">{m.note}</div>}
              </td>
              <td className="py-1 pr-2 text-xs">{typeLabel(m.equipmentType)}</td>
              <td className="py-1 pr-2 text-xs">
                {t(`meterCatalog.interface.${m.interface}`)}
                {m.interface === "pulse" && <div className="text-muted-foreground">{m.litersPerPulse ? t("meterSettings.lppValue", { n: m.litersPerPulse }) : t("meterSettings.lppUnknown")}</div>}
                {m.interface === "rs485" && (
                  <div className="text-muted-foreground">
                    {serialText(m.serial)} · {m.modbusProfile ?? <span className="text-amber-700 dark:text-amber-300">{t("meterCatalog.noProfile")}</span>}
                  </div>
                )}
              </td>
              <td className="py-1 text-right whitespace-nowrap">
                <Button size="xs" variant="ghost" onClick={() => edit(m)}>
                  {t("meterCatalog.edit")}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => window.confirm(t("meterCatalog.deleteConfirm", { model: m.model })) && run.mutate(() => adminCall("DELETE", `/api/platform/meter-models/${encodeURIComponent(m.code)}`))}>
                  {t("meterCatalog.delete")}
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
