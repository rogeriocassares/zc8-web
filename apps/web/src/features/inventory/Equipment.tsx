import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Monitor, MoveRight, Plus, Truck, Wrench } from "lucide-react";
import { ComputerSheet } from "@/features/places/Software";
import { computersQuery } from "@/lib/places";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { registryFetch } from "@/features/registry/api";
import { whCall, type Overview, type PlaceNode } from "@/lib/inventory";
import { fmtDateTime, t } from "@/i18n";
import { input } from "./ItemForm";
import { TypeSelect } from "./TypeSelect";
import { typeLabel } from "./type-label";
import { meterModelsQuery } from "@/features/registry/meters-api";

// D93/D94: equipment -- a hydrometer, a tank, a pump, a vehicle: a thing you own that doesn't send data itself. Created
// here (registerEquipment; the database gives each its inventory item and placement history); it stands in a place
// (Places), at a measurement point or in other equipment, and devices are installed on it. Mobile equipment
// (a vehicle) is wherever the GPS of its installed device says.

// Every place and every piece of equipment, as "Campus › Bloco H › Tank 2" labels.
function whereOptions(ov: Overview, except?: string) {
  const all: PlaceNode[] = [...ov.places, ...ov.equipment];
  const byId = new Map(all.map((p) => [p.id, p]));
  return all
    .filter((p) => p.id !== except && !p.ancestors.includes(except ?? "-"))
    .map((p) => ({ id: p.id, category: p.category, label: `${p.code ? `${p.code} · ` : ""}${[...p.ancestors.map((a) => byId.get(a)?.name).filter(Boolean), p.name].join(" › ")}`, equipment: p.category === "equipment" }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

export function EquipmentTab({ org, ov }: { org: string; ov: Overview }) {
  const [adding, setAdding] = useState(false);
  const [moving, setMoving] = useState<PlaceNode | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const canAdd = ov.orgAdmin || ov.editTeams.length > 0;
  // D107: a lab PC is equipment of type "computer"; its PC details (software, agent) open from here too
  const hasPcs = ov.equipment.some((a) => a.kind === "computer");
  const pcs = useQuery({ ...computersQuery(org), enabled: hasPcs });
  const [pcOf, setPcOf] = useState<string | null>(null);
  const pc = pcOf ? pcs.data?.find((c) => c.assetId === pcOf) : undefined;
  const labels = new Map(whereOptions(ov).map((o) => [o.id, o.label]));
  return (
    <section className="rounded-2xl border bg-card p-3 shadow-xs">
      <div className="mb-2 flex items-center gap-2 px-2">
        <h2 className="text-sm font-semibold">{t("inventory.equipment.list")}</h2>
        <span className="flex-1" />
        {canAdd && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus /> {t("inventory.equipment.add")}
          </Button>
        )}
      </div>
      <p className="mx-2 mb-2 text-xs text-muted-foreground">{t("inventory.equipment.help")}</p>
      {msg && <p className="mx-2 mb-2 text-sm text-muted-foreground">{msg}</p>}
      {ov.equipment.length === 0 ? (
        <p className="px-2 py-6 text-center text-sm text-muted-foreground">{t("inventory.equipment.empty")}</p>
      ) : (
        <ul className="divide-y text-sm">
          {ov.equipment.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 px-2 py-1.5">
              {a.mobile ? <Truck className="size-4 text-muted-foreground" /> : <Wrench className="size-4 text-muted-foreground" />}
              <span className="font-medium">{a.name}</span>
              {a.kind && <span className="text-xs text-muted-foreground">{typeLabel(a.kind)}</span>}
              {a.mobile && <span className="rounded-full bg-accent px-2 text-xs">{t("inventory.equipment.mobileBadge")}</span>}
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{a.parentId ? labels.get(a.parentId) : t("inventory.equipment.nowhere")}</span>
              {a.kind === "computer" && pcs.data?.some((c) => c.assetId === a.id) && (
                <Button size="xs" variant="outline" onClick={() => setPcOf(a.id)}>
                  <Monitor className="size-3.5" /> {t("inventory.equipment.computer")}
                </Button>
              )}
              {canAdd && (
                <Button size="xs" variant="outline" onClick={() => setMoving(a)}>
                  <MoveRight className="size-3.5" /> {t(`inventory.where.${a.category === "meter" ? "placeMeter" : a.category === "vehicle" ? "home" : "move"}`)}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {adding && <NewEquipment org={org} ov={ov} onClose={() => setAdding(false)} onDone={(m) => (setAdding(false), setMsg(m))} />}
      {pc && <ComputerSheet org={org} roomName={pc.spaceId ? (labels.get(pc.spaceId) ?? null) : null} id={pc.id} others={[]} onClose={() => setPcOf(null)} />}
      {moving && <MoveEquipment org={org} ov={ov} equipment={moving} onClose={() => setMoving(null)} onDone={(m) => (setMoving(null), setMsg(m))} />}
    </section>
  );
}

// D128: a thing's place in the tree, in its item sheet -- where it stands and ONE action named for what it does: a meter is
// installed at an installation point (where it measures), a vehicle has a home place, other equipment moves.
export function EquipmentActions({ org, ov, equipmentId, onDone }: { org: string; ov: Overview; equipmentId: string; onDone: (msg: string) => void }) {
  const [moving, setMoving] = useState(false);
  const [pcOpen, setPcOpen] = useState(false);
  const a = ov.equipment.find((x) => x.id === equipmentId);
  const canAdd = ov.orgAdmin || ov.editTeams.length > 0;
  const pcs = useQuery({ ...computersQuery(org), enabled: a?.kind === "computer" });
  const pc = pcs.data?.find((c) => c.assetId === equipmentId);
  if (!a) return null;
  const labels = new Map(whereOptions(ov).map((o) => [o.id, o.label]));
  const verb = a.category === "meter" ? "placeMeter" : a.category === "vehicle" ? "home" : "move";
  return (
    <section className="grid gap-1.5 rounded-lg border p-3 text-sm">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t(`inventory.where.${verb}Title`)}</h3>
      <p>{a.parentId ? labels.get(a.parentId) : <span className="text-amber-700 dark:text-amber-300">{t(`inventory.where.${verb}None`)}</span>}</p>
      <div className="flex flex-wrap gap-1.5">
        {canAdd && (
          <Button size="sm" variant="outline" onClick={() => setMoving(true)}>
            <MoveRight className="size-3.5" /> {t(`inventory.where.${verb}`)}
          </Button>
        )}
        {pc && (
          <Button size="sm" variant="outline" onClick={() => setPcOpen(true)}>
            <Monitor className="size-3.5" /> {t("inventory.equipment.computer")}
          </Button>
        )}
      </div>
      {pc && pcOpen && <ComputerSheet org={org} roomName={null} id={pc.id} others={[]} onClose={() => setPcOpen(false)} />}
      {moving && <MoveEquipment org={org} ov={ov} equipment={a} onClose={() => setMoving(false)} onDone={(m) => (setMoving(false), onDone(m))} />}
    </section>
  );
}

export function NewEquipment({ org, ov, onClose, onDone }: { org: string; ov: Overview; onClose: () => void; onDone: (msg: string) => void }) {
  const qc = useQueryClient();
  const teams = ov.teams.filter((tm) => ov.orgAdmin || ov.editTeams.includes(tm.id));
  const [f, setF] = useState({ name: "", type: "", parentId: "", mobile: false, teamId: ov.slice ?? (ov.orgAdmin ? "" : (teams[0]?.id ?? "")), serialNumber: "", manufacturer: "", model: "", code: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const where = whereOptions(ov);
  const set = (k: keyof typeof f, v: string | boolean) => setF({ ...f, [k]: v });
  // D133: a meter from the catalog -- utility, then vendor, then model (fills type, manufacturer and model; its settings
  // follow the model, MeterSettings)
  const catalog = useQuery(meterModelsQuery).data ?? [];
  const [mUtil, setMUtil] = useState<"" | "energy" | "water" | "gas">("");
  const [mVendor, setMVendor] = useState("");
  const [mCode, setMCode] = useState("");
  const vendors = [...new Map(catalog.filter((m) => m.utility === mUtil).map((m) => [m.vendorCode, m.vendor])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const models = catalog.filter((m) => m.utility === mUtil && m.vendorCode === mVendor).sort((a, b) => a.model.localeCompare(b.model));
  const pickModel = (code: string) => {
    setMCode(code);
    const m = catalog.find((x) => x.code === code);
    if (m) setF({ ...f, type: m.equipmentType, manufacturer: m.vendor, model: m.model });
  };
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const made = await whCall<{ equipment: { id: string; asset_name: string } }>(org, "POST", "/equipment", {
        name: f.name,
        type: f.type || null,
        parentId: f.parentId || null,
        mobile: f.mobile,
        teamId: f.teamId || null,
        serialNumber: f.serialNumber || null,
        manufacturer: f.manufacturer || null,
        model: f.model || null,
        code: f.code || null,
      });
      let warn: string | null = null;
      if (mCode) {
        try {
          await registryFetch(`/meters/${made.equipment.id}/config`, { method: "PUT", body: JSON.stringify({ model: mCode, serialNumber: f.serialNumber || null }) });
        } catch (e) {
          warn = t("inventory.meterPick.configFailed", { error: (e as Error).message });
        }
      }

      await qc.invalidateQueries({ queryKey: ["inventory", org] });
      await qc.invalidateQueries({ queryKey: ["registry"] });
      // the equipment exists either way: close (saving again would add it twice) and say what didn't go through
      onDone(warn ?? t("inventory.equipment.created"));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const field = (k: keyof typeof f, label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="grid gap-1 text-sm">
      <span className="text-xs text-muted-foreground">{label}</span>
      <input className={input} value={String(f[k])} onChange={(e) => set(k, e.target.value)} {...extra} />
    </label>
  );
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{t("inventory.equipment.title")}</SheetTitle>
          <SheetDescription>{t("inventory.equipment.help")}</SheetDescription>
        </SheetHeader>
        <form
          className="grid gap-3 px-4 pb-6"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <fieldset className="grid gap-2 rounded-lg border p-3">
            <legend className="px-1 text-xs font-medium">{t("inventory.meterPick.title")}</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              <select className={input} aria-label={t("inventory.meterPick.utility")} value={mUtil} onChange={(e) => (setMUtil(e.target.value as typeof mUtil), setMVendor(""), setMCode(""))}>
                <option value="">{t("inventory.meterPick.utility")}</option>
                {(["energy", "water", "gas"] as const).map((u) => (
                  <option key={u} value={u}>
                    {t(`inventory.utility.${u}`)}
                  </option>
                ))}
              </select>
              <select className={input} aria-label={t("inventory.meterPick.vendor")} value={mVendor} disabled={!mUtil} onChange={(e) => (setMVendor(e.target.value), setMCode(""))}>
                <option value="">{t("inventory.meterPick.vendor")}</option>
                {vendors.map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
              <select className={input} aria-label={t("inventory.meterPick.model")} value={mCode} disabled={!mVendor} onChange={(e) => pickModel(e.target.value)}>
                <option value="">{t("inventory.meterPick.model")}</option>
                {models.map((m) => (
                  <option key={m.code} value={m.code}>
                    {m.model}
                  </option>
                ))}
              </select>
            </div>
            <span className="text-xs text-muted-foreground">{mUtil && !vendors.length ? t("inventory.meterPick.none") : t("inventory.meterPick.help")}</span>
          </fieldset>
          {field("name", t("inventory.equipment.name"), { required: true, maxLength: 120, autoFocus: true })}
          <label className="grid gap-1 text-sm">
            <span className="text-xs text-muted-foreground">{t("inventory.equipment.type")}</span>
            {/* D129: supply points are made in Places › What's here; transmitters are devices (Devices) */}
            <TypeSelect className={input} value={f.type} onChange={(v) => set("type", v)} roles={["meter", "vehicle", "other"]} />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-xs text-muted-foreground">{t("inventory.equipment.where")}</span>
            <select className={input} value={f.parentId} onChange={(e) => set("parentId", e.target.value)}>
              <option value="">{t("inventory.equipment.nowhere")}</option>
              {where.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={f.mobile} onChange={(e) => set("mobile", e.target.checked)} />
            <span>{t("inventory.equipment.mobile")}</span>
          </label>
          {(ov.orgAdmin || teams.length > 1) && (
            <label className="grid gap-1 text-sm">
              <span className="text-xs text-muted-foreground">{t("inventory.f.team")}</span>
              <select className={input} value={f.teamId} onChange={(e) => set("teamId", e.target.value)}>
                {ov.orgAdmin && <option value="">{t("inventory.loc.orgWide")}</option>}
                {teams.map((tm) => (
                  <option key={tm.id} value={tm.id}>
                    {tm.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            {field("manufacturer", t("inventory.f.manufacturer"), { maxLength: 120 })}
            {field("model", t("inventory.f.model"), { maxLength: 120 })}
            {field("serialNumber", t("inventory.f.serial"), { maxLength: 120 })}
          </div>
          {ov.settings.numbering === "external" && field("code", t("inventory.f.code"), { required: true, maxLength: 60 })}
          {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("inventory.cancel")}
            </Button>
            <Button type="submit" disabled={busy || !f.name.trim()}>
              {t("inventory.save")}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

type Placement = { id: string; place_name: string | null; placed_at: string; removed_at: string | null; placed_by: string | null; note: string | null };

function MoveEquipment({ org, ov, equipment, onClose, onDone }: { org: string; ov: Overview; equipment: PlaceNode; onClose: () => void; onDone: (msg: string) => void }) {
  const qc = useQueryClient();
  const [to, setTo] = useState(equipment.parentId ?? "");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const history = useQuery({ queryKey: ["equipment-placements", equipment.id], queryFn: () => registryFetch<Placement[]>(`/assets/${equipment.id}/placements`) });
  // a meter goes to a supply point; a vehicle's home is a place; other equipment to a place or into equipment
  const where = whereOptions(ov, equipment.id).filter((o) => (equipment.category === "meter" ? o.category === "supply" : equipment.category === "vehicle" ? o.category === "place" : true));
  const verb = equipment.category === "meter" ? "placeMeter" : equipment.category === "vehicle" ? "home" : "move";
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>
            {t(`inventory.where.${verb}`)} · {equipment.name}
          </SheetTitle>
        </SheetHeader>
        <form
          className="grid gap-3 px-4"
          onSubmit={(e) => {
            e.preventDefault();
            registryFetch(`/assets/${equipment.id}/placement`, { method: "PUT", body: JSON.stringify({ parent_id: to || null, note: note || undefined }) })
              .then(async () => {
                await qc.invalidateQueries({ queryKey: ["inventory", org] });
                onDone(t("inventory.equipment.moved"));
              })
              .catch((err) => setError(String(err.message ?? err)));
          }}
        >
          <label className="grid gap-1 text-sm">
            <span className="text-xs text-muted-foreground">{t("inventory.equipment.moveTo")}</span>
            <select className={input} value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">{t("inventory.equipment.nowhere")}</option>
              {where.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <input className={input} maxLength={500} placeholder={t("install.note")} value={note} onChange={(e) => setNote(e.target.value)} />
          {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">{error}</p>}
          <div className="flex justify-end">
            <Button type="submit">{t(`inventory.where.${verb}`)}</Button>
          </div>
        </form>
        <div className="px-4 pt-4 pb-6">
          <h3 className="mb-1 text-sm font-semibold">{t("inventory.equipment.history")}</h3>
          <ul className="divide-y text-sm">
            {(history.data ?? []).map((p) => (
              <li key={p.id} className="py-1.5">
                <span className="font-medium">{p.place_name ?? "—"}</span>
                <span className="block text-xs text-muted-foreground">
                  {fmtDateTime(p.placed_at)} → {p.removed_at ? fmtDateTime(p.removed_at) : "…"}
                  {p.placed_by ? ` · ${p.placed_by}` : ""}
                  {p.note ? ` · ${p.note}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </SheetContent>
    </Sheet>
  );
}
