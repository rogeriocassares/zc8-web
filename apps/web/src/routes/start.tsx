import { useEffect, useState } from "react";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { Header } from "@/components/Header";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { meContextQuery } from "@/lib/me-context";
import {
  SEGMENTS,
  cancelOrgRequest,
  checkSlug,
  createCheckoutOrg,
  createMyWorkspace,
  createOrgRequest,
  dismissOnboarding,
  myOrgRequestsQuery,
  onboardingQuery,
  segmentLabel,
  type PublicPlan,
  type Segment,
} from "@/lib/org-requests";
import { fmtDate, t } from "@/i18n";

// A signed-in user's starting point (DECISIONS.md D16): their organizations, and -- for anyone,
// typically right after sign-up -- a request for a new one, approved by a platform admin.
export const Route = createFileRoute("/start")({
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient.ensureQueryData(meContextQuery);
    if (!me) throw redirect({ to: "/login", search: { redirect: location.href } });
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(myOrgRequestsQuery),
  component: StartPage,
  head: () => ({ meta: [{ title: `${t("start.title")} | zc8` }] }),
});

const STATUS: Record<string, [string, string]> = {
  pending: [t("orgRequests.status.pending"), "bg-amber-500/15 text-amber-700 dark:text-amber-300"],
  approved: [t("orgRequests.status.approved"), "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"],
  rejected: [t("orgRequests.status.rejected"), "bg-destructive/10 text-destructive"],
  cancelled: [t("orgRequests.status.cancelled"), "bg-muted text-muted-foreground"],
};

