// ChirpStack device profiles from zc8 (Integrations › Network servers): the four standard ones -- LoRaWAN 1.0.3 / 1.0.4 x
// OTAA / ABP, class A, for the region -- made in one click and set as the defaults New device and Move use, so a device
// only needs its DevEUI, name and keys. Each default can point at another profile, and profiles can be edited here
// (name, region, version, regional parameters, OTAA): payloads are decoded in zc8, so the profile is radio settings only.
// API: POST .../servers/:id/standard-profiles, PATCH .../servers/:id (defaultProfiles), PATCH .../device-profiles/:id.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { createStandardProfiles, LNS_MAC_VERSIONS, LNS_REG_PARAMS, lnsCall, lnsCatalogQuery, PROFILE_SLOTS, updateDeviceProfile, type LnsProfile, type LnsServer } from "@/lib/lns";

const field = "h-8 rounded border bg-background px-2 text-sm";
const REGIONS = ["AU915", "US915", "EU868", "AS923"] as const;

export function ChirpStackProfiles({ org, server }: { org: string; server: LnsServer }) {
  const qc = useQueryClient();
  const cat = useQuery(lnsCatalogQuery(org, server.id));
  const [region, setRegion] = useState<string>("AU915");
  const [editing, setEditing] = useState<LnsProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const profiles = cat.data?.deviceProfiles ?? [];
  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      const text = await fn();
      await lnsCall(org, "POST", `/servers/${server.id}/sync`).catch(() => null); // refresh the mirror's profile details
      await qc.invalidateQueries({ queryKey: ["lns", org] });
      setMsg({ text });
    } catch (e) {
      setMsg({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="grid gap-2 rounded-md border p-3 text-sm">
      <h4 className="font-medium">{t("csProfiles.title")}</h4>
      <p className="text-xs text-muted-foreground">{t("csProfiles.help")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <select className={field} value={region} onChange={(e) => setRegion(e.target.value)} aria-label={t("csProfiles.region")}>
          {REGIONS.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() => void run(async () => {
            const r = await createStandardProfiles(org, server.id, region);
            return r.created.length ? t("csProfiles.created", { n: r.created.length }) : t("csProfiles.existed");
          })}
        >
          {t("csProfiles.standard")}
        </Button>
      </div>
      <div className="grid gap-1 sm:grid-cols-2">
        {PROFILE_SLOTS.map((slot) => {
          const [v, a] = slot.split(":");
          const cur = server.defaultProfiles?.[slot];
          return (
            <label key={slot} className="grid gap-0.5">
              <span className="text-xs text-muted-foreground">{t("csProfiles.slot", { v: v!, a: a!.toUpperCase() })}</span>
              <select
                className={field}
                value={cur?.id ?? ""}
                disabled={busy}
                onChange={(e) => {
                  const p = profiles.find((x) => x.externalId === e.target.value);
                  if (p) void run(async () => (await lnsCall(org, "PATCH", `/servers/${server.id}`, { defaultProfiles: { [slot]: { id: p.externalId, name: p.name } } }), t("tpDefaults.saved")));
                }}
              >
                <option value="">{t("tpDefaults.notSet")}</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.externalId}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      </div>
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">{t("csProfiles.list", { n: profiles.length })}</summary>
        <ul className="mt-1 grid gap-1 text-xs">
          {profiles.map((p) => (
            <li key={p.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">
                {p.name}{" "}
                <span className="text-muted-foreground">
                  {[p.region, p.macVersion, p.regParamsRevision, p.supportsOtaa === false ? "ABP" : p.supportsOtaa ? "OTAA" : null].filter(Boolean).join(" · ")}
                </span>
              </span>
              <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(p)}>
                {t("csProfiles.edit")}
              </Button>
            </li>
          ))}
        </ul>
      </details>
      {editing && (
        <ProfileEditor
          key={editing.id}
          profile={editing}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={(body) =>
            void run(async () => {
              await updateDeviceProfile(org, server.id, editing.id, body);
              setEditing(null);
              return t("csProfiles.saved");
            })
          }
        />
      )}
      {msg && <p className={`text-xs ${msg.error ? "text-destructive" : "text-muted-foreground"}`}>{msg.text}</p>}
    </section>
  );
}

function ProfileEditor({ profile, busy, onCancel, onSave }: { profile: LnsProfile; busy: boolean; onCancel: () => void; onSave: (b: { name: string; region?: string; macVersion?: string; regParamsRevision?: string; supportsOtaa?: boolean }) => void }) {
  const [f, setF] = useState({ name: profile.name, region: profile.region ?? "", macVersion: profile.macVersion ?? "", regParamsRevision: profile.regParamsRevision ?? "", otaa: profile.supportsOtaa ?? true });
  return (
    <form
      className="grid gap-2 rounded-md bg-muted/40 p-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ name: f.name, ...(f.region ? { region: f.region } : {}), ...(f.macVersion ? { macVersion: f.macVersion } : {}), ...(f.regParamsRevision ? { regParamsRevision: f.regParamsRevision } : {}), supportsOtaa: f.otaa });
      }}
    >
      <input required className={`${field} sm:col-span-2`} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} aria-label={t("csProfiles.name")} />
      <select className={field} value={f.region} onChange={(e) => setF({ ...f, region: e.target.value })} aria-label={t("csProfiles.region")}>
        {!REGIONS.includes(f.region as never) && <option value={f.region}>{f.region || "—"}</option>}
        {REGIONS.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </select>
      <select className={field} value={f.macVersion} onChange={(e) => setF({ ...f, macVersion: e.target.value })} aria-label={t("csProfiles.mac")}>
        {LNS_MAC_VERSIONS.filter((m) => m !== "LORAWAN_1_0_0" && m !== "LORAWAN_1_0_1").map((m) => (
          <option key={m}>{m}</option>
        ))}
      </select>
      <select className={field} value={f.regParamsRevision} onChange={(e) => setF({ ...f, regParamsRevision: e.target.value })} aria-label={t("csProfiles.rp")}>
        {LNS_REG_PARAMS.filter((r) => r !== "RP002_1_0_5").map((r) => (
          <option key={r}>{r}</option>
        ))}
      </select>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={f.otaa} onChange={(e) => setF({ ...f, otaa: e.target.checked })} /> {t("csProfiles.otaa")}
      </label>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          {t("csProfiles.save")}
        </Button>
      </div>
    </form>
  );
}
