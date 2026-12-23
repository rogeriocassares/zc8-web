// D150: Inventory › Add › Meters & devices -- one way in for everything that measures: utility first (check boxes),
// then vendor, then model, from both catalogs: the meter catalog (meters: they measure and send nothing -- a hydrometer, a
// Mult-K) and the device catalog (devices send data). With a utility checked, only meters of it and devices that are
// meters of it (a KS3000 for energy, a level sensor for water) are offered; with none, every meter and every device (the
// readers too: a pulse counter, a UC100). Picking one opens its form: a meter's (NewEquipment) or a device's (NewDevice).
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Droplet, Flame, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { deviceModelsQuery } from "@/features/devices/catalog";
import { meterModelsQuery, type MeterModel } from "@/features/registry/meters-api";
import { sensorTypeLabel, t } from "@/i18n";
import { input } from "./ItemForm";

type Utility = "energy" | "water" | "gas";
const UTILS: { u: Utility; icon: typeof Zap; color: string }[] = [
  { u: "energy", icon: Zap, color: "text-amber-500" },
  { u: "water", icon: Droplet, color: "text-sky-500" },
  { u: "gas", icon: Flame, color: "text-orange-600" },
];
export type Picked = { kind: "meter"; model: MeterModel } | { kind: "device"; vendor: string; code: string };

export function AddMeterOrDevice({ onClose, onPick }: { onClose: () => void; onPick: (p: Picked) => void }) {
  const meters = useQuery(meterModelsQuery);
  const devices = useQuery(deviceModelsQuery);
  const [utils, setUtils] = useState<Set<Utility>>(new Set());
  const [vendor, setVendor] = useState("");
  const [pick, setPick] = useState("");
  const fits = (us: (string | null)[]) => !utils.size || us.some((u) => !!u && utils.has(u as Utility));
  const meterList = useMemo(() => (meters.data ?? []).filter((m) => fits([m.utility])), [meters.data, utils]); // eslint-disable-line react-hooks/exhaustive-deps
  // D152: a device that is a meter with pulse inputs (a KS3000) also reads pulse meters of any utility (a hydrometer, a gas
  // meter, an energy meter's kWh pulses): offered under every utility
  const pulseReader = (d: { utilities: string[]; inputs: { kind: string }[] }) => d.utilities.length > 0 && d.inputs.some((i) => i.kind === "pulse");
  const deviceList = useMemo(() => (devices.data ?? []).filter((d) => d.kind === "end_device" && (utils.size ? fits(d.utilities) || pulseReader(d) : true)), [devices.data, utils]); // eslint-disable-line react-hooks/exhaustive-deps
  const vendors = [...new Map([...meterList.map((m) => [m.vendorCode, m.vendor] as const), ...deviceList.map((d) => [d.vendor_code, d.vendor] as const)]).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const vMeters = meterList.filter((m) => m.vendorCode === vendor).sort((a, b) => a.model.localeCompare(b.model));
  const vDevices = deviceList.filter((d) => d.vendor_code === vendor).sort((a, b) => a.name.localeCompare(b.name));
  const chosenMeter = pick.startsWith("m:") ? vMeters.find((m) => m.code === pick.slice(2)) : undefined;
  const chosenDevice = pick.startsWith("d:") ? vDevices.find((d) => d.code === pick.slice(2)) : undefined;
  const toggle = (u: Utility) => {
    const n = new Set(utils);
    if (n.has(u)) n.delete(u);
    else n.add(u);
    setUtils(n);
    setVendor("");
    setPick("");
  };
  const utilText = (us: string[]) => us.map((u) => t(`inventory.utility.${u as Utility}`)).join(" + ");

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{t("inventory.add.metersDevices")}</SheetTitle>
          <SheetDescription>{t("inventory.add.pickHelp")}</SheetDescription>
        </SheetHeader>
        <div className="grid gap-4 px-4 pb-6">
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-xs text-muted-foreground">{t("inventory.add.utility")}</legend>
            <div className="flex flex-wrap gap-2">
              {UTILS.map(({ u, icon: Icon, color }) => (
                <label key={u} className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-sm has-checked:border-primary has-checked:ring-2 has-checked:ring-primary/20">
                  <input type="checkbox" checked={utils.has(u)} onChange={() => toggle(u)} className="size-3.5" />
                  <Icon className={`size-4 ${color}`} aria-hidden /> {t(`inventory.utility.${u}`)}
                </label>
              ))}
            </div>
            <span className="text-[11px] text-muted-foreground">{utils.size ? t("inventory.add.utilityOn") : t("inventory.add.utilityOff")}</span>
          </fieldset>
          <label className="grid gap-1 text-sm">
            <span className="text-xs text-muted-foreground">{t("inventory.meterPick.vendor")}</span>
            <select className={input} value={vendor} onChange={(e) => (setVendor(e.target.value), setPick(""))}>
              <option value="">{meters.isPending || devices.isPending ? t("common.loading") : t("inventory.meterPick.vendor")}</option>
              {vendors.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-xs text-muted-foreground">{t("inventory.meterPick.model")}</span>
            <select className={input} value={pick} disabled={!vendor} onChange={(e) => setPick(e.target.value)}>
              <option value="">{t("inventory.meterPick.model")}</option>
              {vMeters.length > 0 && (
                <optgroup label={t("inventory.add.groupMeters")}>
                  {vMeters.map((m) => (
                    <option key={m.code} value={`m:${m.code}`}>
                      {m.model}
                      {m.utility ? ` · ${utilText([m.utility])}` : ""}
                    </option>
                  ))}
                </optgroup>
              )}
              {vDevices.length > 0 && (
                <optgroup label={t("inventory.add.groupDevices")}>
                  {vDevices.map((d) => (
                    <option key={d.code} value={`d:${d.code}`}>
                      {d.name}
                      {d.utilities.length ? ` · ${utilText(d.utilities)}` : ""}
                      {pulseReader(d) && utils.size > 0 && !fits(d.utilities) ? ` · ${t("inventory.add.viaPulse")}` : ""}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          {chosenMeter && <p className="rounded-md bg-muted/40 p-2 text-xs text-muted-foreground">{t("inventory.add.isMeter", { iface: t(`inventory.add.iface.${chosenMeter.interface}`) })}</p>}
          {chosenDevice && (
            <div className="grid gap-1 rounded-md bg-muted/40 p-2 text-xs text-muted-foreground">
              <span>{chosenDevice.utilities.length ? t("inventory.add.isMeterDevice", { utility: utilText(chosenDevice.utilities) }) : t("inventory.add.isDevice")}</span>
              {chosenDevice.inputs
                .filter((i) => i.kind === "pulse" || i.kind === "rs485")
                .map((i) => (
                  <span key={i.input}>
                    · {t(i.kind === "rs485" ? "inventory.add.readsRs485" : "inventory.add.readsPulse", { input: i.input.toUpperCase(), types: i.types.map(sensorTypeLabel).join(", ") })}
                  </span>
                ))}
              {chosenDevice.outputs.map((o) => (
                <span key={o.output}>· {t("inventory.add.hasRelay", { output: o.output.toUpperCase() })}</span>
              ))}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={!chosenMeter && !chosenDevice} onClick={() => (chosenMeter ? onPick({ kind: "meter", model: chosenMeter }) : chosenDevice && onPick({ kind: "device", vendor: chosenDevice.vendor_code, code: chosenDevice.code }))}>
              {t("inventory.add.continue")}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
