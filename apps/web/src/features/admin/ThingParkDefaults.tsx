// A ThingPark connection's defaults for devices created from zc8 (Integrations › Network servers): the device profile
// -- LoRaWAN MAC version, regional parameters and class only; a generic one for the region is enough, since payloads
// are decoded in zc8 -- and the connection that sends the uplinks to zc8. New device and Move then only ask for the
// device's DevEUI, name and keys. Both come from the account's own catalog (searched here, never typed). One profile per
// LoRaWAN version (1.0.3 / 1.0.4): a ThingPark profile describes the radio, so OTAA and ABP devices share it.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { genericProfilesQuery, lnsCall, thingParkCatalogQuery, type LnsServer, type LorawanVersion } from "@/lib/lns";

const field = "h-8 rounded border bg-background px-2 text-sm";

// a profile as the default for one LoRaWAN version (OTAA and ABP); 1.0.3 also stays the connection's single default
const forVersion = (v: LorawanVersion, p: { id: string; name: string }) => ({
  defaultProfiles: { [`${v}:otaa`]: p, [`${v}:abp`]: p },
  ...(v === "1.0.3" ? { tpDefaultProfileId: p.id, tpDefaultProfileName: p.name } : {}),
});
const VERSIONS: LorawanVersion[] = ["1.0.3", "1.0.4"];

export function ThingParkDefaults({ org, server }: { org: string; server: LnsServer }) {
  const qc = useQueryClient();
  const [q, setQ] = useState("generic");
  const [search, setSearch] = useState("");
  const cat = useQuery({ ...thingParkCatalogQuery(org, server.id, search), enabled: search.length >= 2 });
  const [profile, setProfile] = useState<{ id: string; name: string } | null>(null);
  const [connection, setConnection] = useState<{ id: string; name: string } | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // a generic profile for this account's region / version / class (ranked from its catalog)
  const [cls, setCls] = useState<"A" | "C" | null>(null);
  const generic = useQuery({ ...genericProfilesQuery(org, server.id, cls ?? "A"), enabled: !!cls });
  const save = async (body: Record<string, unknown>) => {
    setBusy(true);
    setMsg(null);
    try {
      await lnsCall(org, "PATCH", `/servers/${server.id}`, body);
      setMsg({ text: t("tpDefaults.saved") });
      setProfile(null);
      setConnection(null);
      await qc.invalidateQueries({ queryKey: ["lns", org] });
    } catch (e) {
      setMsg({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="grid gap-2 rounded-md border p-3 text-sm">
      <h4 className="font-medium">{t("tpDefaults.title")}</h4>
      <p className="text-xs text-muted-foreground">{t("tpDefaults.help")}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {VERSIONS.map((v) => {
          const p = server.defaultProfiles?.[`${v}:otaa`] ?? (v === "1.0.3" && server.tpDefaultProfileId ? { id: server.tpDefaultProfileId, name: server.tpDefaultProfileName ?? "" } : undefined);
          return (
            <div key={v} className="contents">
              <dt className="text-muted-foreground">{t("tpDefaults.profileFor", { v })}</dt>
              <dd>{p ? `${p.name} (${p.id})` : <span className="text-amber-700 dark:text-amber-300">{t("tpDefaults.notSet")}</span>}</dd>
            </div>
          );
        })}
        <dt className="text-muted-foreground">{t("tpDefaults.connection")}</dt>
        <dd>{server.tpDefaultConnectionId ? (server.tpDefaultConnectionName ?? server.tpDefaultConnectionId) : <span className="text-amber-700 dark:text-amber-300">{t("tpDefaults.notSet")}</span>}</dd>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">{t("tpDefaults.generic")}</span>
        {(["A", "C"] as const).map((c) => (
          <Button key={c} type="button" size="xs" variant={cls === c ? "default" : "outline"} onClick={() => setCls(c)}>
            {t("tpDefaults.genericClass", { c })}
          </Button>
        ))}
      </div>
      {cls && generic.isPending && <p className="text-xs text-muted-foreground">{t("tpDefaults.loading")}</p>}
      {cls && generic.isError && <p className="text-xs text-destructive">{(generic.error as Error).message}</p>}
      {cls && generic.data && (
        <div className="grid gap-1 rounded bg-muted/40 p-2 text-xs">
          <span className="text-muted-foreground">{t("tpDefaults.genericFor", { region: generic.data.region?.toUpperCase() ?? "?", versions: generic.data.versions.join(", ") || "?", c: generic.data.class })}</span>
          {generic.data.profiles.length ? (
            generic.data.profiles.slice(0, 8).map((p) => (
              <div key={p.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate" title={p.id}>
                  {p.name} <span className="font-mono text-muted-foreground">{p.id}</span>
                </span>
                {VERSIONS.map((v) => {
                  const on = server.defaultProfiles?.[`${v}:otaa`]?.id === p.id;
                  return (
                    <Button key={v} type="button" size="xs" variant={on ? "default" : "outline"} disabled={busy || on} onClick={() => void save(forVersion(v, p))}>
                      {t("tpDefaults.useFor", { v })}
                    </Button>
                  );
                })}
              </div>
            ))
          ) : (
            <span className="text-amber-700 dark:text-amber-300">{t("tpDefaults.noGeneric", { total: generic.data.genericTotal })}</span>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <input className={`${field} min-w-48 flex-1`} placeholder={t("tpCreate.profileSearch")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("tpCreate.profileSearch")} />
        <Button type="button" size="sm" variant="outline" disabled={q.trim().length < 2} onClick={() => setSearch(q.trim())}>
          {t("common.search")}
        </Button>
      </div>
      {cat.data && (
        <>
          <select className={field} size={Math.min(8, Math.max(2, cat.data.profiles.length))} value={profile?.id ?? ""} onChange={(e) => setProfile(cat.data!.profiles.find((p) => p.id === e.target.value) ?? null)} aria-label={t("tpDefaults.profile")}>
            {cat.data.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} -- {p.id}
              </option>
            ))}
          </select>
          {!cat.data.profiles.length && <p className="text-xs text-muted-foreground">{t("tpCreate.noProfiles", { total: cat.data.profilesTotal })}</p>}
          <select className={field} value={connection?.id ?? ""} onChange={(e) => setConnection(cat.data!.connections.find((c) => c.id === e.target.value) ?? null)} aria-label={t("tpDefaults.connection")}>
            <option value="">{cat.data.connections.length ? `${t("tpDefaults.connection")}: —` : t("tpCreate.noConnections")}</option>
            {cat.data.connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <div className="flex flex-wrap justify-end gap-2">
            {VERSIONS.map((v) => (
              <Button key={v} type="button" size="sm" variant="outline" disabled={busy || !profile} onClick={() => profile && void save(forVersion(v, profile))}>
                {t("tpDefaults.useFor", { v })}
              </Button>
            ))}
            <Button type="button" size="sm" disabled={busy || !connection} onClick={() => connection && void save({ tpDefaultConnectionId: connection.id, tpDefaultConnectionName: connection.name })}>
              {t("tpDefaults.saveConnection")}
            </Button>
          </div>
        </>
      )}
      {msg && <p className={`text-xs ${msg.error ? "text-destructive" : "text-muted-foreground"}`}>{msg.text}</p>}
    </section>
  );
}
