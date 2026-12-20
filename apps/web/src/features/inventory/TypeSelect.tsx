import { useState } from "react";
import { EQUIPMENT_TYPES, isKnownEquipmentType } from "@zc8/types";
import { t } from "@/i18n";

// D126: what a box is, from the shared list (grouped by role, D127); "Other" keeps a type outside it as typed.
type Role = "supply" | "meter" | "transmitter" | "vehicle" | "other";
export function TypeSelect({ value, onChange, className, id, roles }: { value: string; onChange: (v: string) => void; className?: string; id?: string; roles?: Role[] }) {
  const [custom, setCustom] = useState(!!value && !isKnownEquipmentType(value));
  // D128/D129: by role -- supply points, meters, transmitters (device models only), vehicles, the rest
  const groups = (roles ?? (["supply", "meter", "transmitter", "vehicle", "other"] as const)).map((role) => ({ key: role, list: EQUIPMENT_TYPES.filter((x) => x.role === role) }));
  return (
    <div className="grid gap-1.5">
      <select
        id={id}
        className={className}
        value={custom ? "__other" : value}
        onChange={(e) => {
          if (e.target.value === "__other") {
            setCustom(true);
            onChange("");
          } else {
            setCustom(false);
            onChange(e.target.value);
          }
        }}
      >
        <option value="">{t("inventory.typeNone")}</option>
        {groups.map((g) => (
          <optgroup key={g.key} label={t(`inventory.role.${g.key}`)}>
            {g.list.map((x) => (
              <option key={x.code} value={x.code}>
                {t(`inventory.types.${x.code}`)}
              </option>
            ))}
          </optgroup>
        ))}
        <option value="__other">{t("inventory.typeOther")}</option>
      </select>
      {custom && <input className={className} maxLength={60} value={value} onChange={(e) => onChange(e.target.value)} placeholder={t("inventory.typeCustom")} autoFocus />}
    </div>
  );
}
