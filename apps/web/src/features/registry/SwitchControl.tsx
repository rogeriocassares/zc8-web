// D152: On / Off for a thing a device output switches -- a circuit (Places' supply-point card) or a valve / pump (its
// Inventory item). It sends that output's command (the KS3000's "relay" {state}) through the device's commands
// (POST /api/orgs/:org/devices/:id/commands: LoRaWAN downlink or MQTT, shown in its Commands); a valve asks first.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Power } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api";
import { API_URL } from "@/lib/host";
import { t } from "@/i18n";
import { registryFetch } from "./api";

type Switch = { deviceId: string; model: string; label: string; output: string; command: string; note: string | null };

export function SwitchControl({ assetId, kind, canEdit }: { assetId: string; kind: "circuit" | "valve"; canEdit: boolean }) {
  const { org } = useParams({ strict: false }) as { org?: string };
  const q = useQuery({ queryKey: ["registry", "switches", assetId], queryFn: () => registryFetch<Switch[]>(`/assets/${assetId}/switches`) });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  if (!q.data?.length) return null;

  async function send(s: Switch, on: boolean) {
    if (!org) return;
    // whether "on" opens or closes a valve depends on the valve (normally open / closed): the output is named, not the valve;
    // the output's own note follows (a KS-3000 relay is normally open and acts only when enabled in its calibration register)
    const ask = t(kind === "valve" ? (on ? "switch.confirmValveOn" : "switch.confirmValveOff") : on ? "switch.confirmOn" : "switch.confirmOff");
    if (!window.confirm(s.note ? `${ask}\n\n${s.note}` : ask)) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await apiFetch(`${API_URL}/api/orgs/${org}/devices/${s.deviceId}/commands`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command: s.command, params: { state: on ? 1 : 0 } }) });
      const body = (await r.json().catch(() => ({}))) as { error?: string; status?: string };
      if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
      setMsg({ text: t("switch.sent", { status: body.status ?? "sent" }) });
    } catch (e) {
      setMsg({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-1.5 rounded-md border bg-muted/30 p-2 text-xs">
      {q.data.map((s) => (
        <div key={`${s.deviceId}:${s.output}`} className="flex flex-wrap items-center gap-2">
          <Power className="size-3.5 text-muted-foreground" />
          <span className="min-w-0 flex-1">{t("switch.by", { device: `${s.model.toUpperCase()} ${s.label}`, output: s.output.toUpperCase() })}</span>
          {canEdit && (
            <>
              <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void send(s, true)}>
                {t("switch.on")}
              </Button>
              <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void send(s, false)}>
                {t("switch.off")}
              </Button>
            </>
          )}
        </div>
      ))}
      {msg && <p className={msg.error ? "text-destructive" : "text-muted-foreground"}>{msg.text}</p>}
    </div>
  );
}
