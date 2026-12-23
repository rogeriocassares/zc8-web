// D152: what a device's outputs switch, in its Inventory item. A relay (the KS3000's relay 1) is wired to ONE thing: an
// energy supply point (a circuit, a capacitor bank's panel: a circuit enabler) or a valve / pump (equipment, standing at a
// water or gas supply point). The thing then shows On / Off (SwitchControl). One switch per thing: the API refuses a
// second. API: GET / PUT /api/registry/v0.1/devices/:id/outputs[/:output].
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Power } from "lucide-react";
import { utilityOfEquipmentType } from "@zc8/types";
import { t } from "@/i18n";
import { typeLabel } from "@/features/inventory/type-label";
import { assetsQuery } from "@/features/places/here";
import { registryFetch } from "./api";

type Output = { output: string; kind: string; command: string; note: string | null; target: { id: string; name: string; code: string | null; category: string | null; type: string | null } | null };
const SWITCHED = new Set(["valve", "solenoid_valve", "pump"]);
const outputsKey = (id: string) => ["registry", "outputs", id] as const;

export function DeviceOutputs({ deviceId, canEdit }: { deviceId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: outputsKey(deviceId), queryFn: () => registryFetch<Output[]>(`/devices/${deviceId}/outputs`) });
  const tree = useQuery({ ...assetsQuery, enabled: canEdit });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!q.data?.length) return null;
  const nodes = tree.data ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const name = (id: string) => {
    const n = byId.get(id);
    return n ? `${n.code ? `${n.code} · ` : ""}${n.asset_name}` : "";
  };
  const where = (id: string | null) => {
    const p = id ? byId.get(id) : undefined;
    return p ? ` (${name(p.id)})` : "";
  };
  const circuits = nodes.filter((n) => n.category === "supply" && (n.utility ?? utilityOfEquipmentType(n.asset_type)) === "energy").sort((a, b) => name(a.id).localeCompare(name(b.id), undefined, { numeric: true }));
  const valves = nodes.filter((n) => n.category === "equipment" && SWITCHED.has(n.asset_type ?? "")).sort((a, b) => name(a.id).localeCompare(name(b.id), undefined, { numeric: true }));

  async function wire(output: string, target: string | null) {
    setBusy(output);
    setError(null);
    try {
      await registryFetch(`/devices/${deviceId}/outputs/${encodeURIComponent(output)}`, { method: "PUT", body: JSON.stringify({ target_id: target }) });
      await Promise.all([qc.invalidateQueries({ queryKey: outputsKey(deviceId) }), qc.invalidateQueries({ queryKey: ["registry", "switches"] })]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <section className="grid gap-2 rounded-lg border p-3 text-sm">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <Power className="size-4 text-muted-foreground" /> {t("outputs.title")}
      </h3>
      <p className="text-xs text-muted-foreground">{t("outputs.help")}</p>
      {q.data.map((o) => (
        <label key={o.output} className="grid gap-1 sm:grid-cols-[8rem_1fr] sm:items-center">
          <span className="text-xs text-muted-foreground" title={o.note ?? undefined}>
            {t("outputs.relay", { output: o.output.toUpperCase() })}
          </span>
          {canEdit ? (
            <select className="h-8 rounded-md border bg-background px-2 text-sm" value={o.target?.id ?? ""} disabled={busy === o.output} onChange={(e) => void wire(o.output, e.target.value || null)}>
              <option value="">{t("outputs.nothing")}</option>
              {circuits.length > 0 && (
                <optgroup label={t("outputs.circuits")}>
                  {circuits.map((n) => (
                    <option key={n.id} value={n.id}>
                      {name(n.id)} · {typeLabel(n.asset_type)}
                    </option>
                  ))}
                </optgroup>
              )}
              {valves.length > 0 && (
                <optgroup label={t("outputs.valves")}>
                  {valves.map((n) => (
                    <option key={n.id} value={n.id}>
                      {name(n.id)} · {typeLabel(n.asset_type)}
                      {where(n.parent_asset_id)}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          ) : (
            <span>{o.target ? `${o.target.code ? `${o.target.code} · ` : ""}${o.target.name}` : t("outputs.nothing")}</span>
          )}
        </label>
      ))}
      {o0Note(q.data) && <p className="text-[11px] text-muted-foreground">{o0Note(q.data)}</p>}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </section>
  );
}
const o0Note = (outs: Output[]) => outs.find((o) => o.note)?.note ?? null;
