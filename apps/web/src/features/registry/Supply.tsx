// D108: the supply tree -- what feeds what (energy, water, gas), separate from where things are. The Energy / Water
// Centers show it with live values and the month's balance (a point's consumption = its children + the unmetered
// rest); each measurement point's view (Places, Inventory) edits its utility, upstream point and served places.
// API: apps/api src/routes/supply.ts. The sensor map's flow lines are drawn from the same tree (src/routes/flows.ts).
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight, Plug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fmtNumber, t } from "@/i18n";
import { registryFetch } from "./api";
import { assetTreeQuery } from "./install";
import { UTILITIES, supplyQuery, type Balance, type SupplyPoint, type Utility } from "./supply-api";

const label = (p: { name: string; code: string | null }) => (p.code ? `${p.code} · ${p.name}` : p.name);
const monthStart = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
};
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// One point's supply: utility, the point that feeds it, the places it serves.
export function SupplyEditor({ pointId, onDone }: { pointId: string; onDone?: () => void }) {
  const qc = useQueryClient();
  const all = useQuery(supplyQuery());
  const tree = useQuery(assetTreeQuery);
  const me = all.data?.points.find((p) => p.id === pointId);
  const [utility, setUtility] = useState<Utility | "" | null>(null);
  const [fedBy, setFedBy] = useState<string | null | undefined>(undefined);
  const [serves, setServes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!me) return <p className="text-xs text-muted-foreground">{t("common.loading")}</p>;
  const u = utility ?? me.utility ?? "";
  const up = fedBy === undefined ? me.fedBy : fedBy;
  const sv = serves ?? me.serves.map((s) => s.id);
  // upstream candidates: same utility, not itself, not something it feeds
  const below = new Set<string>();
  const walk = (id: string) => all.data!.points.filter((p) => p.fedBy === id).forEach((k) => !below.has(k.id) && (below.add(k.id), walk(k.id)));
  walk(me.id);
  const candidates = (all.data?.points ?? []).filter((p) => p.id !== me.id && p.utility === u && !below.has(p.id)).sort((a, b) => label(a).localeCompare(label(b), undefined, { numeric: true }));
  const places = (tree.data ?? []).filter((a) => a.category === "place").sort((a, b) => a.asset_name.localeCompare(b.asset_name, undefined, { numeric: true }));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await registryFetch(`/points/${me!.id}/supply`, { method: "PUT", body: JSON.stringify({ utility: u || null, fedBy: u ? (up ?? null) : null, serves: sv }) });
      await qc.invalidateQueries({ queryKey: ["registry"] });
      onDone?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!me.canEdit) return <p className="text-xs text-muted-foreground">{t("supply.readOnly")}</p>;
  return (
    <div className="grid gap-2 rounded-lg border bg-muted/30 p-2 text-sm">
      <label className="grid gap-0.5">
        <span className="text-xs text-muted-foreground">{t("supply.utility")}</span>
        <select className="h-8 rounded border bg-background px-2" value={u} onChange={(e) => (setUtility(e.target.value as Utility | ""), setFedBy(null))}>
          <option value="">—</option>
          {UTILITIES.map((x) => (
            <option key={x} value={x}>
              {t(`supply.util.${x}`)}
            </option>
          ))}
        </select>
      </label>
      {u && (
        <label className="grid gap-0.5">
          <span className="text-xs text-muted-foreground">{t("supply.fedBy")}</span>
          <select className="h-8 rounded border bg-background px-2" value={up ?? ""} onChange={(e) => setFedBy(e.target.value || null)}>
            <option value="">{t("supply.top")}</option>
            {candidates.map((p) => (
              <option key={p.id} value={p.id}>
                {label(p)}
                {p.path.length ? ` (${p.path.at(-1)})` : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">{t("supply.serves", { n: sv.length })}</summary>
        <div className="mt-1 max-h-40 overflow-y-auto rounded border bg-background p-1">
          {places.map((p) => (
            <label key={p.id} className="flex items-center gap-1.5 px-1 text-xs">
              <input type="checkbox" checked={sv.includes(p.id)} onChange={(e) => setServes(e.target.checked ? [...sv, p.id] : sv.filter((x) => x !== p.id))} />
              {p.code ? `${p.code} · ` : ""}
              {p.asset_name}
            </label>
          ))}
        </div>
      </details>
      {error && <p className="text-xs text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        {onDone && (
          <Button type="button" size="xs" variant="ghost" onClick={onDone}>
            {t("points.cancel")}
          </Button>
        )}
        <Button type="button" size="xs" disabled={busy} onClick={() => void save()}>
          {t("points.save")}
        </Button>
      </div>
    </div>
  );
}

// The supply tree of one utility, with live values and this month's balance.
export function SupplyView({ utility }: { utility: Exclude<Utility, "gas"> }) {
  const q = useQuery(supplyQuery(utility));
  const from = monthStart();
  const to = today();
  const bal = useQuery({ queryKey: ["registry", "supply-balance", utility, from, to], queryFn: () => registryFetch<{ unit: string; points: Balance[] }>(`/supply/balance?utility=${utility}&from=${from}&to=${to}`) });
  const live = useQuery({ queryKey: ["registry", "supply-live", utility], queryFn: () => registryFetch<Record<string, { value: number; unit: string }>>(`/supply/live?utility=${utility}`), refetchInterval: 30_000 });
  const [editing, setEditing] = useState<string | null>(null);
  const points = useMemo(() => (q.data?.points ?? []).filter((p) => p.utility === utility), [q.data, utility]);
  const byId = new Map(points.map((p) => [p.id, p]));
  const balOf = new Map((bal.data?.points ?? []).map((b) => [b.id, b]));
  const kids = (id: string) => points.filter((p) => p.fedBy === id).sort((a, b) => label(a).localeCompare(label(b), undefined, { numeric: true }));
  const roots = points.filter((p) => !p.fedBy && kids(p.id).length > 0);
  const loose = points.filter((p) => !p.fedBy && kids(p.id).length === 0);
  const unassigned = (q.data?.points ?? []).filter((p) => !p.utility);
  const unit = bal.data?.unit ?? (utility === "energy" ? "kWh" : "m³");

  const Node = ({ p, depth }: { p: SupplyPoint; depth: number }) => {
    const b = balOf.get(p.id);
    const v = live.data?.[p.id];
    const children = kids(p.id);
    return (
      <li>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md px-2 py-1.5 hover:bg-muted/50" style={{ paddingLeft: 8 + depth * 18 }}>
          {depth > 0 && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              {p.code && <span className="rounded bg-muted px-1 font-mono text-[11px] text-muted-foreground">{p.code}</span>}
              <span className="truncate font-medium">{p.name}</span>
            </span>
            <span className="block truncate text-[11px] text-muted-foreground">
              {p.path.join(" › ")}
              {p.meters.length ? ` · ${p.meters.map((m) => m.model.toUpperCase()).join(", ")}` : p.channels ? ` · ${t("supply.byChannel")}` : ` · ${t("supply.noMeter")}`}
              {p.serves.length ? ` · ${t("supply.servesList", { list: p.serves.map((s) => s.code ?? s.name).join(", ") })}` : ""}
            </span>
          </span>
          {v && <span className="text-sm tabular-nums">{fmtNumber(v.value, { maximumFractionDigits: 2 })} {v.unit}</span>}
          <span className="w-28 text-right text-sm tabular-nums">{b?.value !== null && b?.value !== undefined ? `${fmtNumber(b.value, { maximumFractionDigits: 1 })} ${unit}` : "—"}</span>
          <span className={`w-36 text-right text-xs tabular-nums ${b?.over ? "font-medium text-destructive" : "text-muted-foreground"}`}>
            {b?.over && <AlertTriangle className="mr-1 inline size-3.5" />}
            {b?.unmeteredShare !== null && b?.unmeteredShare !== undefined ? t("supply.unmetered", { pct: fmtNumber(b.unmeteredShare * 100, { maximumFractionDigits: 0 }) }) : children.length ? t("supply.noBalance") : ""}
          </span>
          {p.canEdit && (
            <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(editing === p.id ? null : p.id)}>
              <Plug /> {t("supply.edit")}
            </Button>
          )}
        </div>
        {editing === p.id && (
          <div className="mb-1 ml-6 max-w-md" style={{ marginLeft: 24 + depth * 18 }}>
            <SupplyEditor pointId={p.id} onDone={() => setEditing(null)} />
          </div>
        )}
        {children.length > 0 && (
          <ul>
            {children.map((k) => (
              <Node key={k.id} p={k} depth={depth + 1} />
            ))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">{t("supply.help", { unit })}</p>
      <section className="rounded-xl border bg-card p-2 shadow-xs">
        <div className="flex items-center gap-3 px-2 pb-1 text-xs text-muted-foreground">
          <span className="flex-1">{t("supply.point")}</span>
          <span>{t("supply.now")}</span>
          <span className="w-28 text-right">{t("supply.month")}</span>
          <span className="w-36 text-right">{t("supply.balance")}</span>
          <span className="w-16" />
        </div>
        {roots.length === 0 && <p className="p-4 text-sm text-muted-foreground">{t("supply.empty")}</p>}
        <ul>
          {roots.map((r) => (
            <Node key={r.id} p={r} depth={0} />
          ))}
        </ul>
      </section>
      {(loose.length > 0 || unassigned.length > 0) && (
        <section className="rounded-xl border bg-card p-3 shadow-xs">
          <h3 className="mb-1 text-sm font-semibold">{t("supply.notLinked")}</h3>
          <p className="mb-2 text-xs text-muted-foreground">{t("supply.notLinkedHelp")}</p>
          <ul>
            {[...loose, ...unassigned].map((p) => (
              <Node key={p.id} p={p} depth={0} />
            ))}
          </ul>
        </section>
      )}
      {byId.size === 0 && unassigned.length === 0 && <p className="text-sm text-muted-foreground">{t("supply.noPoints")}</p>}
    </div>
  );
}
