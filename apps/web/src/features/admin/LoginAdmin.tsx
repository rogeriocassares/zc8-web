import { useState } from "react";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { API_URL, apiFetch } from "@/lib/api";
import { adminCall } from "@/lib/admin-api";
import { t } from "@/i18n";

// Org admin > Sign-in & keys (DECISIONS.md D61; apps/api/src/routes/admin-login.ts): the org's own
// Microsoft Entra ID / Google / OIDC sign-in, which methods stay on, and the keys the org brings
// for itself (Google Maps). Secrets go up once and never come back.

type Kind = "microsoft" | "google" | "oidc";
type Provider = {
  providerId: string;
  kind: Kind;
  issuer: string;
  domain: string;
  domainVerified: boolean;
  clientId: string;
  callbackUrl: string;
  txt: { domain: string; name: string; value: string }[];
};
type Policy = { password: boolean; requireSso: boolean; autoJoin: boolean };
type LoginData = { policy: Policy; callbackBase: string; providers: Provider[]; loginUrl: string; isPlatformAdmin: boolean; ssoPlan: boolean };
type OrgSetting = { key: string; group: string; kind: string; own: boolean; value: string | null; inherited: boolean };

const loginQuery = (org: string) =>
  queryOptions({
    queryKey: ["org-login", org],
    queryFn: async () => {
      const res = await apiFetch(`${API_URL}/api/orgs/${org}/admin/login`);
      if (!res.ok) throw new Error(`${res.status}`);
      return (await res.json()) as LoginData;
    },
  });

const keysQuery = (org: string) =>
  queryOptions({
    queryKey: ["org-keys", org],
    queryFn: async () => {
      const res = await apiFetch(`${API_URL}/api/orgs/${org}/admin/settings`);
      if (!res.ok) throw new Error(`${res.status}`);
      return (await res.json()) as { settings: OrgSetting[] };
    },
  });

const input = "rounded border bg-background px-2 py-1.5 text-sm";
const kindLabel = (k: Kind) => (k === "microsoft" ? t("signin.microsoft") : k === "google" ? t("signin.google") : t("signin.oidc"));

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="ml-1 rounded border px-1 text-[10px] text-muted-foreground hover:bg-muted"
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? t("common.copied") : t("common.copy")}
    </button>
  );
}

// A section that can't load says so (an API without these routes answers 404) instead of vanishing.
function LoadFailed({ title, error }: { title: string; error: unknown }) {
  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs">
      <h2 className="font-semibold">{title}</h2>
      <p className="mt-2 rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">
        {t("signin.loadFailed", { error: error instanceof Error ? error.message : String(error) })}
      </p>
    </section>
  );
}

export function LoginTab({ org }: { org: string }) {
  return (
    <div className="flex flex-col gap-4">
      <EmailDomainsSection org={org} />
      <SignInSection org={org} />
      <OrgKeysSection org={org} />
    </div>
  );
}