function StartPage() {
  const { data: me } = useSuspenseQuery(meContextQuery);
  const { data } = useSuspenseQuery(myOrgRequestsQuery);
  const queryClient = useQueryClient();
  const pending = data.requests.find((r) => r.status === "pending");
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: myOrgRequestsQuery.queryKey });
    queryClient.invalidateQueries({ queryKey: meContextQuery.queryKey });
  };
  const cancel = useMutation({ mutationFn: cancelOrgRequest, onSettled: refresh });
  // D123: the plan picked at sign-up, still to act on; "Create my workspace" for whoever has none
  const ob = useQuery(onboardingQuery).data;
  const refreshAll = () => {
    refresh();
    void queryClient.invalidateQueries({ queryKey: onboardingQuery.queryKey });
  };

  return (
    <AppShell>
      <Header />
      <main className="mx-auto flex max-w-2xl flex-col gap-6 p-6 md:p-8">
        <h1 className="text-2xl font-bold">{me?.user.name ? t("start.helloName", { name: me.user.name }) : t("start.hello")}</h1>

        {!data.emailVerified && <VerifyNotice email={me?.user.email ?? ""} />}

        {me && me.orgs.length > 0 && (
          <section className="rounded-xl border bg-card p-4 shadow-xs">
            <h2 className="mb-2 font-semibold">{t("start.yourOrgs")}</h2>
            <ul className="flex flex-col gap-2">
              {me.orgs.map((o) => (
                <li key={o.slug}>
                  <Link to="/$org" params={{ org: o.slug }} className="block rounded border p-3 hover:bg-muted">
                    <span className="font-medium">{o.name}</span>{" "}
                    {o.kind && <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{t(`signupPlan.kind.${o.kind}`)}</span>}{" "}
                    <span className="text-xs text-muted-foreground">/{o.slug} · {o.role}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {data.requests.length > 0 && (
          <section className="rounded-xl border bg-card p-4 shadow-xs">
            <h2 className="mb-2 font-semibold">{t("start.yourRequests")}</h2>
            <ul className="divide-y text-sm">
              {data.requests.map((r) => (
                <li key={r.id} className="flex items-start justify-between gap-3 py-2">
                  <span>
                    <span className="font-medium">{r.name}</span>{" "}
                    <span className="text-xs text-muted-foreground">/{r.slug} · {segmentLabel(r.segment)} · {fmtDate(r.createdAt)}</span>
                    {r.decisionNote && <span className="block text-xs text-muted-foreground">“{r.decisionNote}”</span>}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS[r.status]![1]}`}>{STATUS[r.status]![0]}</span>
                    {r.status === "approved" && r.orgSlug && (
                      <Link to="/$org" params={{ org: r.orgSlug }} className="text-xs underline">{t("common.open")}</Link>
                    )}
                    {r.status === "pending" && (
                      <Button size="xs" variant="ghost" disabled={cancel.isPending} onClick={() => confirm(t("start.cancelConfirm")) && cancel.mutate(r.id)}>
                        {t("common.cancel")}
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* D124: an address of an organization's domain belongs there: no workspace, no request */}
        {ob?.domainOrg && (
          <p className="rounded-lg border border-sky-500/40 bg-sky-500/10 p-4 text-sm">
            {t(ob.domainOrg.verified ? "emailDomains.startJoined" : "emailDomains.startWaits", { org: ob.domainOrg.name })}
          </p>
        )}
        {data.emailVerified && ob?.plan?.kind === "checkout" && <CheckoutOrgForm plan={ob.plan} onDismiss={refreshAll} />}
        {data.emailVerified && ob?.canCreateWorkspace && <WorkspaceCard onDone={refreshAll} />}
        {data.emailVerified && !pending && !ob?.domainOrg && ob?.plan?.kind !== "checkout" && <RequestForm plan={ob?.plan?.kind === "request" ? ob.plan : undefined} onDone={refreshAll} />}
        {pending && (
          <p className="text-sm text-muted-foreground">
            {t("start.underReview")}
          </p>
        )}
      </main>
    </AppShell>
  );
}

function VerifyNotice({ email }: { email: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  return (
    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
      <p className="font-medium">{t("auth.confirmEmail")}</p>
      <p className="text-muted-foreground">{t("start.confirmToRequest", { email })}</p>
      <Button
        size="sm"
        variant="outline"
        className="mt-2"
        disabled={state === "sending" || state === "sent"}
        onClick={async () => {
          setState("sending");
          const { error } = await authClient.sendVerificationEmail({ email, callbackURL: `${window.location.origin}/start` });
          setState(error ? "error" : "sent");
        }}
      >
        {state === "sent" ? t("auth.linkResent") : state === "error" ? t("auth.resendFailed") : t("auth.resendLink")}
      </Button>
    </div>
  );
}

// D123: "Create my workspace" -- the personal Free organization, for someone who joined without one.
function WorkspaceCard({ onDone }: { onDone: () => void }) {
  const make = useMutation({ mutationFn: createMyWorkspace, onSuccess: (r) => window.location.assign(`/${r.slug}`), onSettled: onDone });
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4 shadow-xs">
      <div>
        <h2 className="font-semibold">{t("signupPlan.workspaceTitle")}</h2>
        <p className="text-sm text-muted-foreground">{t("signupPlan.workspaceHelp")}</p>
        {make.error && <p className="text-sm text-destructive">{(make.error as Error).message}</p>}
      </div>
      <Button size="sm" disabled={make.isPending} onClick={() => make.mutate()}>
        {t("signupPlan.workspaceCreate")}
      </Button>
    </section>
  );
}

// D123: a checkout plan picked at sign-up -- name the organization; it is made on Free and its Plan tab opens to pay.
function CheckoutOrgForm({ plan, onDismiss }: { plan: PublicPlan; onDismiss: () => void }) {
  const [form, setForm] = useState({ name: "", slug: "" });
  const make = useMutation({
    mutationFn: () => createCheckoutOrg({ name: form.name, ...(form.slug ? { slug: form.slug } : {}) }),
    onSuccess: (r) => window.location.assign(`/${r.slug}/admin?tab=plan`),
  });
  const notNow = useMutation({ mutationFn: dismissOnboarding, onSettled: onDismiss });
  const input = "rounded border bg-background px-3 py-2 text-sm";
  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs">
      <h2 className="font-semibold">{t("signupPlan.checkoutTitle", { plan: plan.name })}</h2>
      <p className="mb-3 text-sm text-muted-foreground">{t("signupPlan.checkoutHelp", { plan: plan.name })}</p>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          make.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t("start.orgName")}
          <input required minLength={2} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={input} placeholder={t("start.orgNamePlaceholder")} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("start.address")}
          <span className="flex items-center gap-1">
            <span className="text-muted-foreground">zc8.io/</span>
            <input value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} className={`${input} flex-1`} placeholder={t("start.slugFromName")} />
          </span>
        </label>
        {make.error && <p className="text-sm text-destructive">{(make.error as Error).message}</p>}
        <div className="flex gap-2">
          <Button type="submit" disabled={make.isPending}>
            {t("signupPlan.checkoutCreate")}
          </Button>
          <Button type="button" variant="ghost" disabled={notNow.isPending} onClick={() => notNow.mutate()}>
            {t("signupPlan.notNow")}
          </Button>
        </div>
      </form>
    </section>
  );
}

function RequestForm({ onDone, plan }: { onDone: () => void; plan?: PublicPlan }) {
  const [form, setForm] = useState<{ name: string; slug: string; segment: Segment; message: string }>({
    name: "",
    slug: "",
    segment: "university",
    message: "",
  });
  const [error, setError] = useState<string | null>(null);
  const wanted = form.slug || form.name;
  const [debounced, setDebounced] = useState(wanted);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(wanted), 300);
    return () => clearTimeout(t);
  }, [wanted]);
  const slug = useQuery({
    queryKey: ["org-slug", debounced],
    queryFn: () => checkSlug(debounced),
    enabled: debounced.trim().length >= 2,
  });
  const submit = useMutation({
    mutationFn: () =>
      createOrgRequest({
        name: form.name,
        segment: form.segment,
        ...(form.slug ? { slug: form.slug } : {}),
        ...(form.message ? { message: form.message } : {}),
        ...(plan ? { plan: plan.code } : {}),
      }),
    onMutate: () => setError(null),
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
    onSuccess: onDone,
  });
  const input = "rounded border bg-background px-3 py-2 text-sm";

  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs">
      <h2 className="font-semibold">
        {plan ? t(plan.code === "education" || plan.code === "enterprise" ? "signupPlan.requestTitle" : "signupPlan.requestTitleWorkspace", { plan: plan.name }) : t("start.requestOrg")}
      </h2>
      {plan && (plan.code === "education" || plan.code === "enterprise") && <p className="text-sm text-muted-foreground">{t("emailDomains.requestClaims")}</p>}
      <p className="mb-3 text-sm text-muted-foreground">
        {t("start.requestOrgHelp")}
      </p>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t("start.orgName")}
          <input required minLength={2} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={input} placeholder={t("start.orgNamePlaceholder")} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("start.address")}
          <span className="flex items-center gap-1">
            <span className="text-muted-foreground">zc8.io/</span>
            <input value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} className={`${input} flex-1`} placeholder={slug.data?.slug ?? t("start.slugFromName")} />
          </span>
          {slug.data && (
            <span className={`text-xs ${slug.data.available ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}>
              zc8.io/{slug.data.slug} — {slug.data.available ? t("start.available") : slug.data.reason}
            </span>
          )}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("start.type")}
          <select value={form.segment} onChange={(e) => setForm({ ...form, segment: e.target.value as Segment })} className={input}>
            {SEGMENTS.map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("start.useCase")}
          <textarea rows={3} maxLength={2000} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} className={input} />
        </label>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Button type="submit" disabled={submit.isPending || slug.data?.available === false}>
          {submit.isPending ? t("common.sending") : t("start.submit")}
        </Button>
      </form>
    </section>
  );
}
