import { useEffect, useState } from "react";
import { CornerLocaleToggle } from "@/components/locale-toggle";
import { GoogleSignIn } from "@/components/google-sign-in";
import { TwoFactorCode } from "@/components/two-factor";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { authClient } from "@/lib/auth-client";
import { loginOptionsQuery } from "@/lib/login-options";
import { API_URL } from "@/lib/host";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

// Login (DECISIONS.md D61). Each org decides how its people sign in: on zc8.example.com/imt the page
// shows IMT's methods (e.g. Microsoft Entra ID), on zc8.io/fsaelive fsaelive's (e.g. Google), on a
// white-label domain its org's. The org comes from ?org=, else the first segment of ?redirect=,
// else the host's org. Without one: email + password, plus "sign in with your organization"
// (the email's domain finds the org's provider). New accounts come from /signup (D16).
export const Route = createFileRoute("/login")({
  // Other string parameters are kept as they are: during a site's sign-in (D120) the platform's OIDC provider sends its
  // signed authorization request here, and the auth client sends it back with the sign-in (oauthProviderClient).
  validateSearch: (search: Record<string, unknown>): { redirect?: string; org?: string; done?: 1; error?: string } & Record<string, string | number | undefined> => ({
    ...Object.fromEntries(Object.entries(search).filter(([, v]) => typeof v === "string")),
    // back from a provider that refused (e.g. D118's domain claim on "Continue with Google")
    error: typeof search.error === "string" ? search.error.slice(0, 200) : undefined,
    redirect: typeof search.redirect === "string" ? search.redirect : undefined,
    org: typeof search.org === "string" ? search.org : undefined,
    done: search.done === 1 || search.done === "1" ? 1 : undefined,
  }),
  component: LoginPage,
});

type Methods = { org: { slug: string; name: string }; password: boolean; providers: { providerId: string; kind: "microsoft" | "google" | "oidc" }[] };

const RESERVED = new Set(["login", "signup", "start", "admin", "d", "s", "lab", "w", "v", "docs", "dji", "pair", "public", "accept-invitation"]);

function orgFromRedirect(redirect?: string): string | undefined {
  if (!redirect) return undefined;
  try {
    const seg = new URL(redirect, window.location.origin).pathname.split("/").filter(Boolean)[0];
    return seg && !RESERVED.has(seg) ? seg : undefined;
  } catch {
    return undefined;
  }
}

// Where to land after signing in: the redirect if it is on this site, else the org's apps.
function landing(redirect: string | undefined, org: string | undefined, hasOrgs: boolean) {
  if (redirect) {
    try {
      const u = new URL(redirect, window.location.origin);
      if (u.origin === window.location.origin) return u.pathname + u.search + u.hash;
    } catch {
      /* fall through */
    }
  }
  if (org) return `/${org}/apps`;
  return hasOrgs ? "/" : "/start";
}

async function activate(org: string | undefined) {
  const { data: orgs } = await authClient.organization.list();
  const pick = (org && orgs?.find((o) => o.slug === org)) || orgs?.[0];
  if (pick) await authClient.organization.setActive({ organizationId: pick.id });
  return Boolean(orgs && orgs.length > 0);
}

// D120: a site's sign-in waiting at the platform (the provider's signed request is in the address).
const forSite = () => new URLSearchParams(window.location.search).has("sig");
// After a sign-in during a site's sign-in, Better Auth answers with where to go next: back to the site.
const nextUrl = (data: unknown) => (data && typeof data === "object" && "url" in data && typeof data.url === "string" ? data.url : null);

const providerName = (k: string) => (k === "microsoft" ? "Microsoft" : k === "google" ? "Google" : t("signin.oidc"));