function SignInSection({ org }: { org: string }) {
  const { data, error: loadError } = useQuery(loginQuery(org));
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [draft, setPolicy] = useState<Policy | null>(null);
  const policy = draft ?? data?.policy ?? null;
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["org-login", org] }),
  });
  if (loadError) return <LoadFailed title={t("signin.title")} error={loadError} />;
  if (!data || !policy) return null;
  const base = `/api/orgs/${org}/admin/login`;

  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs">
      <h2 className="font-semibold">{t("signin.title")}</h2>
      <p className="mb-3 text-sm text-muted-foreground">{t("signin.help", { org })}</p>
      {error && <div className="mb-3 rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>}
      {/* D118: organization SSO is an Education / Enterprise feature */}
      {!data.ssoPlan && <div className="mb-3 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">{t("signin.ssoPlan")}</div>}

      <h3 className="mb-2 text-sm font-medium">{t("signin.policy")}</h3>
      <div className="mb-4 flex flex-col gap-2 text-sm">
        {(
          [
            ["password", t("signin.password"), t("signin.passwordHelp")],
            ["requireSso", t("signin.requireSso", { org }), t("signin.requireSsoHelp")],
            ["autoJoin", t("signin.autoJoin"), t("signin.autoJoinHelp")],
          ] as const
        ).map(([k, label, help]) => (
          <label key={k} className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={policy[k]} onChange={(e) => setPolicy({ ...policy, [k]: e.target.checked })} />
            <span>
              {label}
              <span className="block text-xs text-muted-foreground">{help}</span>
            </span>
          </label>
        ))}
        <div>
          <Button size="sm" disabled={run.isPending} onClick={() => run.mutate(() => adminCall("PUT", `${base}/policy`, policy))}>
            {t("signin.save")}
          </Button>
        </div>
      </div>

      <h3 className="mb-2 text-sm font-medium">{t("signin.providers")}</h3>
      {data.providers.length === 0 && <p className="mb-3 text-sm text-muted-foreground">{t("signin.none")}</p>}
      <ul className="mb-4 divide-y rounded border">
        {data.providers.map((p) => (
          <ProviderRow key={p.providerId} p={p} org={org} isPlatformAdmin={data.isPlatformAdmin} run={(fn) => run.mutate(fn)} busy={run.isPending} />
        ))}
      </ul>

      {data.ssoPlan && <AddProvider org={org} callbackBase={data.callbackBase} onAdd={(body) => run.mutate(() => adminCall("POST", `${base}/providers`, body))} busy={run.isPending} />}

      <GroupMappings org={org} />

      <p className="mt-3 text-xs text-muted-foreground">
        {t("signin.loginLink")}: <span className="font-mono">{`${window.location.origin}/login?org=${org}`}</span>
        <Copy text={`${window.location.origin}/login?org=${org}`} />
      </p>
    </section>
  );
}

