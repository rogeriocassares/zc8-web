import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { APP_CATALOG, type AppSlug } from "@zc8/types";
import { Button } from "@/components/ui/button";
import { adminCall } from "@/lib/admin-api";
import { meContextQuery } from "@/lib/me-context";
import { fmtDate, fmtDateTime, t } from "@/i18n";

// D119: organization links (Administration › Partners). Offer this org's data to another org or an enterprise account
// (apps, role, personal data, purpose, end date); accept or decline what others offer, choosing who here gets it; end
// either side; the owner sees who read what. Links are permissions, never shared tokens.
type Link = {
  id: string;
  ownerName: string;
  granteeName: string;
  apps: string[];
  role: "viewer" | "operator" | "editor";
  includePersonal: boolean;
  purpose: string;
  endsAt: string | null;
  status: "offered" | "active" | "declined" | "revoked";
  audience: "members" | "people" | "group";
  audienceGroup: string | null;
  people: string[];
  expired: boolean;
  createdAt: string;
};
type Data = { offered: Link[]; incoming: Link[]; sso: boolean };
const input = "rounded border bg-background px-2 py-1.5 text-sm";

export function PartnersTab({ org }: { org: string }) {
  const qc = useQueryClient();
  const base = `/api/orgs/${org}/admin/links`;
  const q = useQuery({ queryKey: ["org-admin", org, "links"], queryFn: () => adminCall("GET", base) as Promise<Data> });
  const me = useQuery(meContextQuery).data;
  const installed = (me?.orgs.find((o) => o.slug === org)?.installed ?? []).filter((a) => APP_CATALOG[a].scope === "org");
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["org-admin", org, "links"] }),
  });
  const d = q.data;
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t("links.help")}</p>
      {error && <p className="rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      <section className="rounded-xl border bg-card p-4 shadow-xs">
        <h2 className="mb-2 font-semibold">{t("links.incoming")}</h2>
        {!d?.incoming.length && <p className="text-sm text-muted-foreground">{t("links.noneIncoming")}</p>}
        <ul className="divide-y">
          {d?.incoming.map((l) => <Incoming key={l.id} l={l} sso={d.sso} busy={run.isPending} run={(fn) => run.mutate(fn)} base={base} />)}
        </ul>
      </section>
      <section className="rounded-xl border bg-card p-4 shadow-xs">
        <h2 className="mb-2 font-semibold">{t("links.offered")}</h2>
        {!d?.offered.length && <p className="mb-2 text-sm text-muted-foreground">{t("links.noneOffered")}</p>}
        <ul className="mb-4 divide-y">
          {d?.offered.map((l) => <Offered key={l.id} l={l} busy={run.isPending} run={(fn) => run.mutate(fn)} base={base} />)}
        </ul>
        <Offer installed={installed} busy={run.isPending} onOffer={(body) => run.mutate(() => adminCall("POST", base, body))} />
      </section>
    </div>
  );
}

function Summary({ l, who }: { l: Link; who: string }) {
  return (
    <span className="block text-xs text-muted-foreground">
      {who} · {l.apps.map((a) => (a in APP_CATALOG ? t(`apps.${a as AppSlug}` as never) : a)).join(", ")} · {t(`links.role.${l.role}`)}
      {l.includePersonal && ` · ${t("links.withPersonal")}`}
      {l.endsAt && ` · ${t("links.until", { date: fmtDate(l.endsAt) })}`} · <em>{l.purpose}</em>
    </span>
  );
}
function Status({ l }: { l: Link }) {
  const s = l.expired && l.status === "active" ? "expired" : l.status;
  return <span className={`rounded px-1.5 py-0.5 text-[11px] ${s === "active" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : s === "offered" ? "bg-amber-500/15 text-amber-800 dark:text-amber-300" : "bg-muted text-muted-foreground"}`}>{t(`links.status.${s}`)}</span>;
}

function Incoming({ l, sso, busy, run, base }: { l: Link; sso: boolean; busy: boolean; run: (fn: () => Promise<unknown>) => void; base: string }) {
  const [audience, setAudience] = useState<Link["audience"]>("members");
  const [emails, setEmails] = useState("");
  const [group, setGroup] = useState("");
  return (
    <li className="space-y-2 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <span className="font-medium">{l.ownerName}</span> <Status l={l} />
          <Summary l={l} who={t("links.sharesWithYou")} />
        </span>
        {l.status === "active" && (
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => confirm(t("links.endConfirm")) && run(() => adminCall("POST", `${base}/${l.id}/end`))}>{t("links.end")}</Button>
        )}
      </div>
      {l.status === "offered" && (
        <div className="flex flex-wrap items-end gap-2">
          <select value={audience} onChange={(e) => setAudience(e.target.value as Link["audience"])} className={input} aria-label={t("links.audience")}>
            <option value="members">{t("links.aud.members")}</option>
            <option value="people">{t("links.aud.people")}</option>
            {sso && <option value="group">{t("links.aud.group")}</option>}
          </select>
          {audience === "people" && <input value={emails} onChange={(e) => setEmails(e.target.value)} placeholder={t("links.emails")} className={`${input} w-72`} />}
          {audience === "group" && <input value={group} onChange={(e) => setGroup(e.target.value)} placeholder={t("links.group")} className={`${input} w-72 font-mono text-xs`} />}
          <Button size="sm" disabled={busy} onClick={() => run(() => adminCall("POST", `${base}/${l.id}/accept`, { audience, emails: emails.split(/[\s,;]+/).filter(Boolean), group }))}>{t("links.accept")}</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => adminCall("POST", `${base}/${l.id}/decline`))}>{t("links.decline")}</Button>
        </div>
      )}
    </li>
  );
}

