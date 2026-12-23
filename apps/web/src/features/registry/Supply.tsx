// D108/D129: the supply tree -- what feeds what (energy, water, gas), separate from where things are. The Energy / Water
// Centers show it with live values and the month's balance (a supply point's consumption = its children + the
// unmetered rest); each supply point's view (Places › What's here) edits its utility, upstream and served places.
// API: apps/api src/routes/supply.ts. The sensor map's flow lines are drawn from the same tree (src/routes/flows.ts).
import { measureOfType } from "@zc8/types";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight, GripVertical, Pencil, Plus, Undo2 } from "lucide-react";
import { treeDrag, type Where } from "@/components/tree-drag";
import { AddSupplyPoint } from "./AddSupplyPoint";
import { Button } from "@/components/ui/button";
import { fmtNumber, t } from "@/i18n";
import { registryFetch } from "./api";
import { SUPPLY_TYPES, supplyQuery, type Balance, type SupplyPoint, type Utility } from "./supply-api";
import { SwitchControl } from "./SwitchControl";
import { SupplyMeters } from "./SupplyMeters";
import { typeLabel } from "@/features/inventory/type-label";

const label = (p: { name: string; code: string | null }) => (p.code ? `${p.code} · ${p.name}` : p.name);
// D134: siblings in their saved order (drag and drop), the unordered ones after, by code/name
const bySort = (a: SupplyPoint, b: SupplyPoint) => (a.sort ?? Infinity) - (b.sort ?? Infinity) || label(a).localeCompare(label(b), undefined, { numeric: true });
// D134: the supply tree's drag and drop, like Places' tree: onto a supply point = fed by it, above/below = beside it
const supplyDrag = treeDrag<SupplyPoint>();
const DropTarget = supplyDrag.DropTarget;
const monthStart = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
};
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// D137: edit one supply point -- name, code, type (its utility and what it measures come from the type: energy is energy,
// water is water, gas is gas) and the METERS that measure it (SupplyMeters). What feeds it is the tree's drag and drop
// (D134); the places it serves aren't edited here anymore (they were only shown, never summed).
export function SupplyEditor({ supplyId, utility: viewUtility, onDone }: { supplyId: string; utility?: Utility; onDone?: () => void }) {
  const qc = useQueryClient();
  const all = useQuery(supplyQuery());
  const me = all.data?.supplyPoints.find((p) => p.id === supplyId);
  const [name, setName] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [type, setType] = useState<string | null>(null);
  const [measure, setMeasure] = useState<"consumption" | "condition" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!me) return <p className="text-xs text-muted-foreground">{t("common.loading")}</p>;
  if (!me.canEdit) return <p className="text-xs text-muted-foreground">{t("supply.readOnly")}</p>;
  const ty = type ?? me.type ?? "";
  // the utility: the supply point's, else the app it's edited from (Energy / Water), else what its type suggests
  const u = (me.utility ?? viewUtility ?? (SUPPLY_TYPES.find((x) => x.code === ty)?.suggests as Utility | undefined) ?? null) as Utility | null;
  const types = SUPPLY_TYPES.filter((x) => !u || x.suggests === u);
  const typed = measureOfType(ty || null);
  const ms = typed ?? measure ?? me.measure;
  const nm = name ?? me.name;
  const cd = code ?? me.code ?? "";

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const patch: Record<string, unknown> = {};
      if (nm.trim() && nm.trim() !== me!.name) patch.asset_name = nm.trim();
      if ((cd.trim() || null) !== (me!.code ?? null)) patch.code = cd.trim() || null;
      if ((ty || null) !== (me!.type ?? null)) patch.asset_type = ty || null;
      if (Object.keys(patch).length) await registryFetch(`/assets/${me!.id}`, { method: "PATCH", body: JSON.stringify(patch) });
      const utility = u ?? (SUPPLY_TYPES.find((x) => x.code === ty)?.suggests as Utility | undefined) ?? null;
      const supply: Record<string, unknown> = {};
      if (utility && utility !== me!.utility) supply.utility = utility;
      if (!typed && ms !== me!.measure) supply.measure = ms;
      if (Object.keys(supply).length) await registryFetch(`/supply-points/${me!.id}/supply`, { method: "PUT", body: JSON.stringify(supply) });
      await qc.invalidateQueries({ queryKey: ["registry"] });
      onDone?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
      <div className="grid gap-2 sm:grid-cols-[1fr_8rem]">
        <label className="grid gap-0.5">
          <span className="text-xs text-muted-foreground">{t("supplyEdit.name")}</span>
          <input className="h-8 rounded border bg-background px-2" value={nm} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="grid gap-0.5">
          <span className="text-xs text-muted-foreground">{t("supplyEdit.code")}</span>
          <input className="h-8 rounded border bg-background px-2 font-mono uppercase" value={cd} onChange={(e) => setCode(e.target.value.toUpperCase())} />
        </label>
      </div>
      <label className="grid gap-0.5">
        <span className="text-xs text-muted-foreground">{t("supplyEdit.type")}</span>
        <select className="h-8 rounded border bg-background px-2" value={ty} onChange={(e) => setType(e.target.value)}>
          <option value="">—</option>
          {types.map((x) => (
            <option key={x.code} value={x.code}>
              {typeLabel(x.code)}
            </option>
          ))}
        </select>
        <span className="text-[11px] text-muted-foreground">
          {u ? `${t(`supply.util.${u}`)} · ` : ""}
          {typed ? t(`supply.measure.${typed}`) : ""}
        </span>
      </label>
      {!typed && (
        <label className="grid gap-0.5">
          <span className="text-xs text-muted-foreground">{t("supply.measure.label")}</span>
          <select className="h-8 rounded border bg-background px-2" value={ms} onChange={(e) => setMeasure(e.target.value as "consumption" | "condition")}>
            <option value="consumption">{t("supply.measure.consumption")}</option>
            <option value="condition">{t("supply.measure.condition")}</option>
          </select>
          <span className="text-[11px] text-muted-foreground">{t(`supply.measure.${ms}Help`)}</span>
        </label>
      )}
      <SupplyMeters supplyId={me.id} utility={u} canEdit={me.canEdit} />
      {u === "energy" && <SwitchControl assetId={me.id} kind="circuit" canEdit={me.canEdit} />}
      {error && <p className="text-xs text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        {onDone && (
          <Button type="button" size="xs" variant="ghost" onClick={onDone}>
            {t("supplyPoint.cancel")}
          </Button>
        )}
        <Button type="button" size="xs" disabled={busy} onClick={() => void save()}>
          {t("supplyPoint.save")}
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
  const bal = useQuery({ queryKey: ["registry", "supply-balance", utility, from, to], queryFn: () => registryFetch<{ unit: string; supplyPoints: Balance[] }>(`/supply/balance?utility=${utility}&from=${from}&to=${to}`) });
  const live = useQuery({ queryKey: ["registry", "supply-live", utility], queryFn: () => registryFetch<Record<string, { value: number; unit: string }>>(`/supply/live?utility=${utility}`), refetchInterval: 30_000 });
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [moveMsg, setMoveMsg] = useState<{ text: string; error?: boolean } | null>(null);
  // D127: the tree is what flows; conditions (a tank's level, a line's pressure) are listed apart, never summed
  const supplyPoints = useMemo(() => (q.data?.supplyPoints ?? []).filter((p) => p.utility === utility && p.measure !== "condition"), [q.data, utility]);
  const conditions = (q.data?.supplyPoints ?? []).filter((p) => p.utility === utility && p.measure === "condition");
  const byId = new Map(supplyPoints.map((p) => [p.id, p]));
  const balOf = new Map((bal.data?.supplyPoints ?? []).map((b) => [b.id, b]));
  const kids = (id: string | null) => supplyPoints.filter((p) => (p.fedBy ?? null) === id).sort(bySort);
  // a top-level point is in the tree when something hangs below it or it was placed at the top (it has a place in the top
  // order, supply_sort): a water entrance starts the tree before anything is dropped into it
  const isRoot = (p: SupplyPoint) => !p.fedBy && (kids(p.id).length > 0 || p.sort !== null);
  const roots = kids(null).filter(isRoot);
  const loose = kids(null).filter((p) => !isRoot(p));
  const unassigned = (q.data?.supplyPoints ?? []).filter((p) => !p.utility && p.measure !== "condition");
  const qc = useQueryClient();

  // D134: may `d` be dropped there? `into` = fed by the target (null = the top), `before`/`after` = beside it (same
  // upstream, that spot). Only who may edit it, a point of this utility or none yet, never below itself.
  const upstreamOf = (target: SupplyPoint | null, w: Where) => (w === "into" ? (target?.id ?? null) : (target?.fedBy ?? null));
  const canDrop = (d: SupplyPoint, target: SupplyPoint | null, w: Where) => {
    if (!d.canEdit || (d.utility && d.utility !== utility) || (target && target.id === d.id)) return false;
    // D137: a reservoir (a condition) hangs on a point -- dropped onto it, or onto the header to unhang it
    if (d.measure === "condition" && w !== "into") return false;
    const up = upstreamOf(target, w);
    // already there -- except a top-level point not in the tree yet: dropped on the header it is placed at the top
    if (w === "into" && (d.fedBy ?? null) === up && d.utility && !(up === null && !isRoot(d))) return false;
    for (let cur = up, n = 0; cur && n < 1000; cur = byId.get(cur)?.fedBy ?? null, n++) if (cur === d.id) return false;
    return true;
  };
  async function drop(d: SupplyPoint, target: SupplyPoint | null, w: Where) {
    const up = upstreamOf(target, w);
    const moved = (d.fedBy ?? null) !== up || !d.utility;
    try {
      if (moved) await registryFetch(`/supply-points/${d.id}/supply`, { method: "PUT", body: JSON.stringify({ fedBy: up, ...(d.utility ? {} : { utility }) }) });
      if (w !== "into" && target && d.measure !== "condition") {
        const siblings = (up === null ? roots : kids(up)).filter((x) => x.id !== d.id);
        const at = siblings.findIndex((x) => x.id === target.id) + (w === "after" ? 1 : 0);
        await registryFetch("/supply/order", { method: "PUT", body: JSON.stringify({ fedBy: up, ids: [...siblings.slice(0, at).map((x) => x.id), d.id, ...siblings.slice(at).map((x) => x.id)] }) });
      } else if (up === null && d.measure !== "condition") {
        // to the top: last in the top order, so it stays in the tree even with nothing below it
        await registryFetch("/supply/order", { method: "PUT", body: JSON.stringify({ fedBy: null, ids: [...roots.filter((x) => x.id !== d.id).map((x) => x.id), d.id] }) });
      }
      const to = up ? byId.get(up) : null;
      setMoveMsg({ text: !moved ? t("supply.reordered", { name: d.name }) : to ? t("supply.movedInto", { name: d.name, to: label(to) }) : t("supply.movedTop", { name: d.name }) });
    } catch (e) {
      setMoveMsg({ text: (e as Error).message, error: true });
    } finally {
      void qc.invalidateQueries({ queryKey: ["registry"] });
    }
  }
  // D155: back to "Not linked yet" -- a point that feeds nothing (move its children first; the API refuses otherwise)
  async function untree(p: SupplyPoint) {
    if (!window.confirm(t("supply.untreeConfirm", { name: p.name }))) return;
    try {
      await registryFetch(`/supply-points/${p.id}/supply`, { method: "PUT", body: JSON.stringify({ untree: true }) });
      setMoveMsg({ text: t("supply.untreed", { name: p.name }) });
    } catch (e) {
      setMoveMsg({ text: (e as Error).message, error: true });
    } finally {
      void qc.invalidateQueries({ queryKey: ["registry"] });
    }
  }
  const unit = bal.data?.unit ?? (utility === "energy" ? "kWh" : "m³");

  // a plain function, not a component: the tree isn't remounted by each live refresh (a drag in progress survives it)
  const node = (p: SupplyPoint, depth: number, inTree = true): React.ReactNode => {
    const b = balOf.get(p.id);
    const v = live.data?.[p.id];
    const children = kids(p.id);
    return (
      <li key={p.id}>
        <DropTarget accepts={(d, w) => canDrop(d, p, w)} onDrop={(d, w) => void drop(d, p, w)} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md px-2 py-1.5 hover:bg-muted/50" style={{ paddingLeft: 8 + depth * 18 }}>
          {depth > 0 && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
          <span {...supplyDrag.handle(p, p.canEdit, p.name)} title={p.canEdit ? t("supply.dragToMove") : undefined} className={`min-w-0 flex-1 ${p.canEdit ? "cursor-grab active:cursor-grabbing" : ""}`}>
            <span className="flex items-center gap-1.5">
              {p.code && <span className="rounded bg-muted px-1 font-mono text-[11px] text-muted-foreground">{p.code}</span>}
              {p.canEdit && <GripVertical className="size-3.5 shrink-0 text-muted-foreground/60" />}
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
              <Pencil /> {t("supplyEdit.button")}
            </Button>
          )}
          {p.canEdit && inTree && !children.length && (
            <Button type="button" size="xs" variant="ghost" title={t("supply.untreeHelp")} onClick={() => void untree(p)}>
              <Undo2 /> {t("supply.untree")}
            </Button>
          )}
        </DropTarget>
        {editing === p.id && (
          <div className="mb-1 ml-6 max-w-md" style={{ marginLeft: 24 + depth * 18 }}>
            <SupplyEditor supplyId={p.id} utility={utility} onDone={() => setEditing(null)} />
          </div>
        )}
        {children.length > 0 && (
          <ul>
            {children.map((k) => node(k, depth + 1, inTree))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="max-w-3xl text-sm text-muted-foreground">{t("supply.help", { unit })}</p>
        <Button type="button" size="sm" onClick={() => setAdding(true)}>
          <Plus /> {t("supplyAdd.button")}
        </Button>
      </div>
      {adding && <AddSupplyPoint utility={utility} onClose={() => setAdding(false)} />}
      <section className="rounded-xl border bg-card p-2 shadow-xs">
        {moveMsg && <p className={`mb-1 rounded px-2 py-1 text-xs ${moveMsg.error ? "bg-destructive/10 text-destructive" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"}`}>{moveMsg.text}</p>}
        {/* D134: drop here = at the top (fed by nothing) */}
        <DropTarget rows={false} accepts={(d) => canDrop(d, null, "into")} onDrop={(d) => void drop(d, null, "into")} className="flex items-center gap-3 rounded-md px-2 pb-1 text-xs text-muted-foreground">
          <span className="flex-1">{t("supply.point")}</span>
          <span>{t("supply.now")}</span>
          <span className="w-28 text-right">{t("supply.month")}</span>
          <span className="w-36 text-right">{t("supply.balance")}</span>
          <span className="w-16" />
        </DropTarget>
        {roots.length === 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-muted-foreground">
            {/* D133: one Add button (above); here only the hint */}
            <span className="max-w-2xl">
              {t("supply.empty")} {t("supply.emptyHint")}
            </span>
          </div>
        )}
        <ul>
          {roots.map((r) => node(r, 0))}
        </ul>
      </section>
      {(loose.length > 0 || unassigned.length > 0) && (
        <section className="rounded-xl border bg-card p-3 shadow-xs">
          <h3 className="mb-1 text-sm font-semibold">{t("supply.notLinked")}</h3>
          <p className="mb-2 text-xs text-muted-foreground">{t("supply.notLinkedHelp")}</p>
          <ul>
            {[...loose, ...unassigned].map((p) => node(p, 0, false))}
          </ul>
        </section>
      )}
      {conditions.length > 0 && (
        <section className="rounded-xl border bg-card p-3 shadow-xs">
          <h3 className="mb-1 text-sm font-semibold">{t("supply.conditions")}</h3>
          <p className="mb-2 text-xs text-muted-foreground">{t("supply.conditionsHelp")}</p>
          <ul className="divide-y text-sm">
            {conditions.map((p) => (
              <li key={p.id} className="py-1.5">
                <div className="flex flex-wrap items-center gap-x-3 px-2">
                  <span {...supplyDrag.handle(p, p.canEdit, p.name)} title={p.canEdit ? t("supply.dragCondition") : undefined} className={`min-w-0 flex-1 ${p.canEdit ? "cursor-grab active:cursor-grabbing" : ""}`}>
                    <span className="flex items-center gap-1.5 font-medium">
                      {p.canEdit && <GripVertical className="size-3.5 shrink-0 text-muted-foreground/60" />}
                      {p.name}
                    </span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {p.path.join(" › ")}
                      {p.meters.length ? ` · ${p.meters.map((m) => m.model.toUpperCase()).join(", ")}` : ` · ${t("supply.noMeter")}`}
                      {p.fedBy && byId.get(p.fedBy) ? ` · ${t("supply.fedByName", { name: label(byId.get(p.fedBy)!) })}` : ""}
                    </span>
                  </span>
                  {p.canEdit && (
                    <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(editing === p.id ? null : p.id)}>
                      <Pencil /> {t("supplyEdit.button")}
                    </Button>
                  )}
                </div>
                {editing === p.id && (
                  <div className="mt-1 ml-6 max-w-md">
                    <SupplyEditor supplyId={p.id} utility={utility} onDone={() => setEditing(null)} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {byId.size === 0 && unassigned.length === 0 && <p className="text-sm text-muted-foreground">{t("supply.noPoints")}</p>}
    </div>
  );
}
