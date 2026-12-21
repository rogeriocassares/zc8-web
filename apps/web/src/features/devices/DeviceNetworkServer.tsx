// A LoRaWAN device's network server, and moving it to another one (ChirpStack <-> ThingPark, or between two of one kind)
// -- or re-creating it there as a standby copy while zc8 keeps sending through the current one.
// The device is created on the new network server with the keys zc8 keeps for it (typed once: at creation, in Keys here,
// or in this form) -- or found there already -- and zc8's link moves to it: commands and the mirror follow. Its profile
// is the target's default for the LoRaWAN version and activation. The old network server is never touched: remove the
// device there once it has joined the new one. API: GET / POST /api/orgs/:org/lns/registry-devices/:id[/move|/keys].
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Radio } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { defaultProfileFor, lnsCall, lnsCatalogQuery, lnsDeviceLinkQuery, lnsServersQuery, saveDeviceKeys, thingParkCatalogQuery, type KeyStatus, type LnsServer, type LorawanClass, type LorawanVersion } from "@/lib/lns";
import { KeyFields, VersionSelect } from "./LorawanKeys";
import { emptyKeys, keysBody, keysValid, type KeyDraft } from "./lorawan-keys";

const field = "h-8 rounded border bg-background px-2 text-sm";
const providerName = (p: string) => (p === "thingpark" ? "ThingPark" : "ChirpStack");

export function DeviceNetworkServer({ org, deviceId }: { org: string; deviceId: string }) {
  const qc = useQueryClient();
  const link = useQuery(lnsDeviceLinkQuery(org, deviceId));
  const servers = useQuery(lnsServersQuery(org));
  const [moving, setMoving] = useState(false);
  const [editKeys, setEditKeys] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const l = link.data;
  if (!l?.devEui) return null;
  const current = l.link;
  const targets = (servers.data ?? []).filter((s) => s.id !== current?.serverId && (s.provider === "thingpark" || s.tenantId));
  return (
    <section className="grid gap-2 rounded-lg border p-4 text-sm">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <Radio className="size-4" /> {t("lnsMove.title")}
      </h3>
      <p>
        {current ? (
          <>
            {t("lnsMove.on")} <b>{current.serverName}</b> <span className="text-muted-foreground">({providerName(current.provider)})</span>
          </>
        ) : (
          <span className="text-amber-700 dark:text-amber-300">{t("lnsMove.none")}</span>
        )}
      </p>
      {l.alsoOn.length > 0 && <p className="text-xs text-muted-foreground">{t("lnsMove.alsoOn", { servers: l.alsoOn.map((x) => `${x.serverName} (${providerName(x.provider)})`).join(", ") })}</p>}
      <p className="text-xs">
        <span className="text-muted-foreground">{t("lnsKeys.title")}: </span>
        {l.keys ? (
          t("lnsKeys.status", { activation: l.keys.activation.toUpperCase(), id: l.keys.activation === "abp" ? `DevAddr ${l.keys.devAddr}` : l.keys.joinEui ? `JoinEUI ${l.keys.joinEui}` : "—" })
        ) : (
          <span className="text-amber-700 dark:text-amber-300">{t("lnsKeys.none")}</span>
        )}
      </p>
      {msg && <p className={`text-xs ${msg.error ? "text-destructive" : "text-muted-foreground"}`}>{msg.text}</p>}
      {editKeys && (
        <KeysEditor
          org={org}
          deviceId={deviceId}
          onCancel={() => setEditKeys(false)}
          onDone={async () => {
            setEditKeys(false);
            setMsg({ text: t("lnsKeys.saved") });
            await qc.invalidateQueries({ queryKey: ["lns", org] });
          }}
          onError={(text) => setMsg({ text, error: true })}
        />
      )}
      {!moving ? (
        <div className="flex flex-wrap gap-2">
          {targets.length > 0 && (
            <Button type="button" size="sm" variant="outline" onClick={() => (setMoving(true), setEditKeys(false), setMsg(null))}>
              {t("lnsMove.button")}
            </Button>
          )}
          {!editKeys && (
            <Button type="button" size="sm" variant="ghost" onClick={() => (setEditKeys(true), setMsg(null))}>
              {l.keys ? t("lnsKeys.replace") : t("lnsKeys.add")}
            </Button>
          )}
        </div>
      ) : (
        <MoveForm
          org={org}
          deviceId={deviceId}
          targets={targets}
          alsoOn={new Set(l.alsoOn.map((x) => x.serverId))}
          kept={l.keys}
          onCancel={() => setMoving(false)}
          onDone={async (text) => {
            setMoving(false);
            setMsg({ text });
            await qc.invalidateQueries({ queryKey: ["lns", org] });
          }}
          onError={(text) => setMsg({ text, error: true })}
        />
      )}
    </section>
  );
}