function Offered({ l, busy, run, base }: { l: Link; busy: boolean; run: (fn: () => Promise<unknown>) => void; base: string }) {
  const [showLog, setShowLog] = useState(false);
  const log = useQuery({ queryKey: ["link-access", l.id], queryFn: () => adminCall("GET", `${base}/${l.id}/access`) as Promise<{ at: string; email: string; method: string; path: string }[]>, enabled: showLog });
  return (
    <li className="space-y-1 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <span className="font-medium">{l.granteeName}</span> <Status l={l} />
          <Summary l={l} who={l.status === "active" ? t(`links.aud.${l.audience}`) + (l.people.length ? `: ${l.people.join(", ")}` : "") : t("links.waiting")} />
        </span>
        <span className="flex gap-1">
          {l.status === "active" && <Button size="xs" variant="outline" onClick={() => setShowLog(!showLog)}>{t("links.accessLog")}</Button>}
          {(l.status === "active" || l.status === "offered") && (
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => confirm(t("links.endConfirm")) && run(() => adminCall("POST", `${base}/${l.id}/end`))}>{t("links.end")}</Button>
          )}
        </span>
      </div>
      {showLog && (
        <ul className="max-h-48 overflow-auto rounded border text-xs">
          {(log.data ?? []).map((r, i) => (
            <li key={i} className="flex gap-2 border-b px-2 py-1 last:border-0">
              <span className="whitespace-nowrap text-muted-foreground">{fmtDateTime(r.at)}</span>
              <span>{r.email}</span>
              <span className="truncate font-mono text-muted-foreground">{r.method} {r.path}</span>
            </li>
          ))}
          {log.data && !log.data.length && <li className="px-2 py-1 text-muted-foreground">{t("links.noAccess")}</li>}
        </ul>
      )}
    </li>
  );
}

function Offer({ installed, busy, onOffer }: { installed: AppSlug[]; busy: boolean; onOffer: (b: Record<string, unknown>) => void }) {
  const [f, setF] = useState({ granteeSlug: "", apps: [] as string[], role: "viewer", includePersonal: false, purpose: "", endsAt: "" });
  return (
    <form
      className="space-y-2 rounded-lg border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (f.includePersonal && !confirm(t("links.personalConfirm"))) return;
        onOffer({ granteeSlug: f.granteeSlug, apps: f.apps, role: f.role, includePersonal: f.includePersonal, purpose: f.purpose, ...(f.endsAt ? { endsAt: new Date(`${f.endsAt}T23:59:59`).toISOString() } : {}) });
      }}
    >
      <h3 className="text-sm font-medium">{t("links.offer")}</h3>
      <div className="flex flex-wrap gap-2">
        <input required placeholder={t("links.granteeSlug")} value={f.granteeSlug} onChange={(e) => setF({ ...f, granteeSlug: e.target.value })} className={`${input} w-56`} />
        <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} className={input} aria-label={t("links.roleLabel")}>
          {(["viewer", "operator", "editor"] as const).map((r) => (
            <option key={r} value={r}>{t(`links.role.${r}`)}</option>
          ))}
        </select>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          {t("links.endsAt")}
          <input type="date" value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} className={input} />
        </label>
      </div>
      <div className="flex flex-wrap gap-2 text-sm">
        {installed.map((a) => (
          <label key={a} className="flex items-center gap-1">
            <input type="checkbox" checked={f.apps.includes(a)} onChange={() => setF({ ...f, apps: f.apps.includes(a) ? f.apps.filter((x) => x !== a) : [...f.apps, a] })} />
            {t(`apps.${a}` as never)}
          </label>
        ))}
      </div>
      <input required minLength={3} placeholder={t("links.purpose")} value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} className={`${input} w-full`} />
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" className="mt-0.5" checked={f.includePersonal} onChange={(e) => setF({ ...f, includePersonal: e.target.checked })} />
        <span>{t("links.includePersonal")}</span>
      </label>
      <Button size="sm" type="submit" disabled={busy || !f.apps.length}>{t("links.send")}</Button>
    </form>
  );
}
