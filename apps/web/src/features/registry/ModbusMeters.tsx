// D109: the meters a UC100 reads on its RS-485 bus. "Add meter" picks a meter profile (Kron Mult-K, Schneider PM5500 /
// PM810, DSE generators: apps/api src/modbus/profiles), its slave id, the supply point it measures and the
// quantities wanted (the profile's default channels, or chosen registers); the API writes the sensors, the channel rows
// and the UC100's desired settings. Nothing is sent until the settings are applied in the device's Commands panel.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Gauge, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api";
import { API_URL } from "@/lib/host";
import { t } from "@/i18n";
import type { Asset } from "./types";

// what Add meter needs of the asset tree (registry assets or Places' nodes)
type TreeAsset = Pick<Asset, "id" | "parent_asset_id" | "asset_name"> & { category: string | null | undefined; code?: string | null };
import { meterModelsQuery, metersQuery } from "./meters-api";

type Register = { key: string; label: string; group: string; unit: string; address: number; registerType: number; status: string; note: string; sensorType?: string; exponent?: string; conversion?: string };
type Profile = { code: string; vendor: string; model: string; equipmentType: string; serial: { baudRate: number; dataBits: number; stopBits: number; parity: number; note: string }; unmapped: number; registers: Register[]; defaults: { name: string; sensorType?: string }[] };
type PlannedChannel = { channel: number; name: string; slaveId: number; address: number; registerType: number; quantity: number; sign: number; values: { offset: number; registerKey: string; sensorType: string | null }[] };
type Meters = {
  canSend: boolean;
  serial: { baudRate: number | null; dataBits: number | null; stopBits: number | null; parity: number | null };
  meters: { slaveId: number; profile: string | null; meter: { id: string; name: string } | null; channels: { channel_id: number; name?: string }[]; values: { channel: number; offset: number; registerKey: string | null; sensorType: string; supplyPoint: { id: string; name: string } | null }[] }[];
};

