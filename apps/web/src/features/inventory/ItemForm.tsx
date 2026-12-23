import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { locationIndex, locationPath, sortedLocations, whCall, type Item, type Overview } from "@/lib/inventory";
import { t } from "@/i18n";

export const field = "grid gap-1 text-sm";
export const input = "h-9 w-full min-w-0 rounded-lg border bg-background px-2.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/40";
export const label = "text-xs text-muted-foreground";

// Create or edit an item. The inventory number is generated from the org's numbering when left empty.
export function ItemForm({ org, ov, item, categories, onClose, onSaved, onDeleted }: { org: string; ov: Overview; item: Item | null; categories: string[]; onClose: () => void; onSaved: (it: Item) => void; onDeleted?: () => void }) {
  const qc = useQueryClient();
  const locs = locationIndex(ov);
  const teamChoices = ov.teams.filter((tm) => ov.editTeams.includes(tm.id));
  const [v, setV] = useState({
    name: item?.name ?? "",
    code: item?.code ?? "",
    teamId: item ? (item.teamId ?? "") : ov.slice ? ov.slice : ov.orgAdmin ? "" : (teamChoices[0]?.id ?? ""),
    category: item?.category ?? "",
    manufacturer: item?.manufacturer ?? "",
    model: item?.model ?? "",
    serialNumber: item?.serialNumber ?? "",
    rfidEpc: item?.rfidEpc ?? "",
    locationId: item?.locationId ?? "",
    acquiredAt: item?.acquiredAt ?? "",
    notes: item?.notes ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((s) => ({ ...s, [k]: e.target.value }));
  const nextCode = `${ov.settings.codePrefix}${String(ov.settings.nextSeq).padStart(ov.settings.codeDigits, "0")}`;
  // locations this item may be kept in: the org's, and its team's
  const usable = ov.locations.filter((l) => l.teamId === null || l.teamId === (v.teamId || null));
  // D88: a registered device's item: maker, model, serial and category come from Devices and its catalog model
  const isDevice = !!item?.deviceId;
  // a storage location made here (a cabinet, shelf or bin inside a place), then chosen for this item
  const [newLoc, setNewLoc] = useState<{ name: string; kind: string; placeId: string } | null>(null);
  const [locError, setLocError] = useState<string | null>(null);
  async function createLocation() {
    if (!newLoc) return;
    setLocError(null);
    try {
      const r = await whCall<{ location: { id: string } }>(org, "POST", "/locations", { name: newLoc.name.trim(), kind: newLoc.kind, placeId: newLoc.placeId, teamId: v.teamId || null });
      await qc.invalidateQueries({ queryKey: ["inventory", org] });
      setV((cur) => ({ ...cur, locationId: r.location.id }));
      setNewLoc(null);
    } catch (e) {
      setLocError((e as Error).message);
    }
  }

  async function save() {
    setBusy(true);
    setError(null);
    const body = {
      name: v.name,
      code: v.code.trim() || (item ? undefined : null),
      teamId: v.teamId || null,
      ...(isDevice ? {} : { category: v.category || null, manufacturer: v.manufacturer || null, model: v.model || null, serialNumber: v.serialNumber || null }),
      rfidEpc: v.rfidEpc || null,
      locationId: v.locationId || null,
      acquiredAt: v.acquiredAt || null,
      notes: v.notes || null,
    };
    try {
      const r = item ? await whCall<{ item: Item }>(org, "PATCH", `/items/${item.id}`, body) : await whCall<{ item: Item }>(org, "POST", "/items", body);
      await qc.invalidateQueries({ queryKey: ["inventory", org] });
      onSaved(r.item);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!item || !window.confirm(t(item.deviceId ? "inventory.form.deleteDeviceConfirm" : "inventory.form.deleteConfirm", { code: item.code ?? item.name }))) return; // D143: a device's item is the device
    setBusy(true);
    try {
      await whCall(org, "DELETE", `/items/${item.id}`);
      await qc.invalidateQueries({ queryKey: ["inventory", org] });
      (onDeleted ?? onClose)();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="gap-0 overflow-x-hidden overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{item ? t("inventory.form.titleEdit") : t("inventory.form.titleNew")}</SheetTitle>
          <SheetDescription>{t("inventory.form.desc")}</SheetDescription>
        </SheetHeader>
        <form
          id="wh-item-form"
          className="grid gap-4 px-4 pb-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className={field}>
            <span className={label}>{t("inventory.f.name")}</span>
            <input className={input} required maxLength={200} value={v.name} onChange={set("name")} autoFocus />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={field}>
              <span className={label}>{t("inventory.f.code")}</span>
              {/* D81: with external numbering the number comes from the org's asset system: typed or scanned (a barcode reader types it + Enter) */}
              <input
                className={`${input} font-mono`}
                maxLength={64}
                value={v.code}
                onChange={set("code")}
                onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                required={!item && ov.settings.numbering === "external"}
                placeholder={item ? "" : ov.settings.numbering === "external" ? t("inventory.form.codeExternal") : t("inventory.form.codeAuto", { code: nextCode })}
              />
            </label>
            <label className={field}>
              <span className={label}>{t("inventory.f.team")}</span>
              <select className={input} value={v.teamId} onChange={set("teamId")} disabled={!!ov.slice && !item}>
                {(ov.orgAdmin || v.teamId === "") && <option value="">{t("inventory.orgStock")}</option>}
                {teamChoices.map((tm) => (
                  <option key={tm.id} value={tm.id}>
                    {tm.name}
                  </option>
                ))}
                {item?.teamId && !teamChoices.some((tm) => tm.id === item.teamId) && <option value={item.teamId}>{ov.teams.find((tm) => tm.id === item.teamId)?.name ?? "—"}</option>}
              </select>
            </label>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <label className={field}>
              <span className={label}>{t("inventory.f.category")}</span>
              <input className={input} list="wh-categories" maxLength={80} value={v.category} onChange={set("category")} disabled={isDevice} />
              <datalist id="wh-categories">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </label>
            <label className={field}>
              <span className={label}>{t("inventory.f.manufacturer")}</span>
              <input className={input} maxLength={120} value={v.manufacturer} onChange={set("manufacturer")} disabled={isDevice} />
            </label>
            <label className={field}>
              <span className={label}>{t("inventory.f.model")}</span>
              <input className={input} maxLength={120} value={v.model} onChange={set("model")} disabled={isDevice} />
            </label>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={field}>
              <span className={label}>{t("inventory.f.serial")}</span>
              <input className={`${input} font-mono`} maxLength={120} value={v.serialNumber} onChange={set("serialNumber")} disabled={isDevice} />
            </label>
            <label className={field}>
              <span className={label}>{t("inventory.f.rfid")}</span>
              <input className={`${input} font-mono uppercase`} maxLength={80} value={v.rfidEpc} onChange={set("rfidEpc")} placeholder="E280…" />
            </label>
          </div>
          {/* D98: where it is mounted (a place, point or equipment) comes from Install / Move; here only where it is KEPT */}
          {item?.assetId && (
            <p className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">{t("inventory.form.mountedAt", { where: item.assetName ?? "" })}</p>
          )}
          <label className={field}>
            <span className={label}>{t("inventory.form.keptIn")}</span>
            <select
              className={input}
              value={newLoc ? "__new" : v.locationId}
              onChange={(e) => (e.target.value === "__new" ? setNewLoc({ name: "", kind: "cabinet", placeId: "" }) : (setNewLoc(null), setV({ ...v, locationId: e.target.value })))}
            >
              <option value="">{usable.length ? "—" : t("inventory.form.noStorage")}</option>
              {sortedLocations(usable, locs).map((l) => (
                <option key={l.id} value={l.id}>
                  {locationPath(locs, l.id)}
                  {l.code ? ` (${l.code})` : ""}
                </option>
              ))}
              <option value="__new">{t("inventory.form.newStorage")}</option>
            </select>
          </label>
          {newLoc && (
            <div className="grid gap-2 rounded-lg border bg-muted/30 p-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <input className={input} placeholder={t("inventory.form.storageName")} value={newLoc.name} onChange={(e) => setNewLoc({ ...newLoc, name: e.target.value })} />
                <select className={input} value={newLoc.kind} onChange={(e) => setNewLoc({ ...newLoc, kind: e.target.value })}>
                  {(["cabinet", "shelf", "bin", "other"] as const).map((k) => (
                    <option key={k} value={k}>
                      {t(`inventory.form.storageKind.${k}`)}
                    </option>
                  ))}
                </select>
              </div>
              <select className={input} value={newLoc.placeId} onChange={(e) => setNewLoc({ ...newLoc, placeId: e.target.value })}>
                <option value="">{t("inventory.form.storagePlace")}</option>
                {ov.places
                  .filter((p) => p.category === "place")
                  .map((p) => ({ id: p.id, label: [...p.ancestors.map((a) => ov.places.find((x) => x.id === a)?.name).filter(Boolean), p.name].join(" › ") }))
                  .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
              </select>
              {locError && <p className="text-xs text-destructive">{locError}</p>}
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setNewLoc(null)}>
                  {t("common.cancel")}
                </Button>
                <Button type="button" size="sm" disabled={!newLoc.name.trim() || !newLoc.placeId} onClick={() => void createLocation()}>
                  {t("inventory.form.createStorage")}
                </Button>
              </div>
            </div>
          )}
          {/* D88: devices enter through "Receive device" (the Devices form); here they are shown, not linked */}
          {isDevice ? (
            <p className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
              {t("inventory.form.deviceLocked", { device: item!.device ? `${item!.device.label}${item!.device.model ? ` · ${item!.device.model}` : ""}` : "" })}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">{t("inventory.form.notADevice")}</p>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={field}>
              <span className={label}>{t("inventory.f.acquired")}</span>
              <input type="date" className={input} value={v.acquiredAt} onChange={set("acquiredAt")} />
            </label>
          </div>
          <label className={field}>
            <span className={label}>{t("inventory.f.notes")}</span>
            <textarea className={`${input} h-20 py-2`} maxLength={4000} value={v.notes} onChange={set("notes")} />
          </label>
          {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">{error}</p>}
        </form>
        <SheetFooter className="flex-row flex-wrap items-center gap-2 border-t">
          {item?.canEdit && (
            <Button type="button" variant="ghost" className="text-destructive" disabled={busy} onClick={() => void remove()}>
              {t("inventory.form.delete")}
            </Button>
          )}
          <span className="flex-1" />
          <Button type="button" variant="outline" onClick={onClose}>
            {t("inventory.cancel")}
          </Button>
          <Button type="submit" form="wh-item-form" disabled={busy || !v.name.trim()}>
            {item ? t("inventory.save") : t("inventory.form.create")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
