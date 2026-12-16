import { useState } from "react";
import { CornerLocaleToggle } from "@/components/locale-toggle";
import { GoogleSignIn } from "@/components/google-sign-in";
import { useQuery } from "@tanstack/react-query";
import { loginOptionsQuery } from "@/lib/login-options";
import { publicPlansQuery, type PublicPlan } from "@/lib/org-requests";
import { createFileRoute, Link } from "@tanstack/react-router";
import { authClient } from "@/lib/auth-client";
import { API_URL } from "@/lib/host";
import { Button } from "@/components/ui/button";
import { fmtMoney, fmtNumber, t } from "@/i18n";

// Create an account (DECISIONS.md D16, D123). The person picks a plan: Free makes their personal workspace with the
// account; Pro (checkout) and Education/Enterprise (request) continue on /start after the email is confirmed. Email
// sign-up and Google both carry the plan. /signup?plan=pro preselects one (a pricing page links here).
export const Route = createFileRoute("/signup")({
  validateSearch: (s: Record<string, unknown>): { plan?: string } => (typeof s.plan === "string" ? { plan: s.plan.slice(0, 40) } : {}),
  component: SignupPage,
  head: () => ({ meta: [{ title: `${t("auth.createAccount")} | zc8` }] }),
});

function SignupPage() {
  const search = Route.useSearch();
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const signup = useQuery(loginOptionsQuery).data?.signup;
  const plans = useQuery(publicPlansQuery).data?.plans ?? [];
  const [picked, setPicked] = useState<string | undefined>(search.plan);
  const plan = plans.find((p) => p.code === picked) ?? plans.find((p) => p.code === "free") ?? plans[0];
  const [sent, setSent] = useState(false);
  // D124: an address of an organization's domain joins that organization (or waits for an invitation): no plan
  const [domainOrg, setDomainOrg] = useState<{ name: string; verified: boolean } | null>(null);
  const checkDomain = async (email: string) => {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return setDomainOrg(null);
    const r = await fetch(`${API_URL}/api/public/email-domain?email=${encodeURIComponent(email)}`).catch(() => null);
    setDomainOrg(r?.ok ? (((await r.json()) as { org: { name: string; verified: boolean } | null }).org ?? null) : null);
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const { error: err } = await authClient.signUp.email({
      name: form.name,
      email: form.email,
      password: form.password,
      callbackURL: `${window.location.origin}/start`,
      ...(plan && !domainOrg ? { signupPlan: plan.code } : {}),
    } as Parameters<typeof authClient.signUp.email>[0]);
    setPending(false);
    if (err) return setError(err.message ?? t("auth.signUpFailed"));
    setSent(true);
  }

  const input = "rounded border bg-background px-3 py-2";
  return (
    <main className="flex min-h-screen items-center justify-center p-4 sm:p-8">
      <CornerLocaleToggle />
      {sent ? (
        <div className="flex w-full max-w-sm flex-col gap-3 rounded-xl border bg-card p-6 shadow-xs">
          <h1 className="text-xl font-bold">{t("auth.confirmEmail")}</h1>
          <p className="text-sm text-muted-foreground">
            {t("auth.linkSentTo")} <strong>{form.email}</strong>. {plan && plan.kind !== "free" ? t("signupPlan.afterConfirmPlan", { plan: plan.name }) : t("auth.afterConfirmSignup")}
          </p>
        </div>
      ) : (
        <div className="flex w-full max-w-3xl flex-col gap-4">
          <h1 className="text-center text-xl font-bold">{t("auth.createAccount")}</h1>
          {/* D120: an installation may take accounts by invitation only (or for its listed domains) */}
          {signup === "closed" && <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">{t("auth.signupClosed")}</p>}
          {signup === "domains" && <p className="text-center text-xs text-muted-foreground">{t("auth.signupDomains")}</p>}

          {domainOrg && (
            <p className="mx-auto w-full max-w-sm rounded-lg border border-sky-500/40 bg-sky-500/10 p-3 text-sm">
              {t(domainOrg.verified ? "emailDomains.signupJoins" : "emailDomains.signupWaits", { org: domainOrg.name })}
            </p>
          )}
          {plans.length > 1 && !domainOrg && (
            <fieldset className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <legend className="sr-only">{t("signupPlan.choose")}</legend>
              {plans.map((p) => (
                <PlanCard key={p.code} plan={p} selected={p.code === plan?.code} onPick={() => setPicked(p.code)} />
              ))}
            </fieldset>
          )}

          <form onSubmit={handleSubmit} className="mx-auto flex w-full max-w-sm flex-col gap-4 rounded-xl border bg-card p-6 shadow-xs">
            {plan && !domainOrg && <p className="text-sm text-muted-foreground">{t(`signupPlan.next.${plan.kind}`, { plan: plan.name })}</p>}
            {/* D115/D123: one click, no password or confirmation email -- Google already verified the address; carries the plan */}
            <GoogleSignIn onError={setError} signupPlan={plan?.code ?? "free"} />
            <label className="flex flex-col gap-1 text-sm">
              {t("auth.name")}
              <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={input} autoComplete="name" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("auth.email")}
              <input
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                onBlur={(e) => void checkDomain(e.target.value)}
                className={input}
                autoComplete="email"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("auth.password")}
              <input
                type="password"
                required
                minLength={8}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                className={input}
                autoComplete="new-password"
              />
            </label>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={pending}>
              {pending ? t("auth.creating") : t("auth.createAccount")}
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              {t("auth.haveAccount")}{" "}
              <Link to="/login" search={{ redirect: undefined }} className="underline">
                {t("auth.signIn")}
              </Link>
            </p>
          </form>
        </div>
      )}
    </main>
  );
}

const limit = (n: number) => (n < 0 ? t("signupPlan.unlimited") : fmtNumber(n));

function PlanCard({ plan, selected, onPick }: { plan: PublicPlan; selected: boolean; onPick: () => void }) {
  const price =
    plan.kind === "free" ? t("signupPlan.free") : plan.priceMonthlyCents ? t("signupPlan.perMonth", { price: fmtMoney(plan.priceMonthlyCents / 100, "BRL") }) : t("signupPlan.contact");
  return (
    <label
      className={`flex cursor-pointer flex-col gap-1 rounded-xl border bg-card p-4 text-sm shadow-xs transition-colors ${selected ? "border-primary ring-2 ring-primary/30" : "hover:border-foreground/30"}`}
    >
      <input type="radio" name="plan" className="sr-only" checked={selected} onChange={onPick} />
      <span className="flex items-center justify-between gap-2">
        <span className="font-semibold">{plan.name}</span>
        {plan.kind === "request" && <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{t("signupPlan.request")}</span>}
      </span>
      <span className="text-base font-medium">{price}</span>
      <span className="text-xs text-muted-foreground">{t("signupPlan.devices", { n: limit(plan.maxDevices) })}</span>
      <span className="text-xs text-muted-foreground">{t("signupPlan.members", { n: limit(plan.maxMembers) })}</span>
      {plan.sso && <span className="text-xs text-muted-foreground">{t("signupPlan.sso")}</span>}
    </label>
  );
}
