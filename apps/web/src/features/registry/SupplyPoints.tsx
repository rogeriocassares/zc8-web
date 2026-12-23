// D129: supply points -- a panel, a circuit in it, a water tank, a water entrance: the spots of a supply network in a
// place. One card each (Places › What's here): code, name, type, utility, pipe size (water / gas, DN); "measured" while a
// meter of its utility is there and sends data (a meter device, or an Inventory meter read by a device); its meters; the
// supply points inside it (a panel's circuits). From the card: add a meter of its utility (D150: never a reader -- a
// UC100 or a pulse counter is attached to its meter, here under Meters since D155), edit the name / code / pipe size, its history, delete. Supply points inside one (a panel's
// circuits) and supply links (fed by / serves) are made in Energy/Water › Supply, by drag and drop (D134, D137) --
// not from the card (D149: two ways to do one thing confused more than they helped). API: POST /api/registry/v0.1/supply-points, PATCH / DELETE /assets/:id, PUT /devices/:id/installation.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";
import { Check, CircleDot, Droplet, Flame, Gauge, History, Pencil, Trash2, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { typeLabel } from "@/features/inventory/type-label";
import { assetsQuery, devicesQuery, type Node } from "@/features/places/here";
import { registryFetch } from "./api";
import { AssetInstallations } from "./Installations";
import { metersQuery } from "./meters-api";
import { SupplyMeters } from "./SupplyMeters";
import { SwitchControl } from "./SwitchControl";
import { TRANSMITTERS } from "./supply-meters-api";
import { SUPPLY_TYPES, UTILITIES, type Utility } from "./supply-api";

const field = "h-8 rounded-md border bg-background px-2 text-sm";

// D149: each utility's icon -- energy, water, gas -- on supply points and the + Supply point form.
const UTILITY_ICON: Record<Utility, { icon: LucideIcon; color: string }> = {
  energy: { icon: Zap, color: "text-amber-500" },
  water: { icon: Droplet, color: "text-sky-500" },
  gas: { icon: Flame, color: "text-orange-600" },
};
export function UtilityIcon({ utility, className = "size-4" }: { utility: string | null | undefined; className?: string }) {
  const u = UTILITY_ICON[utility as Utility];
  const Icon = u?.icon ?? CircleDot; // D155: no utility known yet -- a neutral dot, never energy's bolt
  return <Icon className={`${className} shrink-0 ${u?.color ?? "text-muted-foreground"}`} aria-hidden />;
}
// D150: a pipe's nominal diameter (DN, mm) and the inch size people say ("DN 50 · 2\"")
const PIPE_DN = [15, 20, 25, 32, 40, 50, 65, 80, 100, 125, 150, 200, 250, 300] as const;
const INCH: Record<number, string> = { 15: "½", 20: "¾", 25: "1", 32: "1¼", 40: "1½", 50: "2", 65: "2½", 80: "3", 100: "4", 125: "5", 150: "6", 200: "8", 250: "10", 300: "12" };
const pipeLabel = (dn: number) => `DN ${dn}${INCH[dn] ? ` · ${INCH[dn]}"` : ""}`;
const utilityOfType = (code: string) => (SUPPLY_TYPES.find((x) => x.code === code)?.suggests ?? null) as Utility | null;

// + Supply point: type, name, code -- in a place, or inside a supply point (then a circuit by default)
export function NewSupplyPoint({ parentId, inSupply, onDone, onCancel }: { parentId: string; inSupply?: boolean; onDone: (msg: string) => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ type: inSupply ? "circuit" : (SUPPLY_TYPES[0]!.code as string), name: "", code: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="grid gap-1.5 rounded-lg border bg-muted/30 p-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (!f.name.trim()) return;
        setBusy(true);
        setError(null);
        registryFetch("/supply-points", { method: "POST", body: JSON.stringify({ name: f.name.trim(), type: f.type, code: f.code.trim() || null, parentId }) })
          .then(async () => {
            await Promise.all([qc.invalidateQueries({ queryKey: ["registry"] }), qc.invalidateQueries({ queryKey: ["places"] })]);
            onDone(t("supplyPoint.created", { name: f.name.trim() }));
          })
          .catch((err: Error) => setError(err.message))
          .finally(() => setBusy(false));
      }}
    >
      <p className="text-xs text-muted-foreground">{inSupply ? t("supplyPoint.newInsideHelp") : t("supplyPoint.newHelp")}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <UtilityIcon utility={utilityOfType(f.type)} />
        <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} aria-label={t("supplyPoint.type")} className={field}>
          {UTILITIES.map((u) => (
            <optgroup key={u} label={t(`supply.util.${u}`)}>
              {SUPPLY_TYPES.filter((x) => x.suggests === u).map((x) => (
                <option key={x.code} value={x.code}>
                  {typeLabel(x.code)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} placeholder={t("supplyPoint.name")} aria-label={t("supplyPoint.name")} className={`${field} min-w-48 flex-1`} />
        <input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} maxLength={40} placeholder={t("supplyPoint.code")} aria-label={t("supplyPoint.code")} className={`${field} w-32`} />
        <Button type="submit" size="sm" disabled={busy || !f.name.trim()}>
          {t("supplyPoint.create")}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </form>
  );
}

// The supply points directly inside `parentId` (a place, or a supply point: its circuits), each a card.
export function SupplyPointsIn({ parentId, canEdit, onMessage, depth = 0 }: { parentId: string; canEdit: boolean; onMessage: (m: { text: string; error?: boolean }) => void; depth?: number }) {
  const assets = useQuery(assetsQuery);
  const nodes = assets.data ?? [];
  const list = nodes.filter((n) => n.parent_asset_id === parentId && n.category === "supply").sort((a, b) => (a.code ?? a.asset_name).localeCompare(b.code ?? b.asset_name, undefined, { numeric: true }));
  if (!list.length) return null;
  return (
    <ul className={`grid gap-1.5 ${depth ? "mt-1.5 ml-5 border-l pl-2" : ""}`}>
      {list.map((sp) => (
        <SupplyPointCard key={sp.id} sp={sp} canEdit={canEdit} onMessage={onMessage} depth={depth} />
      ))}
    </ul>
  );
}

function SupplyPointCard({ sp, canEdit, onMessage, depth }: { sp: Node & { utility?: string | null; pipe_dn?: number | null }; canEdit: boolean; onMessage: (m: { text: string; error?: boolean }) => void; depth: number }) {
  const qc = useQueryClient();
  const devices = useQuery(devicesQuery);
  const meters = useQuery(metersQuery);
  // measured = a meter device here, or an Inventory meter here that a device reads (a reader installed here alone is not)
  const measured = (devices.data ?? []).some((d) => d.asset_id === sp.id && !TRANSMITTERS.has((d as { equipment_type?: string | null }).equipment_type ?? "")) || (meters.data ?? []).some((m) => m.parent === sp.id && m.readBy.length > 0);
  const [open, setOpen] = useState<"meters" | "edit" | "history" | null>(null);
  const [edit, setEdit] = useState({ name: sp.asset_name, code: sp.code ?? "", dn: sp.pipe_dn ? String(sp.pipe_dn) : "" });
  const [busy, setBusy] = useState(false);
  const toggle = (k: typeof open) => setOpen(open === k ? null : k);
  async function run(text: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      onMessage({ text });
      setOpen(null);
      await Promise.all([qc.invalidateQueries({ queryKey: ["registry"] }), qc.invalidateQueries({ queryKey: ["places"] }), qc.invalidateQueries({ queryKey: ["inventory"] })]);
    } catch (e) {
      onMessage({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }
  const utility = (sp.utility ?? utilityOfType(sp.asset_type ?? "")) as Utility | null;
  const piped = utility === "water" || utility === "gas";
  return (
    <li className="rounded-md border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <UtilityIcon utility={utility} />
        {sp.code && <span className="rounded bg-muted px-1.5 font-mono text-xs">{sp.code}</span>}
        <span className="min-w-0 flex-1 truncate font-medium">{sp.asset_name}</span>
        {sp.asset_type && <span className="text-xs text-muted-foreground">{typeLabel(sp.asset_type)}</span>}
        {utility && <span className="rounded-full bg-muted px-2 text-xs">{t(`supply.util.${utility}`)}</span>}
        {piped && sp.pipe_dn ? <span className="rounded-full border px-2 font-mono text-xs" title={t("supplyPoint.pipeHelp")}>{pipeLabel(sp.pipe_dn)}</span> : null}
        <span className={`rounded-full px-2 text-xs ${measured ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/15 text-amber-700 dark:text-amber-300"}`} title={measured ? t("supplyPoint.measuredHelp") : t("supplyPoint.notMeasuredHelp")}>
          {measured ? t("supplyPoint.measured") : t("supplyPoint.notMeasured")}
        </span>
      </div>
      <div className="mt-1.5 ml-6 rounded-md bg-muted/30 p-2">
        <SupplyMeters supplyId={sp.id} utility={utility} canEdit={canEdit && open === "meters"} />
      </div>
      {/* D152: a circuit a device's relay switches (a capacitor bank, a circuit enabler) */}
      {utility === "energy" && (
        <div className="mt-1.5 ml-6">
          <SwitchControl assetId={sp.id} kind="circuit" canEdit={canEdit} />
        </div>
      )}
      {canEdit && (
        <div className="mt-1.5 ml-6 flex flex-wrap gap-1">
          <Button type="button" size="xs" variant={open === "meters" ? "default" : "outline"} onClick={() => toggle("meters")} title={t("supplyPoint.metersHelp")}>
            <Gauge /> {t("supplyPoint.meters")}
          </Button>
          <Button type="button" size="xs" variant={open === "history" ? "default" : "ghost"} onClick={() => toggle("history")}>
            <History /> {t("supplyPoint.history")}
          </Button>
          <Button type="button" size="xs" variant={open === "edit" ? "default" : "ghost"} onClick={() => (setEdit({ name: sp.asset_name, code: sp.code ?? "", dn: sp.pipe_dn ? String(sp.pipe_dn) : "" }), toggle("edit"))}>
            <Pencil /> {t(piped ? "supplyPoint.editPiped" : "supplyPoint.edit")}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => window.confirm(t("supplyPoint.deleteConfirm", { name: sp.asset_name })) && void run(t("supplyPoint.deleted", { name: sp.asset_name }), () => registryFetch(`/assets/${sp.id}`, { method: "DELETE" }))}
          >
            <Trash2 /> {t("supplyPoint.delete")}
          </Button>
        </div>
      )}
      {open === "edit" && (
        <form
          className="mt-1.5 ml-6 flex flex-wrap items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (edit.name.trim()) void run(t("supplyPoint.saved"), () => registryFetch(`/assets/${sp.id}`, { method: "PATCH", body: JSON.stringify({ asset_name: edit.name.trim(), code: edit.code.trim() || null, ...(piped ? { pipe_dn: edit.dn ? Number(edit.dn) : null } : {}) }) }));
          }}
        >
          <input autoFocus maxLength={120} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} aria-label={t("supplyPoint.name")} className={`${field} min-w-48 flex-1`} />
          <input maxLength={40} value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} placeholder={t("supplyPoint.code")} aria-label={t("supplyPoint.code")} className={`${field} w-32`} />
          {piped && (
            <select value={edit.dn} onChange={(e) => setEdit({ ...edit, dn: e.target.value })} aria-label={t("supplyPoint.pipe")} title={t("supplyPoint.pipeHelp")} className={field}>
              <option value="">{t("supplyPoint.pipeNone")}</option>
              {[...new Set([...PIPE_DN, ...(sp.pipe_dn ? [sp.pipe_dn] : [])])].sort((a, b) => a - b).map((dn) => (
                <option key={dn} value={dn}>
                  {pipeLabel(dn)}
                </option>
              ))}
            </select>
          )}
          <Button type="submit" size="xs" disabled={busy || !edit.name.trim()}>
            <Check /> {t("supplyPoint.save")}
          </Button>
        </form>
      )}
      {open === "history" && (
        <div className="mt-1.5 ml-6">
          <AssetInstallations assetId={sp.id} />
        </div>
      )}
      <SupplyPointsIn parentId={sp.id} canEdit={canEdit} onMessage={onMessage} depth={depth + 1} />
    </li>
  );
}
