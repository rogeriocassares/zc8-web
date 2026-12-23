// D140: who reads a meter, from the meter's side. Its RS-485 settings are the meter's (model -> register map, slave id,
// serial settings, ratings: Inventory › the meter › Settings); D155: attached at the supply point (SupplyMeters); attaching a UC100 takes them, shows the sensor types it will
// register (or the channels it adopts), and sends the settings downlink at once. A pulse meter is wired to a device's input.
// API: apps/api src/routes/modbus-meters.ts (meterReaderRoutes).
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Link2, Send, Unlink } from "lucide-react";
import { hasModbus } from "@zc8/types";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api";
import { API_URL } from "@/lib/host";
import { sensorTypeLabel, t } from "@/i18n";
import { meterModelsQuery, metersQuery } from "./meters-api";
import { TRANSMITTERS, devLabel, devicesQuery } from "./supply-meters-api";
import { DeviceMeasures } from "./DeviceMeasures";

type Plan = { mode: "new" | "adopt" | "replace"; slaveId: number; profile: string; sensorTypes: string[]; replaced?: number; channels?: number };
type Attached = { mode: "new" | "adopt"; sensors: number; slaveId: number; job: { id: string; status: string; label: string } | null; warning: string | null };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await apiFetch(`${API_URL}${path}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const body = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
  return body;
}

// D144: one reader per meter (the UC100 is the Modbus master, the meters its slaves: two masters collide on the bus), so
// a meter that has its reader offers no other until it is detached. `fixedDevice`: opened from that device (its form's
// Installed at), the device is already chosen.
export function MeterReaders({ meterId, canEdit, fixedDevice }: { meterId: string; canEdit: boolean; fixedDevice?: string }) {
  const qc = useQueryClient();
  const { org } = useParams({ strict: false }) as { org?: string };
  const meters = useQuery(metersQuery);
  const models = useQuery(meterModelsQuery);
  const devices = useQuery(devicesQuery);
  const [picked, setDeviceId] = useState("");
  const deviceId = fixedDevice ?? picked;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Attached | null>(null);
  const m = meters.data?.find((x) => x.id === meterId);
  const model = models.data?.find((x) => x.code === m?.model);
  const rs485 = model?.interface === "rs485";
  const base = org ? `/api/orgs/${org}/meters/${meterId}/reader` : null;
  const plan = useQuery({
    queryKey: ["registry", "meter-reader-plan", meterId, deviceId, m?.slaveId, m?.model],
    queryFn: () => call<Plan>(`${base}/plan`, { method: "POST", body: JSON.stringify({ deviceId }) }),
    enabled: !!base && !!deviceId && rs485,
    retry: false,
  });
  if (!m) return null;
  const readers = (devices.data ?? []).filter((d) => d.kind !== "gateway" && (rs485 ? hasModbus(d.device_model) && d.device_model === "uc100" : !hasModbus(d.device_model) && (TRANSMITTERS.has(d.equipment_type ?? "") || d.equipment_type === "energy_meter")));
  const refresh = () => qc.invalidateQueries({ queryKey: ["registry"] });

  async function attach() {
    setBusy(true);
    setError(null);
    try {
      setDone(await call<Attached>(base!, { method: "POST", body: JSON.stringify({ deviceId }) }));
      setDeviceId("");
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  // RS-485: the UC100 drops the meter's channels; a pulse input: nothing is wired to it any more (D150)
  async function detach(id: string, input: string | null) {
    if (!window.confirm(t(rs485 ? "meterReaders.detachConfirm" : "meterReaders.unwireConfirm"))) return;
    setBusy(true);
    setError(null);
    try {
      if (rs485) await call(`${base}/${id}`, { method: "DELETE" });
      else if (input) await call(`/api/registry/v0.1/devices/${id}/inputs/${encodeURIComponent(input)}`, { method: "PUT", body: JSON.stringify({ meter_id: null }) });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-2 text-xs">
      <span className="font-semibold uppercase tracking-wide text-muted-foreground">{t("meterReaders.title")}</span>
      {m.readBy.length ? (
        <ul className="grid gap-1">
          {[...new Map(m.readBy.map((r) => [r.deviceId, r])).values()].map((r) => (
            <li key={r.deviceId} className="flex items-center gap-2 rounded border bg-background px-2 py-1.5">
              <Link2 className="size-3.5 shrink-0 text-emerald-600" />
              <span className="min-w-0 flex-1 truncate">
                {r.model.toUpperCase()} {r.label}
                {r.slaveId ? ` · ${t("meterReaders.slave", { n: r.slaveId })}` : r.input ? ` · ${r.input}` : ""}
              </span>
              {canEdit && (rs485 || r.input) && (
                <button type="button" disabled={busy} onClick={() => void detach(r.deviceId, r.input)} title={t("meterReaders.detach")} aria-label={t("meterReaders.detach")} className="text-muted-foreground hover:text-destructive">
                  <Unlink className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-amber-700 dark:text-amber-400">{t("meterReaders.none")}</p>
      )}
      {done && (
        <p className={`rounded px-2 py-1.5 ${done.warning ? "bg-amber-500/10 text-amber-800 dark:text-amber-300" : "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"}`}>
          {t(done.mode === "adopt" ? "meterReaders.adopted" : "meterReaders.attached", { n: done.sensors, slave: done.slaveId })}{" "}
          {done.job ? t("meterReaders.sent", { label: done.job.label }) : done.warning ? t("meterReaders.notSent", { why: done.warning }) : t("meterReaders.upToDate")}
        </p>
      )}
      {canEdit && m.readBy.length > 0 && !done && <p className="text-muted-foreground">{t(rs485 ? "meterReaders.oneReader" : "meterReaders.oneReaderPulse")}</p>}
      {canEdit && !m.readBy.length && (
        <div className="grid gap-2 rounded border border-dashed p-2">
          {!model && <p className="text-amber-700 dark:text-amber-400">{t("meterReaders.needModel")}</p>}
          {rs485 && !m.slaveId && <p className="text-amber-700 dark:text-amber-400">{t("meterReaders.needSlave")}</p>}
          {model && !fixedDevice && (
            <label className="grid gap-0.5">
              <span className="text-muted-foreground">{rs485 ? t("meterReaders.pickUc100", { slave: m.slaveId ?? "?" }) : t("meterReaders.pickPulse")}</span>
              <select className="h-8 rounded border bg-background px-2" value={deviceId} onChange={(e) => (setDeviceId(e.target.value), setDone(null))}>
                <option value="">—</option>
                {readers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {devLabel(d)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {rs485 && deviceId && (
            <>
              {plan.isError && <p className="text-destructive">{(plan.error as Error).message}</p>}
              {plan.data && (
                <div className="grid gap-1">
                  <span className="text-muted-foreground">
                    {plan.data.mode === "adopt" ? t("meterReaders.willAdopt", { slave: plan.data.slaveId }) : plan.data.mode === "replace" ? t("meterReaders.willReplace", { n: plan.data.replaced ?? 0, slave: plan.data.slaveId }) : t("meterReaders.willAdd", { n: plan.data.channels ?? 0, slave: plan.data.slaveId })}
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {plan.data.sensorTypes.map((ty) => (
                      <span key={ty} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">
                        {sensorTypeLabel(ty)}
                      </span>
                    ))}
                  </div>
                  <span className="text-muted-foreground">{t("meterReaders.sendHelp")}</span>
                  <Button type="button" size="sm" disabled={busy} onClick={() => void attach()} className="justify-self-start">
                    <Send /> {t("meterReaders.attach")}
                  </Button>
                </div>
              )}
            </>
          )}
          {!rs485 && deviceId && (
            <>
              <span className="text-muted-foreground">{t("supplyMeters.wireInput", { meter: m.name })}</span>
              <DeviceMeasures key={deviceId} deviceId={deviceId} canEdit />
            </>
          )}
        </div>
      )}
      {error && <p className="text-destructive">{error}</p>}
    </div>
  );
}
