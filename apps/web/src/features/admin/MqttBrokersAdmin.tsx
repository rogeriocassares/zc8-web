import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { API_URL, apiFetch } from "@/lib/api";
import { fmtDateTime, t } from "@/i18n";

// Administration > Integrations > MQTT brokers (DECISIONS.md D112): the organization's own broker as an input -- devices
// that already publish there (a KS-3000 Wi-Fi on device/{device id}/telemetry) reach zc8 without being reconfigured.
// services/input/lns subscribes; the password is write-only. "Relay commands" sends the meters' queued commands back
// out on that broker -- off until someone turns it on.

const input = "rounded border bg-background px-2 py-1.5 text-sm";
type MqttBroker = {
  id: string;
  name: string;
  url: string;
  username: string | null;
  hasPassword: boolean;
  topic: string;
  relayCommands: boolean;
  enabled: boolean;
  connectedAt: string | null;
  connError: string | null;
  lastMessageAt: string | null;
};

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await apiFetch(`${API_URL}${path}`, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? `${res.status}`);
  return data as T;
}
const mqttBrokersQuery = (org: string) => ({
  queryKey: ["org-admin", org, "mqtt-brokers"],
  queryFn: () => call<{ brokers: MqttBroker[] }>("GET", `/api/orgs/${org}/mqtt-brokers`),
});

export function MqttBrokersAdmin({ org }: { org: string }) {
  const qc = useQueryClient();
  const q = useQuery(mqttBrokersQuery(org));
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["org-admin", org, "mqtt-brokers"] }),
  });
  if (q.isPending) return <p className="text-sm text-muted-foreground">{t("common.loading")}</p>;
  if (q.isError) return <p className="text-sm text-destructive">{q.error.message}</p>;
  const base = `/api/orgs/${org}/mqtt-brokers`;
  const busy = run.isPending;
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">{t("brokers.help")}</p>
      {error && <p className="rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      {q.data.brokers.length === 0 && <p className="text-sm text-muted-foreground">{t("brokers.none")}</p>}
      <ul className="divide-y">
        {q.data.brokers.map((b) => (
          <li key={b.id} className="space-y-1 py-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <span className="font-medium">{b.name}</span> <span className="font-mono text-xs text-muted-foreground">{b.url} · {b.topic}</span>
              </span>
              <span className="flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={b.enabled} disabled={busy} onChange={() => run.mutate(() => call("PATCH", `${base}/${b.id}`, { enabled: !b.enabled }))} />
                  {t("brokers.enabled")}
                </label>
                <label className="flex items-center gap-1" title={t("brokers.relayHelp")}>
                  <input
                    type="checkbox"
                    checked={b.relayCommands}
                    disabled={busy}
                    onChange={() => (b.relayCommands || confirm(t("brokers.relayConfirm", { name: b.name }))) && run.mutate(() => call("PATCH", `${base}/${b.id}`, { relayCommands: !b.relayCommands }))}
                  />
                  {t("brokers.relay")}
                </label>
                <Button size="xs" variant="ghost" disabled={busy} onClick={() => confirm(t("brokers.deleteConfirm", { name: b.name })) && run.mutate(() => call("DELETE", `${base}/${b.id}`))}>
                  {t("common.delete")}
                </Button>
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {!b.enabled
                ? t("brokers.state.off")
                : b.connError
                  ? <span className="text-destructive">{b.connError}</span>
                  : b.connectedAt
                    ? t("brokers.state.on", { at: fmtDateTime(b.connectedAt) })
                    : t("brokers.state.connecting")}
              {b.lastMessageAt && ` · ${t("brokers.lastMessage", { at: fmtDateTime(b.lastMessageAt) })}`}
              {b.username && ` · ${t("brokers.user", { user: b.username })}`}
            </p>
          </li>
        ))}
      </ul>
      <NewBroker busy={busy} onCreate={(body) => run.mutate(() => call("POST", base, body))} />
    </div>
  );
}

function NewBroker({ busy, onCreate }: { busy: boolean; onCreate: (b: Record<string, unknown>) => void }) {
  const [f, setF] = useState({ name: "", url: "mqtt://", username: "", password: "", topic: "device/+/telemetry" });
  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-lg border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onCreate({ name: f.name, url: f.url, topic: f.topic, ...(f.username ? { username: f.username } : {}), ...(f.password ? { password: f.password } : {}) });
      }}
    >
      <input required placeholder={t("brokers.name")} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={`${input} w-40`} />
      <input required placeholder="mqtt://broker.example.com:1883" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} className={`${input} w-64 font-mono`} />
      <input required placeholder="device/+/telemetry" value={f.topic} onChange={(e) => setF({ ...f, topic: e.target.value })} className={`${input} w-48 font-mono`} title={t("brokers.topicHelp")} />
      <input placeholder={t("brokers.username")} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} className={`${input} w-36`} autoComplete="off" />
      <input type="password" placeholder={t("brokers.password")} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} className={`${input} w-36`} autoComplete="new-password" />
      <Button size="sm" type="submit" disabled={busy}>{t("brokers.add")}</Button>
    </form>
  );
}
