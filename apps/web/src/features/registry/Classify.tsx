import { useState } from "react";
import { Button } from "@/components/ui/button";
import { registryFetch } from "./api";
import type { Asset } from "./types";
import type { Status } from "./RegistryPage";
import { t } from "@/i18n";
import { typeLabel } from "@/features/inventory/type-label";
import { SUPPLY_TYPES } from "./supply-api";

// D101: the nodes made before places / points / equipment were told apart (D93/D94) wait for an org owner/admin to say
// what each is. They used to be classified in Devices › Places & equipment; now a notice on the device table lists
// them while any are left. Classified, each is edited in its app (places and supply points: Places, meters, vehicles
// and equipment: Inventory).
export function ToClassify({ assets, onDone, setStatus }: { assets: Asset[]; onDone: () => Promise<void> | void; setStatus: (s: Status) => void }) {
  const [open, setOpen] = useState(false);
  const left = assets.filter((a) => !a.category);
  if (!left.length) return null;
  return (
    <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      <button type="button" className="font-medium underline" onClick={() => setOpen(!open)}>
        {t("registry.toClassify", { n: left.length })}
      </button>
      {open && (
        <ul className="mt-2 grid gap-1.5">
          {left.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{a.asset_name}</span>
              <CategoryBadge a={a} canClassify onDone={onDone} setStatus={setStatus} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// D93/D129: what a node is -- a place or a supply point (Places), a meter, a vehicle or equipment (Inventory); org
// owners/admins classify the ones made before that split.
type Category = "place" | "supply" | "meter" | "vehicle" | "equipment";
function CategoryBadge({ a, canClassify, onDone, setStatus }: { a: Asset; canClassify: boolean; onDone: () => Promise<void> | void; setStatus: (s: Status) => void }) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<Category>(a.parent_asset_id ? "supply" : "equipment");
  const [type, setType] = useState(a.asset_type ?? "");
  const [mobile, setMobile] = useState(false);
  if (a.category) return <span className="rounded-full bg-muted px-2 text-xs text-muted-foreground">{t(`registry.category.${a.category}`)}{a.mobile ? ` · ${t("registry.category.mobile")}` : ""}</span>;
  if (!canClassify) return <span className="rounded-full bg-amber-500/15 px-2 text-xs text-amber-800 dark:text-amber-300">{t("registry.category.none")}</span>;
  if (!open)
    return (
      <button type="button" className="rounded-full bg-amber-500/15 px-2 text-xs text-amber-800 underline dark:text-amber-300" onClick={() => setOpen(true)}>
        {t("registry.category.classify")}
      </button>
    );
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1 text-xs">
      <select className="rounded border px-1 py-0.5" value={category} onChange={(e) => setCategory(e.target.value as Category)}>
        <option value="supply" disabled={!a.parent_asset_id}>{t("registry.category.supply")}</option>
        <option value="meter">{t("registry.category.meter")}</option>
        <option value="vehicle">{t("registry.category.vehicle")}</option>
        <option value="equipment">{t("registry.category.equipment")}</option>
        <option value="place">{t("registry.category.place")}</option>
      </select>
      {category === "place" ? (
        <select className="rounded border px-1 py-0.5" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">—</option>
          {(["site", "building", "floor", "room", "zone", "area"] as const).map((k) => (
            <option key={k} value={k}>
              {t(`places.kind.${k}`)}
            </option>
          ))}
        </select>
      ) : category === "supply" ? (
        <select className="rounded border px-1 py-0.5" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">—</option>
          {SUPPLY_TYPES.map((x) => (
            <option key={x.code} value={x.code}>
              {typeLabel(x.code)}
            </option>
          ))}
        </select>
      ) : (
        <>
          <input className="w-28 rounded border px-1 py-0.5" placeholder={t("inventory.equipment.typePlaceholder")} value={type} onChange={(e) => setType(e.target.value)} />
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={mobile} onChange={(e) => setMobile(e.target.checked)} /> {t("registry.category.mobile")}
          </label>
        </>
      )}
      <Button
        type="button"
        size="xs"
        onClick={() =>
          registryFetch(`/assets/${a.id}/classify`, { method: "PATCH", body: JSON.stringify({ category, type: type || undefined, mobile }) })
            .then(async () => {
              setOpen(false);
              await onDone();
            })
            .catch((err) => setStatus({ message: String((err as Error).message ?? err), kind: "error" }))
        }
      >
        {t("registry.category.save")}
      </Button>
    </span>
  );
}
