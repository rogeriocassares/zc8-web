// D129: add a supply point from a utility's supply tree (Energy / Water › Supply › Add supply point) -- where it is (a
// place, or a supply point: then it is a circuit inside it), what it is (type, name, code) and the meter that measures it
// (optional, D137: meters only). What feeds it: the tree's drag and drop (D134). API: POST /api/registry/v0.1/supply-points (apps/api
// src/routes/supply.ts), then the device through the one way a device moves (installDevice, D100). The same supply point
// can be made in Places › What's here.
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { t } from "@/i18n";
import { typeLabel } from "@/features/inventory/type-label";
import { registryFetch } from "./api";
import { assetTreeQuery } from "./install";
import { MeterPicker } from "./SupplyMeters";
import { attachMeter } from "./supply-meters-api";
import { supplyQuery, type Utility } from "./supply-api";
import { SUPPLY_TYPES } from "./supply-api";
import { measureOfType } from "@zc8/types";
import { ChevronDown, ChevronRight } from "lucide-react";

const field = "h-9 w-full rounded border bg-background px-2 text-sm";

export function AddSupplyPoint({ utility, onClose }: { utility: Utility; onClose: () => void }) {
  const qc = useQueryClient();
  const tree = useQuery(assetTreeQuery);
  const supply = useQuery(supplyQuery());
  const nodes = useMemo(() => tree.data ?? [], [tree.data]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const pathOf = (id: string | null | undefined): string => {
    const out: string[] = [];
    for (let n = id ? byId.get(id) : undefined, i = 0; n && i < 20; n = n.parent_asset_id ? byId.get(n.parent_asset_id) : undefined, i++) out.unshift(n.code ? `${n.code} · ${n.asset_name}` : n.asset_name);
    return out.join(" › ");
  };
  // where: a place, or a supply point (a circuit goes inside it) -- picked from the places tree (D133)
  const wheres = nodes
    .filter((n) => n.category === "place" || n.category === "supply")
    .map((n) => ({ id: n.id, label: pathOf(n.id), category: n.category }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  const inTree = useMemo(() => new Set(wheres.map((w) => w.id)), [wheres]);
  const kidsOf = useMemo(() => {
    const m = new Map<string | null, typeof nodes>();
    for (const n of nodes) {
      if (!inTree.has(n.id)) continue;
      const parent = n.parent_asset_id && inTree.has(n.parent_asset_id) ? n.parent_asset_id : null;
      m.set(parent, [...(m.get(parent) ?? []), n]);
    }
    for (const list of m.values()) list.sort((a, b) => (a.code ?? a.asset_name).localeCompare(b.code ?? b.asset_name, undefined, { numeric: true }));
    return m;
  }, [nodes, inTree]);
  const [open, setOpen] = useState<Set<string>>(new Set());

  // D133: only this utility's types; what it measures comes from the type
  const types = SUPPLY_TYPES.filter((x) => x.suggests === utility);
  const [whereId, setWhereId] = useState("");
  const [search, setSearch] = useState("");
  const [type, setType] = useState<string>("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [meterChoice, setMeterChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const where = whereId ? byId.get(whereId) : undefined;
  const inSupply = where?.category === "supply";
  const chosenType = type || (inSupply && utility === "energy" ? "circuit" : (types[0]?.code ?? ""));
  const measure = measureOfType(chosenType) ?? "consumption"; // D127/D133: from the type
  const utilLabel = t(`supply.util.${utility}`);
  const ofUtility = (supply.data?.supplyPoints ?? []).filter((p) => p.utility === utility && p.measure !== "condition");
  const ready = !!whereId && !!name.trim();

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const flows = measure === "consumption";
      const sp = await registryFetch<{ id: string }>("/supply-points", {
        method: "POST",
        // D137: no "fed by" here -- a point made inside a supply point (a circuit in its panel) is fed by it, the rest start
        // at the top and are placed by dragging them in the tree (D134); a condition (a reservoir) only hangs by drag
        body: JSON.stringify({ name: name.trim(), parentId: whereId, type: chosenType || null, code: code.trim() || null, utility, fedBy: flows && inSupply && ofUtility.some((p) => p.id === whereId) ? whereId : null }),
      });
      if (meterChoice) {
        try {
          await attachMeter(meterChoice, sp.id);
        } catch (e) {
          setError(t("supplyAdd.meterFailed", { error: (e as Error).message }));
          await qc.invalidateQueries({ queryKey: ["registry"] });
          return;
        }
      }
      await qc.invalidateQueries({ queryKey: ["registry"] });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const pick = (id: string) => (setWhereId(id), setType(""));
  function Branch({ n, depth }: { n: (typeof nodes)[number]; depth: number }) {
    const kids = kidsOf.get(n.id) ?? [];
    const isOpen = open.has(n.id);
    return (
      <>
        <WhereRow
          id={n.id}
          label={n.code ? `${n.code} · ${n.asset_name}` : n.asset_name}
          supply={n.category === "supply"}
          depth={depth}
          selected={whereId === n.id}
          pick={pick}
          toggle={kids.length ? () => setOpen((o) => (o.has(n.id) ? (o.delete(n.id), new Set(o)) : new Set(o).add(n.id))) : undefined}
          isOpen={isOpen}
        />
        {isOpen && kids.map((k) => <Branch key={k.id} n={k} depth={depth + 1} />)}
      </>
    );
  }

  const filtered = search.trim() ? wheres.filter((w) => w.label.toLowerCase().includes(search.trim().toLowerCase())) : wheres;

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{t("supplyAdd.title", { utility: utilLabel })}</SheetTitle>
          <SheetDescription>{t("supplyAdd.help")}</SheetDescription>
        </SheetHeader>
        <div className="grid gap-4 px-4 pb-6 text-sm">
          {/* 1. where */}
          <fieldset className="grid gap-2">
            <legend className="mb-1 font-medium">{t("supplyAdd.where")}</legend>
            <span className="text-xs text-muted-foreground">{t("supplyAdd.whereHelp")}</span>
            <input className={field} placeholder={t("supplyAdd.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
            <div className="max-h-64 overflow-y-auto rounded border p-1" role="tree">
              {search.trim()
                ? filtered.map((w) => <WhereRow key={w.id} id={w.id} label={w.label} supply={w.category === "supply"} depth={0} selected={whereId === w.id} pick={pick} />)
                : (kidsOf.get(null) ?? []).map((n) => <Branch key={n.id} n={n} depth={0} />)}
              {!wheres.length && <p className="p-2 text-xs text-muted-foreground">{t("supplyAdd.noPlaces")}</p>}
            </div>
            {where && <span className="text-xs text-muted-foreground">{t("supplyAdd.chosen", { where: pathOf(where.id) })}</span>}
          </fieldset>

          {/* 2. what it is */}
          <fieldset className="grid gap-2">
            <legend className="mb-1 font-medium">{t("supplyAdd.what")}</legend>
            <select className={field} value={chosenType} onChange={(e) => setType(e.target.value)} aria-label={t("supplyPoint.type")}>
              {types.map((x) => (
                <option key={x.code} value={x.code}>
                  {typeLabel(x.code)}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("supplyPoint.name")} aria-label={t("supplyPoint.name")} />
              <input className={`${field} w-36`} value={code} onChange={(e) => setCode(e.target.value)} placeholder={t("supplyPoint.code")} aria-label={t("supplyPoint.code")} maxLength={40} />
            </div>
            <span className="text-xs text-muted-foreground">
              <span className="font-medium">{t(`supply.measure.${measure}`)}</span> — {t(`supply.measure.${measure}Help`)}
            </span>
          </fieldset>

          {/* 3. the meter that measures it (D137: meters only -- an Inventory meter or a device that is a meter; who
              reads an Inventory meter is set afterwards, in its Edit) */}
          <fieldset className="grid gap-2">
            <legend className="mb-1 font-medium">{t("supplyAdd.meter")}</legend>
            <MeterPicker utility={utility} value={meterChoice} onChange={setMeterChoice} />
            <span className="text-xs text-muted-foreground">{t("supplyMeters.pickHelp")}</span>
          </fieldset>

          {error && <p className="rounded bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={!ready || busy} onClick={() => void save()}>
              {t("supplyAdd.save")}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function WhereRow({ id, label, supply, depth, selected, pick, toggle, isOpen }: { id: string; label: string; supply: boolean; depth: number; selected: boolean; pick: (id: string) => void; toggle?: () => void; isOpen?: boolean }) {
  return (
    <div className={`flex items-center rounded ${selected ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} style={{ paddingLeft: depth * 14 }} role="treeitem" aria-selected={selected}>
      <button type="button" className="grid size-6 shrink-0 place-items-center" onClick={toggle} disabled={!toggle} aria-label={toggle ? label : undefined} tabIndex={toggle ? 0 : -1}>
        {toggle ? isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" /> : null}
      </button>
      <button type="button" className="flex-1 truncate py-1 pr-2 text-left text-sm" onClick={() => pick(id)}>
        {supply ? "⚡ " : ""}
        {label}
      </button>
    </div>
  );
}
