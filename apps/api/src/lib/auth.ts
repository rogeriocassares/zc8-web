// Real better-auth (1.7.29), not a hand-rolled JWT -- see apps/docs/src/content/docs/engineering/nats-changes.md and this
// session's own notes on github.com/rogeriocassares/zc8: that repo's "Better Auth integration"
// is actually its own hand-rolled HS256 JWT + unsalted-SHA-256 passwords, not the npm package.
// Using the real library gets a battle-tested session/cookie model and scrypt password hashing
// for free, and the organization plugin's own org/member/team/teamMember/invitation tables
// replace the need for anything bespoke there.
//
// `trustedOrigins`/`baseURL` matter because the browser (apps/web, a different origin in dev)
// talks to this via fetch with credentials -- Better Auth's own CSRF/cookie rules are origin-
// aware. `advanced.database.generateId: false` keeps using the library's own default ID
// generator rather than overriding it; src/db/auth/schema.ts has no DB-side id default,
// matching that choice.
import { createAccessControl } from "better-auth/plugins/access";
import { adminAc, defaultStatements, memberAc, ownerAc } from "better-auth/plugins/organization/access";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin, genericOAuth, jwt, organization, twoFactor } from "better-auth/plugins";
import { APIError, createAuthMiddleware, getOAuthState, getSessionFromCtx } from "better-auth/api";
import { clearSignupPlan, validSignupPlan } from "../login/onboarding";
import { claimOf, joinByDomain } from "../login/email-domains";
import { BLOCKED_MESSAGE, isBlocked } from "../login/org-access";
import { adminRefusal, noteAdminChange, secondFactorProved, stepUpFailed, stepUpLocked } from "../access/platform-admin";
import { sso } from "@better-auth/sso";
import { oauthProvider } from "@better-auth/oauth-provider";
import { CENTRAL_PROVIDER_ID, insecureSiteRedirectOk, managingClients, siteRoleClaim, siteRoleClaimForClient } from "../sites/sign-in";
import { centralSignIn, noteCentralClaims, onSiteSession } from "../sites/central-login";
import { autoJoin } from "../login/policy";
import { applyGroupMappings } from "../login/groups";
import { enforceDomainClaim } from "../login/claim";
import { enforceSignup } from "../login/signup";
import { createPersonalWorkspace } from "../login/workspace";
import { setting } from "../settings/store";
import { ssoOrigins } from "../login/origins";
import { and, count, eq } from "drizzle-orm";
import { asHookLimit, getOrgLimits, syncPlanApps } from "../billing/limits";
import { plans, subscription } from "../db/billing/schema";
import { stripeBillingPlugin } from "../billing/providers/stripe";
import { projects } from "../db/projects/schema";
import { RESERVED_TEAM_SLUGS } from "@zc8/types";
import { sendMail } from "./mail";
import { slugify } from "./slug";
import { ownerDb as db } from "../db/client";
import { trustedOrigins } from "../domains/origins";
import * as authSchema from "../db/auth/schema";
import { appUrl, secureCookies, webUrl } from "./public-url";

// null unless STRIPE_* keys are set.
const stripePlugin = stripeBillingPlugin();

// D118: the org roles -- Better Auth's three, plus "billing" and "viewer" with no Better Auth permissions of their own.
const orgAc = createAccessControl(defaultStatements);
const orgRoles = {
  owner: orgAc.newRole(ownerAc.statements),
  admin: orgAc.newRole(adminAc.statements),
  member: orgAc.newRole(memberAc.statements),
  billing: orgAc.newRole({}),
  viewer: orgAc.newRole({}),
  // D124: an Enterprise organization's customer -- only the apps opened to customers, not a member seat
  customer: orgAc.newRole({}),
};

