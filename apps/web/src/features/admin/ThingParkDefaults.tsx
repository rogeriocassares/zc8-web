// A ThingPark connection's defaults for devices created from zc8 (Integrations › Network servers): the device profile
// -- LoRaWAN MAC version, regional parameters and class only; a generic one for the region is enough, since payloads
// are decoded in zc8 -- and the connection that sends the uplinks to zc8. New device and Move then only ask for the
// device's DevEUI, name and keys. Both come from the account's own catalog (searched here, never typed). One profile per
// LoRaWAN version (1.0.3 / 1.0.4) and class: a ThingPark profile describes the radio -- class A and class C are separate
// generic profiles -- so OTAA and ABP devices share it; New device / Move pick by version + class.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { genericProfilesQuery, lnsCall, slotOf, thingParkCatalogQuery, type LnsServer, type LorawanClass, type LorawanVersion } from "@/lib/lns";

const field = "h-8 rounded border bg-background px-2 text-sm";

// a profile as the default for one LoRaWAN version + class (OTAA and ABP); 1.0.3 class A also stays the connection's
// single default
const forVersion = (v: LorawanVersion, c: LorawanClass, p: { id: string; name: string }) => ({
  defaultProfiles: { [slotOf(v, "otaa", c)]: p, [slotOf(v, "abp", c)]: p },
  ...(v === "1.0.3" && c === "A" ? { tpDefaultProfileId: p.id, tpDefaultProfileName: p.name } : {}),
});
const VERSIONS: LorawanVersion[] = ["1.0.3", "1.0.4"];
const SLOTS = VERSIONS.flatMap((v) => (["A", "C"] as const).map((c) => ({ v, c })));
// no default for that version + class any more (OTAA and ABP); 1.0.3 class A also clears the connection's single default
const clearVersion = (v: LorawanVersion, c: LorawanClass) => ({
  defaultProfiles: { [slotOf(v, "otaa", c)]: null, [slotOf(v, "abp", c)]: null },
  ...(v === "1.0.3" && c === "A" ? { tpDefaultProfileId: null, tpDefaultProfileName: null } : {}),
});
// the class written in a generic profile's name ("... - class C"); A when it says nothing
const classOf = (p: { id: string; name: string }): LorawanClass => (/class\s*c\b/i.test(p.name) || /Generic\s*C\./i.test(p.id) ? "C" : "A");
// the LoRaWAN version written in a profile's id or name ("..._1.0.3a_A", "LoRaWAN 1.0.4")
const versionOf = (p: { id: string; name: string }) => `${p.id} ${p.name}`.match(/1\.0\.[0-4]|1\.1/)?.[0] ?? null;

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
        {SLOTS.map(({ v, c }) => {
          const p = server.defaultProfiles?.[slotOf(v, "otaa", c)] ?? (v === "1.0.3" && c === "A" && server.tpDefaultProfileId ? { id: server.tpDefaultProfileId, name: server.tpDefaultProfileName ?? "" } : undefined);
          return (
            <div key={`${v}${c}`} className="contents">
              <dt className="text-muted-foreground">{t("tpDefaults.profileFor", { v, c })}</dt>
              <dd className="flex items-center gap-2">
                {p ? (
                  <>
                    <span className="min-w-0 truncate">
                      {p.name} <span className="font-mono text-muted-foreground">({p.id})</span>
                    </span>
                    <button type="button" disabled={busy} onClick={() => void save(clearVersion(v, c))} className="shrink-0 text-muted-foreground underline hover:text-destructive">
                      {t("tpDefaults.clear")}
                    </button>
                  </>
                ) : (
                  <span className="text-amber-700 dark:text-amber-300">{t("tpDefaults.notSet")}</span>
                )}
              </dd>
            </div>
          );
        })}
        <dt className="text-muted-foreground">{t("tpDefaults.connection")}</dt>
        <dd className="flex items-center gap-2">
          {server.tpDefaultConnectionId ? (
            <>
              <span>{server.tpDefaultConnectionName ?? server.tpDefaultConnectionId}</span>
              <button type="button" disabled={busy} onClick={() => void save({ tpDefaultConnectionId: null, tpDefaultConnectionName: null })} className="text-muted-foreground underline hover:text-destructive">
                {t("tpDefaults.clear")}
              </button>
            </>
          ) : (
            <span className="text-amber-700 dark:text-amber-300">{t("tpDefaults.notSet")}</span>
          )}
        </dd>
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
        <GenericList data={generic.data} server={server} busy={busy} onUse={(v, p) => void save(forVersion(v, classOf(p), p))} />
      )}
      <div className="flex flex-wrap gap-2">
        <input className={`${field} min-w-48 flex-1`} placeholder={t("tpCreate.profileSearch")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("tpCreate.profileSearch")} />
        <Button type="button" size="sm" variant="outline" disabled={q.trim().length < 2} onClick={() => setSearch(q.trim())}>
          {t("common.search")}
        </Button>
      </div>
      {cat.data && (
        <>
          <ul className="max-h-56 overflow-y-auto rounded border text-xs" aria-label={t("tpDefaults.profile")}>
            {cat.data.profiles.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => setProfile(p)} className={`flex w-full gap-2 px-2 py-1 text-left hover:bg-muted ${profile?.id === p.id ? "bg-primary/10 font-medium" : ""}`}>
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <span className="shrink-0 font-mono text-muted-foreground">{p.id}</span>
                </button>
              </li>
            ))}
          </ul>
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
              <Button key={v} type="button" size="sm" variant="outline" disabled={busy || !profile} onClick={() => profile && void save(forVersion(v, classOf(profile), profile))}>
                {t("tpDefaults.useFor", { v, c: profile ? classOf(profile) : "A" })}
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