function ProviderRow({ p, org, isPlatformAdmin, run, busy }: { p: Provider; org: string; isPlatformAdmin: boolean; run: (fn: () => Promise<unknown>) => void; busy: boolean }) {
  const [editing, setEditing] = useState(false);
  const [clientId, setClientId] = useState(p.clientId);
  const [secret, setSecret] = useState("");
  const [domain, setDomain] = useState(p.domain);
  const base = `/api/orgs/${org}/admin/login/providers/${p.providerId}`;
  return (
    <li className="p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">
          {kindLabel(p.kind)} <span className="font-mono text-xs text-muted-foreground">{p.providerId}</span>
          {p.domainVerified ? (
            <span className="ml-2 rounded bg-emerald-500/15 px-1.5 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">{t("signin.verified")}</span>
          ) : (
            <span className="ml-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-xs text-amber-700 dark:text-amber-300">{t("signin.unverified")}</span>
          )}
        </span>
        <span className="flex gap-1">
          {!p.domainVerified && (
            <Button size="xs" disabled={busy} onClick={() => run(() => adminCall("POST", `${base}/verify`, {}))}>
              {t("signin.verify")}
            </Button>
          )}
          {!p.domainVerified && isPlatformAdmin && (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => run(() => adminCall("POST", `${base}/verify`, { force: true }))}>
              {t("signin.force")}
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={() => setEditing((v) => !v)}>
            {t("common.edit")}
          </Button>
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => confirm(t("signin.removeConfirm", { id: p.providerId })) && run(() => adminCall("DELETE", base))}>
            {t("common.remove")}
          </Button>
        </span>
      </div>
      <div className="mt-1 text-xs text-muted-foreground">
        {p.issuer} · {p.domain} · {t("signin.clientId")}: <span className="font-mono">{p.clientId}</span>
      </div>
      <div className="mt-1 text-xs">
        {t("signin.callback")}: <span className="font-mono">{p.callbackUrl}</span>
        <Copy text={p.callbackUrl} />
      </div>
      {!p.domainVerified && (
        <div className="mt-2 rounded bg-muted/50 p-2 text-xs">
          <p className="mb-1">{t("signin.verifyHelp")}</p>
          <table className="font-mono">
            <tbody>
              {p.txt.map((r) => (
                <tr key={r.domain}>
                  <td className="pr-3 text-muted-foreground">TXT</td>
                  <td className="pr-3">
                    {r.name}
                    <Copy text={r.name} />
                  </td>
                  <td>
                    {r.value}
                    <Copy text={r.value} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <form
          className="mt-2 grid gap-2 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => adminCall("PATCH", base, { clientId, domain, ...(secret ? { clientSecret: secret } : {}) }));
            setSecret("");
            setEditing(false);
          }}
        >
          <input className={input} value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder={t("signin.clientId")} />
          <input className={input} type="password" autoComplete="new-password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={t("signin.newSecret")} />
          <input className={input} value={domain} onChange={(e) => setDomain(e.target.value)} placeholder={t("signin.domains")} />
          <div className="sm:col-span-3">
            <Button size="sm" type="submit" disabled={busy}>
              {t("common.save")}
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

function AddProvider({ org, callbackBase, onAdd, busy }: { org: string; callbackBase: string; onAdd: (body: Record<string, string>) => void; busy: boolean }) {
  const [kind, setKind] = useState<Kind>("microsoft");
  const [tenantId, setTenantId] = useState("");
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [domain, setDomain] = useState("");
  const steps = kind === "microsoft" ? t("signin.stepsMicrosoft") : kind === "google" ? t("signin.stepsGoogle") : t("signin.stepsOidc");
  return (
    <form
      className="rounded border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onAdd({ kind, clientId, clientSecret, domain, ...(kind === "microsoft" ? { tenantId } : {}), ...(kind === "oidc" ? { issuer } : {}) });
        setClientSecret("");
      }}
    >
      <h3 className="mb-2 text-sm font-medium">{t("signin.add")}</h3>
      <p className="mb-2 text-xs text-muted-foreground">{steps}</p>
      <p className="mb-3 text-xs">
        {t("signin.callback")}: <span className="font-mono">{`${callbackBase}${org}-${kind}`}</span>
        <Copy text={`${callbackBase}${org}-${kind}`} />
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs">
          {t("signin.kind")}
          <select className={input} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            <option value="microsoft">{t("signin.microsoft")}</option>
            <option value="google">{t("signin.google")}</option>
            <option value="oidc">{t("signin.oidc")}</option>
          </select>
        </label>
        {kind === "microsoft" && (
          <label className="flex flex-col gap-1 text-xs">
            {t("signin.tenantId")}
            <input required className={input} value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" />
          </label>
        )}
        {kind === "oidc" && (
          <label className="flex flex-col gap-1 text-xs">
            {t("signin.issuer")}
            <input required className={input} value={issuer} onChange={(e) => setIssuer(e.target.value)} placeholder="https://idp.example.edu" />
          </label>
        )}
        <label className="flex flex-col gap-1 text-xs">
          {t("signin.clientId")}
          <input required className={input} value={clientId} onChange={(e) => setClientId(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          {t("signin.clientSecret")}
          <input required type="password" autoComplete="new-password" className={input} value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          {t("signin.domains")}
          <input required className={input} value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.edu" />
        </label>
      </div>
      <Button className="mt-3" size="sm" type="submit" disabled={busy}>
        {t("common.add")}
      </Button>
    </form>
  );
}

function OrgKeysSection({ org }: { org: string }) {
  const { data, error: loadError } = useQuery(keysQuery(org));
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<string, string | null>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const save = useMutation({
    // A secret field typed into and emptied again means "keep"; only Clear (null) removes it.
    mutationFn: () => adminCall("PUT", `/api/orgs/${org}/admin/settings`, { values: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== "")) }),
    onMutate: () => setMsg(null),
    onSuccess: () => {
      setValues({});
      setMsg(t("orgKeys.saved"));
      void queryClient.invalidateQueries({ queryKey: ["org-keys", org] });
      void queryClient.invalidateQueries({ queryKey: ["runtime-config"] });
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : String(e)),
  });
  if (loadError) return <LoadFailed title={t("orgKeys.title")} error={loadError} />;
  if (!data) return null;
  const label = (k: string) => (k === "maps.googleApiKey" ? t("orgKeys.googleApiKey") : k === "maps.googleMapId" ? t("orgKeys.googleMapId") : k);
  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs">
      <h2 className="font-semibold">{t("orgKeys.title")}</h2>
      <p className="mb-3 text-sm text-muted-foreground">{t("orgKeys.help")}</p>
      <div className="flex flex-col gap-3">
        {data.settings.map((s) => {
          const status = s.own ? t("orgKeys.set") : s.inherited ? t("orgKeys.inherited") : t("orgKeys.unset");
          const pending = s.key in values;
          return (
            <label key={s.key} className="flex flex-col gap-1 text-sm">
              <span>
                {label(s.key)} <span className="text-xs text-muted-foreground">({status})</span>
              </span>
              <span className="flex gap-2">
                <input
                  className={`${input} flex-1`}
                  type={s.kind === "secret" ? "password" : "text"}
                  autoComplete="off"
                  placeholder={s.kind === "secret" && s.own ? t("settings.keep") : ""}
                  value={pending ? (values[s.key] ?? "") : s.kind === "secret" ? "" : (s.value ?? "")}
                  onChange={(e) => setValues({ ...values, [s.key]: e.target.value })}
                />
                {s.own && (
                  <Button type="button" size="sm" variant="ghost" onClick={() => setValues({ ...values, [s.key]: null })}>
                    {t("orgKeys.clear")}
                  </Button>
                )}
              </span>
            </label>
          );
        })}
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={save.isPending || Object.keys(values).length === 0} onClick={() => save.mutate()}>
            {t("orgKeys.save")}
          </Button>
          {msg && <span className="text-xs text-muted-foreground">{msg}</span>}
        </div>
      </div>
    </section>
  );
}

// D118: identity-provider groups -> organization / team / role, applied at every SSO sign-in. Entra sends a group's object
// id in the ID token once IT adds the groups claim (app registration > Token configuration). For an enterprise account's
// home organization, a mapping may point at any organization of the account.
type GroupMapping = { id: string; groupId: string; label: string | null; targetOrgId: string; teamId: string | null; role: "member" | "admin"; teamRole: "member" | "lead" };
type MappingData = { orgs: { id: string; slug: string; name: string }[]; teams: { id: string; name: string; organizationId: string }[]; mappings: GroupMapping[]; sso: boolean };

export function GroupMappings({ org }: { org: string }) {
  const qc = useQueryClient();
  const base = `/api/orgs/${org}/admin/login/group-mappings`;
  const q = useQuery({ queryKey: ["org-login", org, "group-mappings"], queryFn: () => adminCall("GET", base) as Promise<MappingData> });
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["org-login", org, "group-mappings"] }),
  });
  const [f, setF] = useState({ groupId: "", label: "", targetOrgId: "", teamId: "", role: "member", teamRole: "member" });
  const d = q.data;
  if (!d?.sso) return null;
  const target = f.targetOrgId || d.orgs[0]?.id || "";
  const orgName = (id: string) => d.orgs.find((o) => o.id === id)?.name ?? "…";
  const teamName = (id: string | null) => (id ? (d.teams.find((x) => x.id === id)?.name ?? "…") : null);
  return (
    <div className="mt-4 border-t pt-4">
      <h3 className="mb-1 text-sm font-medium">{t("signin.groups.title")}</h3>
      <p className="mb-2 text-xs text-muted-foreground">{t("signin.groups.help")}</p>
      {error && <p className="mb-2 rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      {d.mappings.length > 0 && (
        <ul className="mb-3 divide-y rounded border text-sm">
          {d.mappings.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span>
                <span className="font-medium">{m.label || m.groupId}</span>
                {m.label && <span className="ml-1 font-mono text-xs text-muted-foreground">{m.groupId}</span>}
                <span className="block text-xs text-muted-foreground">
                  → {orgName(m.targetOrgId)} · {t(`signin.groups.role.${m.role}`)}
                  {m.teamId && ` · ${teamName(m.teamId)} (${t(`signin.groups.teamRole.${m.teamRole}`)})`}
                </span>
              </span>
              <Button size="xs" variant="ghost" disabled={run.isPending} onClick={() => confirm(t("signin.groups.deleteConfirm")) && run.mutate(() => adminCall("DELETE", `${base}/${m.id}`))}>
                {t("common.delete")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run.mutate(async () => {
            await adminCall("POST", base, { groupId: f.groupId, label: f.label || undefined, targetOrgId: target, teamId: f.teamId || null, role: f.role, teamRole: f.teamRole });
            setF({ ...f, groupId: "", label: "" });
          });
        }}
      >
        <input required placeholder={t("signin.groups.groupId")} value={f.groupId} onChange={(e) => setF({ ...f, groupId: e.target.value })} className={`${input} w-72 font-mono text-xs`} />
        <input placeholder={t("signin.groups.label")} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} className={`${input} w-40`} />
        {d.orgs.length > 1 && (
          <select value={target} onChange={(e) => setF({ ...f, targetOrgId: e.target.value, teamId: "" })} className={input} aria-label={t("signin.groups.org")}>
            {d.orgs.map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </select>
        )}
        <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} className={input} aria-label={t("signin.groups.orgRole")}>
          <option value="member">{t("signin.groups.role.member")}</option>
          <option value="admin">{t("signin.groups.role.admin")}</option>
        </select>
        <select value={f.teamId} onChange={(e) => setF({ ...f, teamId: e.target.value })} className={input} aria-label={t("signin.groups.team")}>
          <option value="">{t("signin.groups.noTeam")}</option>
          {d.teams.filter((x) => x.organizationId === target).map((x) => (
            <option key={x.id} value={x.id}>{x.name}</option>
          ))}
        </select>
        {f.teamId && (
          <select value={f.teamRole} onChange={(e) => setF({ ...f, teamRole: e.target.value })} className={input} aria-label={t("signin.groups.teamRoleLabel")}>
            <option value="member">{t("signin.groups.teamRole.member")}</option>
            <option value="lead">{t("signin.groups.teamRole.lead")}</option>
          </select>
        )}
        <Button size="sm" type="submit" disabled={run.isPending || !target}>{t("signin.groups.add")}</Button>
      </form>
    </div>
  );
}