function KeysEditor({ org, deviceId, onCancel, onDone, onError }: { org: string; deviceId: string; onCancel: () => void; onDone: () => void; onError: (msg: string) => void }) {
  const [k, setK] = useState<KeyDraft>(emptyKeys);
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid gap-2 rounded-md bg-muted/40 p-3">
      <p className="text-xs text-muted-foreground">{t("lnsKeys.help")}</p>
      <KeyFields value={k} onChange={setK} />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!keysValid(k) || busy}
          onClick={async () => {
            setBusy(true);
            try {
              await saveDeviceKeys(org, deviceId, keysBody(k));
              onDone();
            } catch (e) {
              onError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {t("lnsKeys.save")}
        </Button>
      </div>
    </div>
  );
}

function MoveForm({ org, deviceId, targets, alsoOn, kept, onCancel, onDone, onError }: { org: string; deviceId: string; targets: LnsServer[]; alsoOn: Set<string>; kept: KeyStatus; onCancel: () => void; onDone: (msg: string) => void; onError: (msg: string) => void }) {
  const [mode, setMode] = useState<"move" | "copy">("move"); // copy = a standby device there; zc8 keeps the current link
  const [serverId, setServerId] = useState(targets[0]?.id ?? "");
  const target = targets.find((s) => s.id === serverId);
  const there = alsoOn.has(serverId); // already mirrored there: only the link moves, no keys needed (a copy is refused)
  const isTp = target?.provider === "thingpark";
  const cs = useQuery({ ...lnsCatalogQuery(org, serverId), enabled: !!target && !isTp && !there });
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const tp = useQuery({ ...thingParkCatalogQuery(org, serverId, search), enabled: !!target && isTp && !there && search.length >= 2 });
  const [f, setF] = useState({ applicationId: "", deviceProfileId: "", profileId: "", profileName: "", connectionId: "", ack: false });
  const [version, setVersion] = useState<LorawanVersion>("1.0.3");
  const [cls, setCls] = useState<LorawanClass>("A");
  // the kept keys, unless new ones are typed here (they are kept from then on)
  const [typeKeys, setTypeKeys] = useState(!kept);
  const [k, setK] = useState<KeyDraft>(emptyKeys);
  const [busy, setBusy] = useState(false);
  const activation = typeKeys ? k.activation : (kept?.activation ?? "otaa");
  const abpOnTp = isTp && activation === "abp";
  const keysOk = there || (typeKeys ? keysValid(k) : !!kept);
  const dflt = defaultProfileFor(target, version, activation, cls);
  const apps = cs.data?.applications ?? [];
  const placeOk = there || (isTp ? !!f.profileId || !!dflt : (!!f.applicationId || apps.length === 1) && (!!f.deviceProfileId || !!dflt));
  const ready = !!target && keysOk && placeOk && f.ack && !(mode === "copy" && there) && !(abpOnTp && !there);

  async function move() {
    setBusy(true);
    try {
      await lnsCall(org, "POST", `/registry-devices/${deviceId}/move`, {
        serverId,
        ...(mode === "copy" ? { copyOnly: true } : {}),
        lorawanVersion: version,
        lorawanClass: cls,
        ...(there || !typeKeys ? {} : keysBody(k)),
        ...(!there && isTp ? { thingpark: { ...(f.profileId ? { profileId: f.profileId, profileName: f.profileName || undefined } : {}), ...(f.connectionId ? { connectionIds: [f.connectionId] } : {}) } } : {}),
        ...(!there && !isTp ? { chirpstack: { ...(f.applicationId ? { applicationId: f.applicationId } : {}), ...(f.deviceProfileId ? { deviceProfileId: f.deviceProfileId } : {}) } } : {}),
      });
      onDone(mode === "copy" ? t("lnsMove.copied", { server: target!.name }) : t("lnsMove.done", { server: target!.name }));
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-2 rounded-md bg-muted/40 p-3">
      <div className="flex flex-wrap gap-3 text-xs">
        {(["move", "copy"] as const).map((m) => (
          <label key={m} className="flex items-center gap-1">
            <input type="radio" checked={mode === m} onChange={() => setMode(m)} /> {t(`lnsMove.mode.${m}`)}
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{mode === "copy" ? t("lnsMove.copyHelp") : t("lnsMove.help")}</p>
      <label className="grid gap-0.5">
        <span className="text-xs text-muted-foreground">{t("lnsMove.to")}</span>
        <select className={field} value={serverId} onChange={(e) => setServerId(e.target.value)}>
          {targets.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {providerName(s.provider)}
              {alsoOn.has(s.id) ? ` — ${t("lnsMove.alreadyThere")}` : ""}
            </option>
          ))}
        </select>
      </label>
      {there ? (
        <p className={`text-xs ${mode === "copy" ? "text-amber-700 dark:text-amber-300" : ""}`}>{mode === "copy" ? t("lnsMove.copyThere") : t("lnsMove.thereHelp")}</p>
      ) : (
        <>
          {kept && (
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={!typeKeys} onChange={(e) => setTypeKeys(!e.target.checked)} />
              {t("lnsKeys.useKept", { activation: kept.activation.toUpperCase() })}
            </label>
          )}
          {typeKeys && <KeyFields value={k} onChange={setK} />}
          {abpOnTp && <p className="text-xs text-amber-700 dark:text-amber-300">{t("lnsKeys.abpThingPark")}</p>}
          <VersionSelect value={version} onChange={setVersion} cls={cls} onClass={setCls} />
          {dflt && !f.profileId && !f.deviceProfileId ? (
            <p className="text-xs text-muted-foreground">{t("tpDefaults.usingDefault", { name: `${dflt.name}${isTp && target?.tpDefaultConnectionName ? ` · ${target.tpDefaultConnectionName}` : ""}` })}</p>
          ) : null}
          {isTp ? (
            <div className="grid gap-1">
              <span className="text-xs text-muted-foreground">{t("tpCreate.profile")}</span>
              <div className="flex gap-2">
                <input className={`${field} flex-1`} placeholder={t("tpCreate.profileSearch")} value={q} onChange={(e) => setQ(e.target.value)} />
                <Button type="button" size="sm" variant="outline" disabled={q.trim().length < 2} onClick={() => setSearch(q.trim())}>
                  {t("common.search")}
                </Button>
              </div>
              {tp.data && (
                <select className={field} value={f.profileId} onChange={(e) => setF({ ...f, profileId: e.target.value, profileName: tp.data!.profiles.find((p) => p.id === e.target.value)?.name ?? "" })}>
                  <option value="">—</option>
                  {tp.data.profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              {tp.data && (
                <select className={field} value={f.connectionId} onChange={(e) => setF({ ...f, connectionId: e.target.value })} aria-label={t("tpCreate.connection")}>
                  <option value="">{tp.data.connections.length ? `${t("tpCreate.connection")}: —` : t("tpCreate.noConnections")}</option>
                  {tp.data.connections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              <select className={field} value={f.applicationId} onChange={(e) => setF({ ...f, applicationId: e.target.value })} aria-label={t("lns.col.application")}>
                <option value="">{t("lns.col.application")}</option>
                {(cs.data?.applications ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <select className={field} value={f.deviceProfileId} onChange={(e) => setF({ ...f, deviceProfileId: e.target.value })} aria-label={t("lns.col.profile")}>
                <option value="">{t("lns.col.profile")}</option>
                {(cs.data?.deviceProfiles ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </>
      )}
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" className="mt-0.5" checked={f.ack} onChange={(e) => setF({ ...f, ack: e.target.checked })} />
        <span>{mode === "copy" ? t("lnsMove.copyAck") : t("lnsMove.ack")}</span>
      </label>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button type="button" size="sm" disabled={!ready || busy} onClick={() => void move()}>
          {mode === "copy" ? t("lnsMove.copyConfirm") : t("lnsMove.confirm")}
        </Button>
      </div>
    </div>
  );
}