async function call<T>(path: string, init: RequestInit & { readOnly?: boolean } = {}): Promise<T> {
  const res = await apiFetch(`${API_URL}${path}`, { ...init, headers: { "content-type": "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || `${res.status}`);
  return body as T;
}
const PARITY = ["N", "O", "E"];
const serialText = (s: { baudRate: number | null; dataBits: number | null; stopBits: number | null; parity: number | null }) =>
  s.baudRate ? `${s.baudRate} ${s.dataBits}${PARITY[s.parity ?? 0]}${s.stopBits}` : "—";

// D137: presetMeter = open Add meter with that meter chosen (the supply editor: "who reads this meter")
export function ModbusMeters({ org, deviceId, assets, homeId, presetMeter }: { org: string; deviceId: string; assets: TreeAsset[]; homeId: string | null; presetMeter?: string }) {
  const qc = useQueryClient();
  const base = `/api/orgs/${org}/devices/${deviceId}/modbus-meters`;
  const profiles = useQuery({ queryKey: ["modbus-profiles"], queryFn: () => call<Profile[]>("/api/modbus-profiles"), staleTime: Infinity });
  const meters = useQuery({ queryKey: ["registry", "modbus-meters", deviceId], queryFn: () => call<Meters>(base) });
  const [adding, setAdding] = useState(!!presetMeter);
  const [error, setError] = useState<string | null>(null);
  const byCode = new Map((profiles.data ?? []).map((p) => [p.code, p]));
  const refresh = () => qc.invalidateQueries({ queryKey: ["registry"] });

  async function remove(slave: number) {
    if (!window.confirm(t("meters.removeConfirm", { n: slave }))) return;
    setError(null);
    try {
      await call(`${base}/${slave}`, { method: "DELETE" });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const m = meters.data;
  return (
    <section className="rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex-1 text-sm font-semibold">{t("meters.title")}</h3>
        {m && <span className="text-xs text-muted-foreground">{t("meters.bus", { s: serialText(m.serial) })}</span>}
        {m?.canSend && !adding && (
          <Button size="xs" variant="outline" onClick={() => setAdding(true)}>
            <Gauge /> {t("meters.add")}
          </Button>
        )}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{t("meters.help")}</p>
      {m && m.meters.length === 0 && !adding && <p className="mt-2 text-sm text-muted-foreground">{t("meters.none")}</p>}
      <ul className="mt-2 grid gap-2">
        {m?.meters.map((x) => {
          const p = x.profile ? byCode.get(x.profile) : undefined;
          return (
            <li key={x.slaveId} className="rounded-md bg-muted/40 p-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-background px-1.5 font-mono text-xs">#{x.slaveId}</span>
                <span className="font-medium">{x.meter?.name ?? (p ? `${p.vendor} ${p.model}` : t("meters.unknownMeter"))}</span>
                {p && x.meter && <span className="text-xs text-muted-foreground">{p.model}</span>}
                <span className="flex-1" />
                <span className="text-xs text-muted-foreground">{t("meters.channels", { list: x.channels.map((c) => c.channel_id).join(", ") || "—" })}</span>
                {m.canSend && (
                  <button type="button" aria-label={t("meters.remove")} title={t("meters.remove")} onClick={() => void remove(x.slaveId)} className="text-muted-foreground hover:text-destructive">
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </div>
              {/* D140: channels read (or only typed into the settings) with no meter: associate them with the meter on that slave */}
              {!x.meter && m.canSend && <Associate org={org} deviceId={deviceId} slaveId={x.slaveId} onDone={(text) => (setError(text), void refresh())} />}
              <div className="mt-1 flex flex-wrap gap-1">
                {x.values.map((v) => (
                  <span key={`${v.channel}:${v.offset}`} className="rounded border bg-background px-1.5 py-0.5 text-[11px]" title={`${t("meters.channel")} ${v.channel}${v.offset ? ` (+${v.offset})` : ""} · ${v.registerKey ?? ""}${v.supplyPoint ? ` · ${v.supplyPoint.name}` : ""}`}>
                    {v.sensorType}
                  </span>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      {adding && profiles.data && (
        <AddMeter deviceId={deviceId}
          base={base}
          profiles={profiles.data}
          assets={assets}
          homeId={homeId}
          busSerial={m?.meters.length ? m.serial : undefined}
          usedSlaves={new Set(m?.meters.map((x) => x.slaveId))}
          presetMeter={presetMeter}
          onDone={async (ok) => {
            setAdding(false);
            if (ok) await refresh();
          }}
        />
      )}
    </section>
  );
}

function AddMeter({ deviceId, base, profiles, assets, homeId, busSerial, usedSlaves, presetMeter, onDone }: { deviceId: string; base: string; profiles: Profile[]; assets: TreeAsset[]; homeId: string | null; busSerial?: Meters["serial"]; usedSlaves: Set<number>; presetMeter?: string; onDone: (ok: boolean) => void }) {
  const [code, setCode] = useState(profiles[0]!.code);
  const p = profiles.find((x) => x.code === code)!;
  const [slave, setSlave] = useState(() => {
    let n = 1;
    while (usedSlaves.has(n)) n++;
    return n;
  });
  const [name, setName] = useState("");
  const [supplyId, setSupplyId] = useState("");
  // D130: connect a meter that already exists (its Inventory item) -- its model picks the profile, its slave id and supply point
  const meters = useQuery(metersQuery);
  const models = useQuery(meterModelsQuery);
  const [meterId, setMeterId] = useState("");
  const chosen = meters.data?.find((m) => m.id === meterId);
  const chosenModel = models.data?.find((x) => x.code === chosen?.model);
  const pickMeter = (id: string) => {
    setMeterId(id);
    const m = meters.data?.find((x) => x.id === id);
    const mm = models.data?.find((x) => x.code === m?.model);
    if (mm?.modbusProfile && profiles.some((x) => x.code === mm.modbusProfile)) {
      setCode(mm.modbusProfile);
      setPicked([]);
    }
    if (m?.slaveId && !usedSlaves.has(m.slaveId)) setSlave(m.slaveId);
    if (m?.parent && assets.some((a) => a.id === m.parent && a.category === "supply")) setSupplyId(m.parent);
  };
  const rs485Meters = (meters.data ?? []).filter((m) => {
    const mm = models.data?.find((x) => x.code === m.model);
    // D144: a meter has one reader -- one read by another device isn't offered
    return (!mm || mm.interface === "rs485") && m.readBy.every((r) => r.deviceId === deviceId);
  });
  const [custom, setCustom] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // D137: the meter the supply editor asked for, once the meters and models are loaded
  const presetDone = useRef(false);
  useEffect(() => {
    if (!presetMeter || presetDone.current || !meters.data || !models.data) return;
    presetDone.current = true;
    pickMeter(presetMeter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetMeter, meters.data, models.data]);
  // supply supplyPoints: the UC100's own (its panel) and the ones in it (its circuits) first
  const supplyPoints = useMemo(
    () => assets.filter((a) => a.category === "supply").sort((a, b) => Number(b.parent_asset_id === homeId || b.id === homeId) - Number(a.parent_asset_id === homeId || a.id === homeId) || a.asset_name.localeCompare(b.asset_name, undefined, { numeric: true })),
    [assets, homeId],
  );
  const body = { profile: code, slaveId: slave, registers: custom ? picked : undefined, ...(meterId ? { meterId } : {}) };
  const plan = useQuery({
    queryKey: ["registry", "modbus-plan", base, code, slave, custom ? picked.join(",") : "defaults", meterId],
    queryFn: () => call<{ channels: PlannedChannel[] }>(`${base}/plan`, { method: "POST", body: JSON.stringify(body), readOnly: true }),
    enabled: !custom || picked.length > 0,
    retry: false,
  });
  // the meter's own serial settings (its config, else its model's), else the profile's
  const ser = chosen?.serial ?? chosenModel?.serial ?? p.serial;
  const busMismatch = busSerial?.baudRate && (busSerial.baudRate !== ser.baudRate || busSerial.dataBits !== ser.dataBits || busSerial.stopBits !== ser.stopBits || busSerial.parity !== ser.parity);
  const groupMap = new Map<string, Register[]>();
  for (const r of p.registers) if (r.sensorType || showAll) groupMap.set(r.group, [...(groupMap.get(r.group) ?? []), r]);
  const groups = [...groupMap];

  async function add() {
    setBusy(true);
    setError(null);
    try {
      await call(base, { method: "POST", body: JSON.stringify({ ...body, ...(meterId ? { meterId } : { meterName: name.trim() || `${p.model} #${slave}` }), supplyId: supplyId || undefined }) });
      onDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 grid gap-3 rounded-md border bg-background p-3 text-sm">
      <label className="grid gap-0.5">
        <span className="text-xs text-muted-foreground">{t("meters.which")}</span>
        <select className="h-8 rounded border bg-background px-2" value={meterId} onChange={(e) => pickMeter(e.target.value)}>
          <option value="">{t("meters.newMeter")}</option>
          {rs485Meters.map((m) => {
            const mm = models.data?.find((x) => x.code === m.model);
            return (
              <option key={m.id} value={m.id}>
                {[m.itemCode, m.name, mm ? `${mm.vendor} ${mm.model}` : null, m.slaveId ? `#${m.slaveId}` : null, m.readBy.length ? t("meters.alreadyRead") : null].filter(Boolean).join(" · ")}
              </option>
            );
          })}
        </select>
        <span className="text-xs text-muted-foreground">{t("meters.whichHelp")}</span>
      </label>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-0.5">
          <span className="text-xs text-muted-foreground">{t("meters.profile")}</span>
          <select className="h-8 rounded border bg-background px-2" value={code} onChange={(e) => (setCode(e.target.value), setPicked([]))}>
            {profiles.map((x) => (
              <option key={x.code} value={x.code}>
                {x.vendor} {x.model}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-0.5">
          <span className="text-xs text-muted-foreground">{t("meters.slave")}</span>
          <input type="number" min={1} max={247} className="h-8 rounded border bg-background px-2" value={slave} onChange={(e) => setSlave(Number(e.target.value))} />
        </label>
        {!meterId && (
          <label className="grid gap-0.5">
            <span className="text-xs text-muted-foreground">{t("meters.meterName")}</span>
            <input className="h-8 rounded border bg-background px-2" maxLength={120} placeholder={`${p.model} #${slave}`} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label className="grid gap-0.5">
          <span className="text-xs text-muted-foreground">{t("meters.point")}</span>
          <select className="h-8 rounded border bg-background px-2" value={supplyId} onChange={(e) => setSupplyId(e.target.value)}>
            <option value="">{t("meters.noPoint")}</option>
            {supplyPoints.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code ? `${a.code} · ` : ""}{a.asset_name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className={`text-xs ${busMismatch ? "font-medium text-destructive" : "text-muted-foreground"}`}>
        {t("meters.serial", { s: serialText(ser) })}
        {busMismatch ? ` · ${t("meters.serialMismatch")}` : ""}
        {p.serial.note ? ` · ${p.serial.note}` : ""}
      </p>
      <div className="flex flex-wrap gap-3 text-xs">
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={!custom} onChange={() => setCustom(false)} /> {t("meters.defaults", { n: p.defaults.length })}
        </label>
        {p.registers.length > 0 && (
          <label className="flex items-center gap-1.5">
            <input type="radio" checked={custom} onChange={() => (setCustom(true), setPicked((x) => (x.length ? x : p.registers.filter((r) => p.defaults.some((d) => d.sensorType && d.sensorType === r.sensorType)).map((r) => r.key))))} /> {t("meters.choose")}
          </label>
        )}
      </div>
      {custom && (
        <div className="max-h-72 overflow-y-auto rounded border p-2">
          {groups.map(([g, regs]) => (
            <div key={g} className="mb-2">
              <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{g}</div>
              <div className="grid gap-0.5 sm:grid-cols-2">
                {regs.map((r) => (
                  <label key={r.key} className="flex items-start gap-1.5 text-xs" title={[r.note, r.conversion].filter(Boolean).join(" · ")}>
                    <input type="checkbox" className="mt-0.5" disabled={!r.sensorType} checked={picked.includes(r.key)} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, r.key] : x.filter((k) => k !== r.key)))} />
                    <span>
                      <span className="font-mono">{r.key}</span> {r.label} <span className="text-muted-foreground">({r.unit} · @{r.address})</span>
                      {r.sensorType && <span className="ml-1 rounded bg-muted px-1">{r.sensorType}</span>}
                      {r.status !== "confirmed" && <span className="ml-1 rounded bg-amber-500/15 px-1 text-amber-700 dark:text-amber-300">{t(`meters.status.${r.status}` as "meters.status.inferred")}</span>}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          ))}
          {p.unmapped > 0 && (
            <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setShowAll(!showAll)}>
              {t("meters.unmapped", { n: p.unmapped })}
            </button>
          )}
        </div>
      )}
      {plan.error && <p className="text-xs text-destructive">{(plan.error as Error).message}</p>}
      {plan.data && (
        <div className="overflow-x-auto rounded border">
          <table className="w-full text-xs">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="px-2 py-1">{t("meters.channel")}</th>
                <th className="px-2 py-1">{t("meters.name")}</th>
                <th className="px-2 py-1">{t("meters.address")}</th>
                <th className="px-2 py-1">{t("meters.quantity")}</th>
                <th className="px-2 py-1">{t("meters.sensorTypes")}</th>
              </tr>
            </thead>
            <tbody>
              {plan.data.channels.map((c) => (
                <tr key={c.channel} className="border-t">
                  <td className="px-2 py-1 tabular-nums">{c.channel}</td>
                  <td className="px-2 py-1 font-mono">{c.name}</td>
                  <td className="px-2 py-1 tabular-nums">{c.address}</td>
                  <td className="px-2 py-1 tabular-nums">{c.quantity}</td>
                  <td className="px-2 py-1">{c.values.map((v) => v.sensorType ?? t("meters.scaleOnly")).join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{t("meters.applyHint")}</p>
      {error && <p className="text-xs text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button size="xs" variant="ghost" onClick={() => onDone(false)}>
          {t("supplyPoint.cancel")}
        </Button>
        <Button size="xs" disabled={busy || !plan.data || !!busMismatch} onClick={() => void add()}>
          {t("meters.addConfirm")}
        </Button>
      </div>
    </div>
  );
}

// D140: a slave on this UC100 without a meter -- pick the Inventory meter it is: the meter takes this slave id (its settings),
// then is attached from its side (adopts the channels, or replaces channels only typed into the settings) and the
// settings go out by downlink.
function Associate({ org, deviceId, slaveId, onDone }: { org: string; deviceId: string; slaveId: number; onDone: (msg: string | null) => void }) {
  const meters = useQuery(metersQuery);
  const models = useQuery(meterModelsQuery);
  const [busy, setBusy] = useState(false);
  const rs485 = (meters.data ?? []).filter((mt) => models.data?.find((x) => x.code === mt.model)?.interface === "rs485" && !mt.readBy.length); // D144: one reader per meter
  async function pick(meterId: string) {
    if (!meterId) return;
    const mt = rs485.find((x) => x.id === meterId);
    setBusy(true);
    try {
      if (mt && mt.slaveId !== slaveId) await call(`/api/registry/v0.1/meters/${meterId}/config`, { method: "PUT", body: JSON.stringify({ slaveId }) });
      const r = await call<{ job: { label: string } | null; warning: string | null }>(`/api/orgs/${org}/meters/${meterId}/reader`, { method: "POST", body: JSON.stringify({ deviceId }) });
      onDone(r.warning ? t("meterReaders.notSent", { why: r.warning }) : null);
    } catch (e) {
      onDone((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <label className="mt-1 flex flex-wrap items-center gap-2 text-xs">
      <span className="text-amber-700 dark:text-amber-400">{t("meters.noMeterHere")}</span>
      <select className="h-7 rounded border bg-background px-1.5" disabled={busy} value="" onChange={(e) => void pick(e.target.value)}>
        <option value="">{t("meters.associate")}</option>
        {rs485.map((mt) => {
          const mm = models.data?.find((x) => x.code === mt.model);
          return (
            <option key={mt.id} value={mt.id}>
              {[mt.itemCode, mt.name, mm ? `${mm.vendor} ${mm.model}` : null, mt.slaveId ? `#${mt.slaveId}` : null].filter(Boolean).join(" · ")}
            </option>
          );
        })}
      </select>
    </label>
  );
}
