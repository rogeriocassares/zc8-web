// D129: supply points -- a panel, a circuit in it, a water tank, a water entrance: the spots of a supply network in a
// place. One card each (Places › What's here): code, name, type, utility; "measured" while a device is installed at it
// (or a meter stands at it, read by a device); its devices and meters; the supply points inside it (a panel's circuits).
// From the card: install a device, add a circuit inside, edit the name / code, its supply links (fed by / serves), its
// history, delete. API: POST /api/registry/v0.1/supply-points, PATCH / DELETE /assets/:id, PUT /devices/:id/installation.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Cpu, Gauge, History, Pencil, Plug, Plus, Trash2, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { typeLabel } from "@/features/inventory/type-label";
import { assetsQuery, deviceLabel, devicesQuery, pathOf, type Node } from "@/features/places/here";
import { registryFetch } from "./api";
import { installDevice } from "./install";
import { AssetInstallations } from "./Installations";
import { SupplyEditor } from "./Supply";
import { SUPPLY_TYPES } from "./supply-api";

const field = "h-8 rounded-md border bg-background px-2 text-sm";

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
        <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} aria-label={t("supplyPoint.type")} className={field}>
          {SUPPLY_TYPES.map((x) => (
            <option key={x.code} value={x.code}>
              {typeLabel(x.code)}
            </option>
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

function SupplyPointCard({ sp, canEdit, onMessage, depth }: { sp: Node & { utility?: string | null }; canEdit: boolean; onMessage: (m: { text: string; error?: boolean }) => void; depth: number }) {
  const qc = useQueryClient();
  const assets = useQuery(assetsQuery);
  const devices = useQuery(devicesQuery);
  const nodes = assets.data ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const devs = devices.data ?? [];
  const at = devs.filter((d) => d.asset_id === sp.id);
  const meters = nodes.filter((n) => n.parent_asset_id === sp.id && n.category === "meter");
  const measured = at.length > 0 || meters.length > 0;
  const [open, setOpen] = useState<"install" | "inside" | "edit" | "supply" | "history" | null>(null);
  const [edit, setEdit] = useState({ name: sp.asset_name, code: sp.code ?? "" });
  const [deviceId, setDeviceId] = useState("");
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
  const pick = [...devs].filter((d) => d.kind !== "gateway" && d.asset_id !== sp.id).sort((a, b) => Number(!!a.asset_id) - Number(!!b.asset_id) || deviceLabel(a).localeCompare(deviceLabel(b), undefined, { numeric: true }));
  const utility = (sp as { utility?: string | null }).utility;
  return (
    <li className="rounded-md border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Zap className="size-4 shrink-0 text-muted-foreground" />
        {sp.code && <span className="rounded bg-muted px-1.5 font-mono text-xs">{sp.code}</span>}
        <span className="min-w-0 flex-1 truncate font-medium">{sp.asset_name}</span>
        {sp.asset_type && <span className="text-xs text-muted-foreground">{typeLabel(sp.asset_type)}</span>}
        {utility && <span className="rounded-full bg-muted px-2 text-xs">{t(`supply.util.${utility as "energy" | "water" | "gas"}`)}</span>}
        <span className={`rounded-full px-2 text-xs ${measured ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/15 text-amber-700 dark:text-amber-300"}`} title={measured ? t("supplyPoint.measuredHelp") : t("supplyPoint.notMeasuredHelp")}>
          {measured ? t("supplyPoint.measured") : t("supplyPoint.notMeasured")}
        </span>
      </div>
      <div className="mt-1 ml-6 grid gap-0.5 text-xs">
        {at.map((d) => (
          <div key={d.id} className="flex items-center gap-2">
            <Cpu className="size-3.5 text-muted-foreground" /> {deviceLabel(d)}
            {canEdit && (
              <button type="button" className="rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground" title={t("places.here.uninstall")} disabled={busy} onClick={() => void run(t("places.here.uninstalled", { what: deviceLabel(d) }), () => installDevice(d.id, null, { note: t("places.here.note") }))}>
                <X className="size-3" />
              </button>
            )}
          </div>
        ))}
        {meters.map((m) => (
          <div key={m.id} className="flex items-center gap-2 text-muted-foreground">
            <Gauge className="size-3.5" /> {m.asset_name} · {typeLabel(m.asset_type)}
          </div>
        ))}
        {!measured && <span className="text-muted-foreground">{t("supplyPoint.howToMeasure")}</span>}
      </div>
      {canEdit && (
        <div className="mt-1.5 ml-6 flex flex-wrap gap-1">
          <Button type="button" size="xs" variant={open === "install" ? "default" : "outline"} onClick={() => toggle("install")} title={t("supplyPoint.installHelp")}>
            <Cpu /> {t("supplyPoint.install")}
          </Button>
          {depth < 3 && (
            <Button type="button" size="xs" variant={open === "inside" ? "default" : "outline"} onClick={() => toggle("inside")} title={t("supplyPoint.newInsideHelp")}>
              <Plus /> {t("supplyPoint.inside")}
            </Button>
          )}
          <Button type="button" size="xs" variant={open === "supply" ? "default" : "ghost"} onClick={() => toggle("supply")} title={t("supplyPoint.linksHelp")}>
            <Plug /> {t("supplyPoint.links")}
          </Button>
          <Button type="button" size="xs" variant={open === "history" ? "default" : "ghost"} onClick={() => toggle("history")}>
            <History /> {t("supplyPoint.history")}
          </Button>
          <Button type="button" size="xs" variant={open === "edit" ? "default" : "ghost"} onClick={() => (setEdit({ name: sp.asset_name, code: sp.code ?? "" }), toggle("edit"))}>
            <Pencil /> {t("supplyPoint.edit")}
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
      {open === "install" && (
        <div className="mt-1.5 ml-6 flex flex-wrap items-center gap-1.5 rounded-md bg-muted/40 p-1.5 text-xs">
          <select value={deviceId} onChange={(e) => setDeviceId(e.target.value)} aria-label={t("supplyPoint.pickDevice")} className="h-7 max-w-72 rounded border bg-background px-1.5">
            <option value="">{t("supplyPoint.pickDevice")}</option>
            {pick.map((x) => (
              <option key={x.id} value={x.id}>
                {deviceLabel(x)}
                {x.asset_id ? ` (${t("places.here.nowAt", { where: pathOf(byId, x.asset_id) })})` : ""}
              </option>
            ))}
          </select>
          <Button type="button" size="xs" disabled={busy || !deviceId} onClick={() => void run(t("places.here.added", { what: deviceLabel(devs.find((d) => d.id === deviceId)!), where: sp.asset_name }), () => installDevice(deviceId, sp.id, { note: t("places.here.note") }))}>
            {t("places.here.install")}
          </Button>
        </div>
      )}
      {open === "inside" && (
        <div className="mt-1.5 ml-6">
          <NewSupplyPoint parentId={sp.id} inSupply onDone={(m) => (onMessage({ text: m }), setOpen(null))} onCancel={() => setOpen(null)} />
        </div>
      )}
      {open === "edit" && (
        <form
          className="mt-1.5 ml-6 flex flex-wrap items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (edit.name.trim()) void run(t("supplyPoint.saved"), () => registryFetch(`/assets/${sp.id}`, { method: "PATCH", body: JSON.stringify({ asset_name: edit.name.trim(), code: edit.code.trim() || null }) }));
          }}
        >
          <input autoFocus maxLength={120} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} aria-label={t("supplyPoint.name")} className={`${field} min-w-48 flex-1`} />
          <input maxLength={40} value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} placeholder={t("supplyPoint.code")} aria-label={t("supplyPoint.code")} className={`${field} w-32`} />
          <Button type="submit" size="xs" disabled={busy || !edit.name.trim()}>
            <Check /> {t("supplyPoint.save")}
          </Button>
        </form>
      )}
      {open === "supply" && (
        <div className="mt-1.5 ml-6">
          <SupplyEditor supplyId={sp.id} onDone={() => setOpen(null)} />
        </div>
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