function LoginPage() {
  const { redirect, org: orgParam, done, error: providerError } = Route.useSearch();
  const [org, setOrg] = useState<string | undefined>(orgParam ?? orgFromRedirect(redirect));
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [ssoEmail, setSsoEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [needCode, setNeedCode] = useState(false);

  // A white-label host knows its org.
  useEffect(() => {
    if (org) return;
    void fetch(`${API_URL}/api/public/hosts/${encodeURIComponent(window.location.hostname)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { org?: string } | null) => d?.org && setOrg(d.org))
      .catch(() => undefined);
  }, [org]);

  const { data: orgMethods } = useQuery({
    queryKey: ["login-methods", org],
    enabled: Boolean(org),
    queryFn: async () => {
      const r = await fetch(`${API_URL}/api/public/orgs/${encodeURIComponent(org!)}/login`);
      return r.ok ? ((await r.json()) as Methods) : null;
    },
  });
  const methods = org ? (orgMethods ?? null) : null;
  const { data: options } = useQuery(loginOptionsQuery);

  // D120, at a site: sign in through the managing platform (same account and roles as there)
  async function central() {
    setPending(true);
    setError(null);
    const back = new URL("/login", window.location.origin);
    back.searchParams.set("done", "1");
    if (redirect) back.searchParams.set("redirect", redirect);
    const { error: e } = await authClient.signIn.social({ provider: "zc8-central" as never, callbackURL: back.toString(), errorCallbackURL: new URL("/login", window.location.origin).toString() });
    if (e) {
      setError(e.message ?? t("auth.signInFailed"));
      setPending(false);
    }
  }

  // Back from the org's provider: the session exists now -- open the org and go on.
  useEffect(() => {
    if (!done) return;
    void (async () => {
      const hasOrgs = await activate(org);
      window.location.assign(landing(redirect, org, hasOrgs));
    })();
  }, [done, org, redirect]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const { data: signedIn, error: signInError } = await authClient.signIn.email({ email, password });
    // D122: this account has two-factor on -- the code comes next (afterSignIn when it's right)
    if ((signedIn as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) {
      setPending(false);
      return setNeedCode(true);
    }
    // D118 domain claim: this email's organization signs its people in itself -- go there
    if (signInError?.code === "ORGANIZATION_SIGN_IN_REQUIRED") return void sso({ email });
    if (signInError) {
      setError(signInError.message ?? t("auth.signInFailed"));
      setPending(false);
      return;
    }
    await afterSignIn(signedIn);
  }

  async function afterSignIn(signedIn: unknown) {
    const next = forSite() ? nextUrl(signedIn) : null;
    if (next) return void window.location.assign(next);
    const hasOrgs = await activate(org);
    window.location.assign(landing(redirect, org, hasOrgs));
  }

  async function sso(body: { providerId?: string; email?: string }) {
    setPending(true);
    setError(null);
    const back = new URL("/login", window.location.origin);
    back.searchParams.set("done", "1");
    if (org) back.searchParams.set("org", org);
    if (redirect) back.searchParams.set("redirect", redirect);
    try {
      // through the auth client: during a site's sign-in it carries the platform's signed request (D120)
      const { data: d, error: e } = await authClient.$fetch<{ url?: string }>("/sign-in/sso", {
        method: "POST",
        body: { ...body, callbackURL: back.toString(), errorCallbackURL: new URL(`/login${org ? `?org=${org}` : ""}`, window.location.origin).toString() },
      });
      if (e || !d?.url) throw new Error(e?.message ?? t("auth.signInFailed"));
      window.location.assign(d.url);
    } catch (err) {
      setError((err as Error).message);
      setPending(false);
    }
  }

  if (done) return <main className="flex min-h-screen items-center justify-center p-8 text-sm text-muted-foreground">{t("auth.signingIn")}</main>;

  // D122: the password was right and the account has two-factor on
  if (needCode)
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <CornerLocaleToggle />
        <div className="flex w-full max-w-sm flex-col gap-4 rounded-xl border bg-card p-6 shadow-xs">
          <h1 className="text-xl font-bold">{t("twoFactor.title")}</h1>
          <TwoFactorCode atSignIn onDone={(d) => void afterSignIn(d)} />
        </div>
      </main>
    );

  const passwordOn = !methods || methods.password || showPassword;
  const inputCls = "rounded border bg-background px-3 py-2";

  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <CornerLocaleToggle />
      <div className="flex w-full max-w-sm flex-col gap-4 rounded-xl border bg-card p-6 shadow-xs">
        <h1 className="text-xl font-bold">
          {t("auth.signIn")}
          {methods && <span className="block text-sm font-normal text-muted-foreground">{methods.org.name}</span>}
        </h1>

        {options?.central && (
          <div className="flex flex-col gap-2">
            <Button type="button" disabled={pending} onClick={() => void central()}>
              {t("auth.withProvider", { name: options.central.name })}
            </Button>
            <p className="text-center text-xs text-muted-foreground">{t("auth.siteLocalOnly")}</p>
          </div>
        )}

        {methods && methods.providers.length > 0 && (
          <div className="flex flex-col gap-2">
            {methods.providers.map((p) => (
              <Button key={p.providerId} type="button" variant="outline" disabled={pending} onClick={() => void sso({ providerId: p.providerId })}>
                {t("auth.withProvider", { name: providerName(p.kind) })}
              </Button>
            ))}
          </div>
        )}

        {/* D115: any Google account (no org needed) -- the page without an org only; an org's page shows its own providers */}
        {!methods && (
          <div className="flex flex-col gap-2">
            <GoogleSignIn redirect={redirect} onError={setError} />
          </div>
        )}

        {passwordOn && (
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            {methods && methods.providers.length > 0 && <p className="text-center text-xs text-muted-foreground">{t("auth.orContinue")}</p>}
            <label className="flex flex-col gap-1 text-sm">
              {t("auth.email")}
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} autoComplete="email" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("auth.password")}
              <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} autoComplete="current-password" />
            </label>
            <Button type="submit" disabled={pending}>
              {pending ? t("auth.signingIn") : t("auth.signIn")}
            </Button>
          </form>
        )}
        {methods && !passwordOn && (
          <button type="button" className="text-center text-xs text-muted-foreground underline" onClick={() => setShowPassword(true)}>
            {t("auth.password")}
          </button>
        )}

        {!methods && (
          <form
            className="flex flex-col gap-2 border-t pt-4"
            onSubmit={(e) => {
              e.preventDefault();
              void sso({ email: ssoEmail });
            }}
          >
            <span className="text-sm font-medium">{t("auth.ssoEmail")}</span>
            <span className="text-xs text-muted-foreground">{t("auth.ssoEmailHelp")}</span>
            <div className="flex gap-2">
              <input type="email" required value={ssoEmail} onChange={(e) => setSsoEmail(e.target.value)} className={`${inputCls} flex-1 text-sm`} autoComplete="email" />
              <Button type="submit" variant="outline" disabled={pending}>
                {t("auth.continue")}
              </Button>
            </div>
          </form>
        )}

        {error && <p className="text-sm text-destructive">{error}</p>}
        {/* D123: Google creates accounts only from /signup (with a plan) */}
        {!error && providerError === "signup_disabled" && (
          <p className="text-sm text-destructive">
            {t("auth.noAccountYet")}{" "}
            <Link to="/signup" className="underline">
              {t("auth.createAccount")}
            </Link>
          </p>
        )}
        {!error && providerError && providerError !== "signup_disabled" && <p className="text-sm text-destructive">{t("auth.providerRefused")}</p>}
        <p className="text-center text-sm text-muted-foreground">
          {t("auth.newHere")}{" "}
          <Link to="/signup" className="underline">
            {t("auth.createAccount")}
          </Link>
        </p>
      </div>
    </main>
  );
}