// D115: the platform's own Google OAuth client, when both settings are there.
export function platformGoogle(): { clientId: string; clientSecret: string } | null {
  const clientId = setting("auth.googleClientId")?.trim();
  const clientSecret = setting("auth.googleClientSecret")?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

// D120: on a site, sign-in through the managing platform (settings written by the platform's configuration).
const central = centralSignIn();
// What the login page offers: the provider Better Auth loaded at start (a later change waits for the restart).
export const centralLoaded = () => (central ? { name: central.name } : null);

// D122: where a second factor is proved (sign-in through 2FA, enrollment, a step-up on a signed-in session).
const SECOND_FACTOR_PATHS = new Set(["/two-factor/verify-totp", "/two-factor/verify-backup-code"]);
// Better Auth's own platform-admin actions that also need a code from the last few minutes.
const FRESH_ADMIN_PATHS = new Set(["/admin/set-role", "/admin/create-user", "/admin/remove-user", "/admin/set-user-password", "/admin/update-user"]);
const clientIp = (h: Headers | undefined) => h?.get("x-forwarded-for")?.split(",")[0]?.trim() || h?.get("x-real-ip") || null;

// D120: membership changes reach the org's sites with their next configuration (dynamic import: no cycle).
const pushOrgSites = (orgId: string) =>
  void import("../sites/agent").then((m) => m.pushOrgSites(orgId)).catch((e) => console.warn("[sites] push people:", (e as Error).message));

export const auth = betterAuth({
  // The real address this API is reachable at -- NOT the same thing as the NATS JWT issuer
  // claim apps/api/src/routes/nats.ts signs (that one has to match services/nats-auth's
  // hardcoded stub issuer, "https://app.zc8.test", a separate env var: NATS_JWT_ISSUER).
  // Conflating the two under one APP_URL was an earlier mistake in this same build: Better
  // Auth derives its https-vs-http "is this production" cookie heuristic from baseURL's own
  // protocol, so pointing it at a fake https:// address broke local http://localhost cookies
  // (Secure-flagged cookies are silently dropped by the browser over plain http).
  baseURL: appUrl(),
  // D61: stored (encrypted) in settings.platform, generated on the first start; BETTER_AUTH_SECRET
  // is only the fallback for installs that still set it.
  secret: setting("auth.secret"),
  // WEB_ORIGIN plus verified white-label hosts (src/domains/origins.ts, DECISIONS.md D17).
  // ...plus the origins of the orgs' own sign-in providers (their discovery, token and key
  // endpoints are fetched by the SSO plugin, which only fetches trusted origins).
  trustedOrigins: async (request) => [...(await trustedOrigins(request)), ...(await ssoOrigins())],
  database: drizzleAdapter(db, {
    provider: "pg",
    // billing.subscription is the Stripe plugin's "subscription" model (dormant until enabled).
    schema: { ...authSchema, subscription },
    schemaName: "auth",
  }),
  emailAndPassword: {
    enabled: true,
  },
  // D120: the jwt plugin's own /token would hand any session a JWT -- the OIDC provider issues tokens instead.
  // D122: no impersonation -- a platform admin sees an org through its own gates, never as someone else.
  disabledPaths: ["/token", "/admin/impersonate-user", "/admin/stop-impersonating"],
  // D115: the platform's "Continue with Google" -- any Google account signs in or creates its zc8 account (email verified
  // by Google). It grants nothing: orgs come from invitations or an approved request (D16), and an org that requires its
  // own SSO still counts a membership only through its provider (src/login/policy.ts). Read at start (restart on change).
  // D123: only /signup creates an account with Google (requestSignUp, with the chosen plan); an unknown Google account on
  // /login comes back with error=signup_disabled and is sent to /signup.
  socialProviders: platformGoogle() ? { google: { ...platformGoogle()!, prompt: "select_account", disableImplicitSignUp: true } } : undefined,
  // D118 domain claim: an account of a domain an org claims (verified + SSO required) signs in only through that org's
  // provider -- checked where every sign-in ends (src/login/claim.ts).
  databaseHooks: {
    // D120: auth.signup (open / domains / closed) -- src/login/signup.ts
    user: {
      create: {
        before: async (u, ctx) => {
          await enforceSignup(u.email, ctx?.path);
          // D123: the plan picked on /signup -- a form field (email) or the OAuth state (Google); anything else: none
          const state = ctx?.path?.startsWith("/callback") ? ((await getOAuthState().catch(() => null)) as { plan?: unknown } | null) : null;
          // D124: an address of an organization's domain picks no plan (it joins that organization, or waits for an invitation)
          const signupPlan = (await claimOf(u.email)) ? null : await validSignupPlan((u as { signupPlan?: unknown }).signupPlan ?? state?.plan);
          return { data: { ...u, signupPlan } };
        },
        // D118/D123: a personal workspace for whoever picked Free at sign-up (src/login/workspace.ts); never fails the
        // sign-up. People joining an existing org get none (/start offers one).
        after: async (u) => {
          if ((u as { signupPlan?: string | null }).signupPlan !== "free") return;
          await createPersonalWorkspace(u)
            .then((made) => (made ? clearSignupPlan(u.id) : undefined))
            .catch((e) => console.warn("[signup] personal workspace:", (e as Error).message));
        },
      },
    },
    session: {
      create: {
        before: async (session, ctx) => {
          await enforceDomainClaim(session.userId, ctx?.path, (ctx?.params as { providerId?: string } | undefined)?.providerId);
          // D120, at a site: platform sign-ins need a role in the site's org; any other sign-in is break-glass (reported)
          await onSiteSession(session.userId, ctx?.path, (ctx?.params as { id?: string } | undefined)?.id, (session as { ipAddress?: string | null }).ipAddress ?? null);
          // D122: a session made by a 2FA sign-in (or by turning 2FA on) has just proved the second factor
          if (ctx?.path && SECOND_FACTOR_PATHS.has(ctx.path)) return { data: { ...session, secondFactorAt: new Date() } };
        },
        // D124: a confirmed address of a DNS-verified organization domain joins that organization (once)
        after: async (session) => {
          await joinByDomain(session.userId).catch((e) => console.warn("[domains] join:", (e as Error).message));
        },
      },
    },
  },
  // Google proves the address: signing in with Google links to an existing zc8 account of the same email.
  // D120: at a site, the platform proves it too (the person's account came from it, same id).
  account: { accountLinking: { enabled: true, trustedProviders: central ? ["google", CENTRAL_PROVIDER_ID] : ["google"] } },
  // Better Auth refuses to accept/reject an invitation from an unverified email (otherwise anyone
  // could sign up with an invitee's address and take the invite) -- so sign-up sends a
  // verification link. The client passes callbackURL (apps/web's accept-invitation page), and
  // verifying signs the user in. Logged instead of mailed without SMTP (src/lib/mail.ts).
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      await sendMail(user.email, "Confirme seu email no zc8", `Olá ${user.name},\n\nConfirme seu email para continuar: ${url}`);
    },
  },
  // D123: the plan picked at sign-up (validated in user.create.before)
  user: { additionalFields: { signupPlan: { type: "string", required: false, input: true } } },
  session: {
    // activeOrganizationId/activeTeamId (src/db/auth/schema.ts's session table) are plugin
    // fields on the session itself, not derived -- the organization plugin's own
    // setActiveOrganization endpoint writes them.
    expiresIn: 60 * 60 * 24 * 7, // 7 days
    // D122: when this session last proved a second factor (src/access/platform-admin.ts)
    additionalFields: { secondFactorAt: { type: "date", required: false, input: false } },
  },
  // D122: the platform admin's powers need a recent second factor -- Better Auth's own admin endpoints and org creation
  // too (zc8's routes check it in src/access/platform-admin.ts). Step-up codes on a signed-in session get the same lock
  // as Better Auth's sign-in check.
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path.startsWith("/admin/") || ctx.path === "/organization/create") {
        const s = await getSessionFromCtx(ctx);
        if ((s?.user as { role?: string } | undefined)?.role !== "admin") return; // the plugin refuses everyone else itself
        const r = adminRefusal(s as never, FRESH_ADMIN_PATHS.has(ctx.path));
        if (r) throw new APIError("FORBIDDEN", { message: r.body.error, code: r.body.code });
        return;
      }
      if (SECOND_FACTOR_PATHS.has(ctx.path)) {
        const s = await getSessionFromCtx(ctx);
        if (s && (await stepUpLocked(s.user.id))) throw new APIError("TOO_MANY_REQUESTS", { message: "too many wrong codes, try again in 15 minutes", code: "ACCOUNT_TEMPORARILY_LOCKED" });
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      const failed = ctx.context.returned instanceof Error;
      if (SECOND_FACTOR_PATHS.has(ctx.path)) {
        const existing = await getSessionFromCtx(ctx).catch(() => null);
        if (failed) {
          if (existing) await stepUpFailed(existing.user.id);
          return;
        }
        const made = ctx.context.newSession;
        const token = made?.session.token ?? existing?.session.token;
        const userId = made?.user.id ?? existing?.user.id;
        if (token && userId) await secondFactorProved(token, userId, ctx.headers?.get("user-agent") ?? null, clientIp(ctx.headers));
        return;
      }
      if (failed) return;
      if (ctx.path === "/two-factor/disable") {
        const s = await getSessionFromCtx(ctx).catch(() => null);
        if (s) await noteAdminChange(s.user.id, "desligou a autenticação em dois fatores");
      } else if (ctx.path === "/admin/set-role" && (ctx.body as { role?: unknown } | undefined)?.role) {
        const b = ctx.body as { userId: string; role: string | string[] };
        if ([b.role].flat().includes("admin")) await noteAdminChange(b.userId, "recebeu o papel de administrador da plataforma");
      }
    }),
  },
  advanced: {
    // Explicit, not left to Better Auth's own baseURL-protocol inference -- AUTH_SECURE_COOKIES
    // defaults to "true" (safe default for prod); local compose/dev sets it to "false" since
    // the browser refuses to store/send a Secure-flagged cookie over plain http://localhost.
    useSecureCookies: secureCookies(),
    // Platform identity rule: every id is a UUIDv7 (src/db/auth/schema.ts; apps/docs/src/content/docs/engineering/nats-design.md
    // uses org/team ids as 32-hex subject tokens). The columns are uuid, so this must be one.
    database: {
      generateId: () => Bun.randomUUIDv7(),
    },
  },
  plugins: [
    // Platform super-admin = user.role "admin" (Better Auth's admin-plugin convention; zc8 called
    // it "superAdmin"). Distinct from an *org* admin, which is member.role "admin".
    admin({ defaultRole: "user", adminRoles: ["admin"] }),
    // D122: two-factor authentication (authenticator app + backup codes) for anyone; required for the platform admin's
    // powers. Accounts without a password (Google only) turn it on without one; trusted devices skip the code at
    // sign-in but never count as a proved second factor.
    twoFactor({ issuer: "zc8", allowPasswordless: true }),
    organization({
      // D118: two more org roles -- "billing" (plan, usage, invoices; no apps) and "viewer" (every installed app, read-only).
      // No Better Auth permissions of their own: zc8 decides what they do (src/access/apps.ts, guard.ts, org-admin.ts).
      ac: orgAc,
      roles: orgRoles,
      // Creating a tenant is platform policy, not a plan feature: platform admins only. Self-service
      // goes through an approved request (src/routes/org-requests.ts, DECISIONS.md D16), so it can't
      // be skipped by calling this plugin's create endpoint directly.
      allowUserToCreateOrganization: (user) => user.role === "admin",
      // Tenant limits come from the org's plan (src/db/billing, src/billing/limits.ts).
      // D124: customers have their own limit (src/routes/customers.ts): they don't take member seats
      membershipLimit: async (_user, org) => {
        const max = (await getOrgLimits(org.id)).maxMembers;
        if (max < 0) return asHookLimit(max);
        const [{ n }] = await db.select({ n: count() }).from(authSchema.member).where(and(eq(authSchema.member.organizationId, org.id), eq(authSchema.member.role, "customer")));
        return max + Number(n);
      },
      // The link lands on apps/web's /accept-invitation/$id (sign in or create an account, then
      // accept). Logged instead of mailed when no SMTP is configured (src/lib/mail.ts).
      sendInvitationEmail: async ({ id, email, organization: org, inviter }) => {
        const link = `${webUrl()}/accept-invitation/${id}`;
        await sendMail(
          email,
          `Convite para ${org.name} no zc8`,
          `${inviter.user.name} convidou você para a organização ${org.name}.\n\nAceite em: ${link}`,
        );
      },
      organizationHooks: {
        // D124 step 6: an organization's blocked people are never invited nor added (invitation accepted, addMember)
        beforeCreateInvitation: async ({ invitation: inv, organization: org }) => {
          if (await isBlocked(org.id, { email: inv.email })) throw new APIError("FORBIDDEN", { message: BLOCKED_MESSAGE, code: "BLOCKED_FROM_ORGANIZATION" });
        },
        beforeAddMember: async ({ user: u, organization: org }) => {
          if (await isBlocked(org.id, { userId: u.id, email: u.email })) throw new APIError("FORBIDDEN", { message: BLOCKED_MESSAGE, code: "BLOCKED_FROM_ORGANIZATION" });
        },
        afterAddMember: async ({ organization: org }) => pushOrgSites(org.id),
        afterRemoveMember: async ({ organization: org }) => pushOrgSites(org.id),
        afterUpdateMemberRole: async ({ organization: org }) => pushOrgSites(org.id),
        afterAcceptInvitation: async ({ organization: org }) => pushOrgSites(org.id),
        // Every new tenant starts on the free plan with that plan's apps installed. Platform
        // admins change the plan afterwards (/api/platform/orgs/:id/plan).
        afterCreateOrganization: async ({ organization: org }) => {
          const [existing] = await db.select().from(subscription).where(eq(subscription.referenceId, org.id)).limit(1);
          if (!existing) {
            const [free] = await db.select().from(plans).where(eq(plans.code, "free"));
            if (free) await db.insert(subscription).values({ plan: "free", referenceId: org.id, status: "active", periodStart: new Date() });
          }
          await syncPlanApps(org.id);
        },
        // A Better Auth team always gets its projects companion row (URL slug + display name),
        // so teams created from the admin console route immediately. Slug collisions within the
        // org get a numeric suffix.
        afterCreateTeam: async ({ team, organization: org }) => {
          // A reserved segment (app/console route at the same URL level) gets a "-team" suffix.
          const base = RESERVED_TEAM_SLUGS.has(slugify(team.name)) ? `${slugify(team.name)}-team` : slugify(team.name);
          let slug = base;
          for (let i = 2; ; i++) {
            const [taken] = await db
              .select({ id: projects.id })
              .from(projects)
              .where(and(eq(projects.organizationId, org.id), eq(projects.slug, slug)))
              .limit(1);
            if (!taken) break;
            slug = `${base}-${i}`;
          }
          await db
            .insert(projects)
            .values({ id: team.id, organizationId: org.id, slug, displayName: { pt: team.name, en: team.name } })
            .onConflictDoNothing();
        },
      },
      // defaultTeam.enabled defaults to true -- the org plugin auto-creates a team named
      // after the organization itself on createOrganization, which isn't wanted here: the
      // explicit scripts/seed-auth.ts createTeam("racing") call is the only team meant
      // to exist. Found by inspecting the actual rows after seeding (2 teams, the user joined
      // to the auto one, not racing) rather than assuming the defaults.
      teams: {
        enabled: true,
        defaultTeam: { enabled: false },
        maximumTeams: async ({ organizationId }) => asHookLimit((await getOrgLimits(organizationId)).maxTeams),
      },
    }),
    // Each org's own sign-in (D61, src/login): providers are rows written only by apps/api's admin
    // route (src/routes/admin-login.ts) -- the plugin's own register/update/delete endpoints are
    // closed (providersLimit 0, guardProviderMutation), so nobody can attach a provider to an email
    // domain from the client. Domain ownership (TXT record) is verified by that route too; a
    // verified domain is what lets an SSO sign-in link to an existing account with that email.
    sso({
      providersLimit: 0,
      guardProviderMutation: () => {
        throw new Error("SSO providers are managed in the org admin console");
      },
      domainVerification: { enabled: true, tokenPrefix: "zc8-sso" },
      organizationProvisioning: { disabled: true },
      provisionUserOnEveryLogin: true,
      // Every sign-in: the org's domain auto-join (D61), then its Entra group mappings (D118, src/login/groups.ts).
      provisionUser: async ({ user, provider, userInfo, token }) => {
        await autoJoin(user, provider as never);
        await applyGroupMappings(user, provider as never, userInfo, token as never);
      },
    }),
    // D120: this platform as its sites' identity provider (OIDC). Signing keys: the jwt plugin (auth.jwks, private
    // keys encrypted with the auth secret). Clients: one per site, made only by src/sites/sign-in.ts (no dynamic
    // registration; the plugin's client endpoints refuse everyone else). The ID token carries the person's role in
    // the site's org. Not signed in: the web's /login, which resumes the request after any sign-in.
    jwt({ disableSettingJwtHeader: true }),
    oauthProvider({
      loginPage: `${webUrl()}/login`,
      consentPage: `${webUrl()}/login`,
      allowDynamicClientRegistration: false,
      grantTypes: ["authorization_code", "refresh_token"],
      clientPrivileges: () => managingClients(),
      // a site on a private network may be plain http (its LAN box); public ones are https
      allowInsecureRedirectUri: insecureSiteRedirectOk,
      customIdTokenClaims: async ({ user, metadata }) => siteRoleClaim(user.id, metadata),
      // the site's sign-in reads the profile from userinfo: the same claim there
      customUserInfoClaims: async ({ user, jwt }) => siteRoleClaimForClient(user.id, jwt as Record<string, unknown>),
    }),
    // D120, at a site: "Sign in with <platform>" -- public client + PKCE (no secret here); sign-up through it off
    // (only the people the platform sent, with its ids); the ID token's role is applied in session.create.before.
    ...(central
      ? [
          genericOAuth({
            config: [
              {
                providerId: CENTRAL_PROVIDER_ID,
                name: central.name,
                discoveryUrl: `${central.issuer}/.well-known/openid-configuration`,
                requireIdTokenVerification: true,
                clientId: central.clientId,
                pkce: true,
                scopes: ["openid", "profile", "email"],
                disableSignUp: true,
                mapProfileToUser: (profile) => {
                  noteCentralClaims(profile as Record<string, unknown>);
                  return {};
                },
              },
            ],
          }),
        ]
      : []),
    // Paid self-service via Stripe -- only when STRIPE_* keys are set (src/billing/providers/stripe.ts).
    ...(stripePlugin ? [stripePlugin] : []),
  ],
});

export type Auth = typeof auth;