// D124: the organization's email domain (Education / Enterprise; set when a platform admin approved it). Approved: nobody
// else of the domain creates a workspace or an organization. Verified (DNS): its people join at sign-in, with this role.
type EmailDomain = { id: string; domain: string; joinRole: "member" | "viewer"; personalWorkspaces: boolean; verified: boolean; lastCheckError: string | null; txt: { name: string; value: string } };

function EmailDomainsSection({ org }: { org: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["org-email-domains", org], queryFn: () => adminCall("GET", `/api/orgs/${org}/admin/email-domains`) as Promise<{ domains: EmailDomain[] }> });
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onMutate: () => setError(null),
    onError: (e) => setError((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["org-email-domains", org] }),
  });
  const domains = q.data?.domains ?? [];
  if (!domains.length) return null; // Free / Pro workspaces have none
  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs">
      <h2 className="font-semibold">{t("emailDomains.title")}</h2>
      <p className="mb-3 text-sm text-muted-foreground">{t("emailDomains.help")}</p>
      {error && <p className="mb-2 rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      <ul className="flex flex-col gap-3">
        {domains.map((d) => (
          <li key={d.id} className="rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                {d.domain}{" "}
                <span className={`ml-1 rounded px-1.5 py-0.5 text-xs ${d.verified ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/15 text-amber-700 dark:text-amber-300"}`}>
                  {d.verified ? t("emailDomains.verified") : t("emailDomains.approved")}
                </span>
              </span>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                {t("emailDomains.joinRole")}
                <select
                  className={input}
                  value={d.joinRole}
                  disabled={run.isPending}
                  onChange={(e) => run.mutate(() => adminCall("PATCH", `/api/orgs/${org}/admin/email-domains/${d.id}`, { joinRole: e.target.value }))}
                >
                  <option value="member">{t("emailDomains.role.member")}</option>
                  <option value="viewer">{t("emailDomains.role.viewer")}</option>
                </select>
              </label>
            </div>
            <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={d.personalWorkspaces}
                disabled={run.isPending}
                onChange={() => run.mutate(() => adminCall("PATCH", `/api/orgs/${org}/admin/email-domains/${d.id}`, { personalWorkspaces: !d.personalWorkspaces }))}
              />
              {t("emailDomains.personalWorkspaces")}
            </label>
            {!d.verified && (
              <div className="mt-2 space-y-1">
                <p className="text-xs text-muted-foreground">{t("emailDomains.txtHelp")}</p>
                <p className="font-mono text-xs">
                  TXT {d.txt.name} <Copy text={d.txt.name} />
                </p>
                <p className="font-mono text-xs">
                  {d.txt.value} <Copy text={d.txt.value} />
                </p>
                {d.lastCheckError && <p className="text-xs text-destructive">{d.lastCheckError}</p>}
                <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate(() => adminCall("POST", `/api/orgs/${org}/admin/email-domains/${d.id}/verify`))}>
                  {t("emailDomains.verify")}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
