// A LoRaWAN device's keys typed once -- OTAA (AppKey, JoinEUI) or ABP (DevAddr, NwkSKey, AppSKey) -- for New device, the
// device view's Keys and Move. zc8 keeps them encrypted and never shows them again (only which activation and the
// JoinEUI / DevAddr, which are identifiers), so a later move to another network server needs nothing typed.
import { t } from "@/i18n";
import type { LorawanClass, LorawanVersion } from "@/lib/lns";
import type { KeyDraft } from "./lorawan-keys";

const field = "h-8 rounded border bg-background px-2 text-sm";

export function KeyFields({ value, onChange, abpDisabled }: { value: KeyDraft; onChange: (k: KeyDraft) => void; abpDisabled?: string }) {
  const set = (p: Partial<KeyDraft>) => onChange({ ...value, ...p });
  const secret = (label: string, k: "appKey" | "nwkSKey" | "appSKey") => (
    <label className="grid gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <input type="password" autoComplete="off" className={`${field} font-mono`} placeholder="32 hex" value={value[k]} onChange={(e) => set({ [k]: e.target.value.trim() })} />
    </label>
  );
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className="text-muted-foreground">{t("lnsKeys.activation")}</span>
        {(["otaa", "abp"] as const).map((a) => (
          <label key={a} className="flex items-center gap-1" title={a === "abp" ? abpDisabled : undefined}>
            <input type="radio" checked={value.activation === a} disabled={a === "abp" && !!abpDisabled} onChange={() => set({ activation: a })} /> {a.toUpperCase()}
          </label>
        ))}
      </div>
      {abpDisabled && <p className="text-xs text-muted-foreground">{abpDisabled}</p>}
      {value.activation === "otaa" ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {secret("AppKey", "appKey")}
          <label className="grid gap-0.5">
            <span className="text-xs text-muted-foreground">{t("lnsMove.joinEui")}</span>
            <input className={`${field} font-mono`} placeholder="16 hex" value={value.joinEui} onChange={(e) => set({ joinEui: e.target.value.trim() })} />
          </label>
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-3">
          <label className="grid gap-0.5">
            <span className="text-xs text-muted-foreground">DevAddr</span>
            <input className={`${field} font-mono`} placeholder="8 hex" value={value.devAddr} onChange={(e) => set({ devAddr: e.target.value.trim() })} />
          </label>
          {secret("NwkSKey", "nwkSKey")}
          {secret("AppSKey", "appSKey")}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{t("lnsKeys.kept")}</p>
    </div>
  );
}

export function VersionSelect({ value, onChange, cls, onClass }: { value: LorawanVersion; onChange: (v: LorawanVersion) => void; cls?: LorawanClass; onClass?: (c: LorawanClass) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground">{t("lnsKeys.version")}</span>
        <select className={field} value={value} onChange={(e) => onChange(e.target.value as LorawanVersion)}>
          <option value="1.0.0">LoRaWAN 1.0.0</option>
          <option value="1.0.3">LoRaWAN 1.0.3</option>
          <option value="1.0.4">LoRaWAN 1.0.4</option>
        </select>
      </label>
      {onClass && (
        <label className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">{t("lnsKeys.class")}</span>
          <select className={field} value={cls ?? "A"} onChange={(e) => onClass(e.target.value as LorawanClass)}>
            <option value="A">{t("lnsKeys.classA")}</option>
            <option value="C">{t("lnsKeys.classC")}</option>
          </select>
        </label>
      )}
    </div>
  );
}