type Generic = { region: string | null; versions: string[]; class: string; profiles: { id: string; name: string }[]; genericTotal: number };

// every generic profile of the account, filtered by LoRaWAN version, region and text; the account's region first
function GenericList({ data, server, busy, onUse }: { data: Generic; server: LnsServer; busy: boolean; onUse: (v: LorawanVersion, p: { id: string; name: string }) => void }) {
  const [ver, setVer] = useState<string>("");
  const [region, setRegion] = useState(data.region ?? "");
  const [text, setText] = useState("");
  const versions = [...new Set(data.profiles.map(versionOf).filter((x): x is string => !!x))].sort();
  const shown = data.profiles.filter((p) => {
    const hay = `${p.id} ${p.name}`.toLowerCase();
    return (!ver || versionOf(p) === ver) && (!region.trim() || hay.includes(region.trim().toLowerCase())) && (!text.trim() || hay.includes(text.trim().toLowerCase()));
  });
  return (
    <div className="grid gap-1.5 rounded bg-muted/40 p-2 text-xs">
      <span className="text-muted-foreground">{t("tpDefaults.genericAll", { total: data.genericTotal, c: data.class })}</span>
      <div className="flex flex-wrap items-center gap-1">
        {["", ...versions].map((v) => (
          <Button key={v || "all"} type="button" size="xs" variant={ver === v ? "default" : "outline"} onClick={() => setVer(v)}>
            {v || t("tpDefaults.allVersions")}
          </Button>
        ))}
        <input className={`${field} h-7 w-28`} value={region} onChange={(e) => setRegion(e.target.value)} placeholder={t("tpDefaults.region")} aria-label={t("tpDefaults.region")} />
        <input className={`${field} h-7 min-w-32 flex-1`} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("tpDefaults.filter")} aria-label={t("tpDefaults.filter")} />
      </div>
      {shown.length ? (
        <ul className="max-h-72 divide-y overflow-y-auto rounded border bg-background">
          {shown.map((p) => (
            <li key={p.id} className="flex items-center gap-2 px-2 py-1">
              <span className="min-w-0 flex-1 truncate" title={p.id}>
                {p.name} <span className="font-mono text-muted-foreground">{p.id}</span>
              </span>
              {VERSIONS.map((v) => {
                const on = server.defaultProfiles?.[slotOf(v, "otaa", classOf(p))]?.id === p.id;
                return (
                  <Button key={v} type="button" size="xs" variant={on ? "default" : "outline"} disabled={busy || on} onClick={() => onUse(v, p)}>
                    {t("tpDefaults.useFor", { v, c: classOf(p) })}
                  </Button>
                );
              })}
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-amber-700 dark:text-amber-300">{t("tpDefaults.noMatch")}</span>
      )}
    </div>
  );
}
