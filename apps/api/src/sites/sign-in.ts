// D120, on the managing platform: it is its sites' identity provider (OIDC, @better-auth/oauth-provider in
// src/lib/auth.ts). Each site with an address gets one OIDC client -- public (no secret ever reaches the site),
// PKCE required, its one redirect URI = the site's `/api/auth/callback/zc8-central`, no consent screen
// (the platform's own install). The site's configuration (src/sites/config.ts) carries the client id and the
// people of the site's org with their roles; the ID token carries the role again at every sign-in.
//
// Clients are made only here: the plugin's own client endpoints (create/update/delete/rotate) answer only inside
// asClientManager() -- `clientPrivileges` in src/lib/auth.ts -- so no signed-in user can register a client.
import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, ne } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { member, oauthClient, organization, user } from "../db/auth/schema";
import { sites, type Site } from "../db/sites/schema";
import { appUrl, isPrivateHost } from "../lib/public-url";

export const CENTRAL_PROVIDER_ID = "zc8-central";
export const SITE_ROLE_CLAIM = "https://zc8.io/claims/site";

const managing = new AsyncLocalStorage<true>();
export const asClientManager = <T>(fn: () => Promise<T>) => managing.run(true, fn);
export const managingClients = () => managing.getStore() === true;

// The issuer the plugin answers as (Better Auth's base URL + its /api/auth path).
export const centralIssuer = () => `${appUrl().replace(/\/$/, "")}/api/auth`;

// Better Auth 1.7 serves generic OAuth providers as social providers: the core /callback/:id.
export const siteRedirectUri = (publicUrl: string) => `${publicUrl.replace(/\/$/, "")}/api/auth/callback/${CENTRAL_PROVIDER_ID}`;

// Plain http only for a site on a private network (its LAN box, as D99): the provider refuses http redirect URIs
// otherwise. The redirect still has to match the client's one registered URI exactly.
export const insecureSiteRedirectOk = (url: URL) => url.protocol === "http:" && isPrivateHost(url.hostname);

// A site's address as typed: https (http only on a private network), no path, query or fragment.
export function cleanSiteUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && !(u.protocol === "http:" && isPrivateHost(u.hostname))) return null;
    if ((u.pathname !== "/" && u.pathname !== "") || u.search || u.hash || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

type Api = {
  adminCreateOAuthClient: (a: { headers: Headers; body: Record<string, unknown> }) => Promise<{ client_id: string }>;
  adminUpdateOAuthClient: (a: { headers: Headers; body: { client_id: string; update: Record<string, unknown> } }) => Promise<unknown>;
};

// Make (or point at the new address) the site's OIDC client. `headers` = the signed-in admin's request.
export async function ensureSiteClient(api: Api, headers: Headers, s: Site, publicUrl: string): Promise<string> {
  const redirect = siteRedirectUri(publicUrl);
  const name = `zc8 site · ${s.name}`;
  if (s.oidcClientId) {
    const [c] = await db.select({ id: oauthClient.id }).from(oauthClient).where(eq(oauthClient.clientId, s.oidcClientId));
    if (c) {
      await asClientManager(() => api.adminUpdateOAuthClient({ headers, body: { client_id: s.oidcClientId!, update: { redirect_uris: [redirect], client_name: name } } }));
      await db.update(oauthClient).set({ disabled: !s.enabled }).where(eq(oauthClient.clientId, s.oidcClientId));
      await db.update(sites).set({ publicUrl, updatedAt: new Date() }).where(eq(sites.id, s.id));
      return s.oidcClientId;
    }
  }
  const made = await asClientManager(() =>
    api.adminCreateOAuthClient({
      headers,
      body: {
        client_name: name,
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
        scope: "openid profile email",
        skip_consent: true,
        require_pkce: true,
        metadata: { siteId: s.id },
      },
    }),
  );
  await db.update(sites).set({ publicUrl, oidcClientId: made.client_id, updatedAt: new Date() }).where(eq(sites.id, s.id));
  return made.client_id;
}

// A disabled site's client stops answering; enabling it again turns it back on. Deleting the site deletes it.
export async function setSiteClientEnabled(s: Pick<Site, "oidcClientId">, enabled: boolean) {
  if (s.oidcClientId) await db.update(oauthClient).set({ disabled: !enabled }).where(eq(oauthClient.clientId, s.oidcClientId));
}
export async function dropSiteClient(s: Pick<Site, "oidcClientId">) {
  if (s.oidcClientId) await db.delete(oauthClient).where(eq(oauthClient.clientId, s.oidcClientId));
}

// What the site's configuration carries: how to sign in here, and who may.
export async function siteSignIn(s: Site) {
  if (!s.oidcClientId || !s.publicUrl) return null;
  const [c] = await db.select({ disabled: oauthClient.disabled }).from(oauthClient).where(eq(oauthClient.clientId, s.oidcClientId));
  if (!c || c.disabled) return null;
  const [o] = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, s.organizationId));
  return { issuer: centralIssuer(), clientId: s.oidcClientId, name: o?.name ?? "zc8" };
}

// The site org's members, banned accounts left out (removing someone here removes them there on the next push).
export async function sitePeople(orgId: string) {
  const rows = await db
    .select({ id: user.id, email: user.email, name: user.name, emailVerified: user.emailVerified, banned: user.banned, role: member.role })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, orgId), ne(member.role, "customer"))); // D124: customers never reach a site
  return rows
    .filter((r) => !r.banned)
    .map(({ banned: _b, ...r }) => r)
    .sort((a, b) => a.id.localeCompare(b.id));
}

// The same claim at the userinfo endpoint (what the site's sign-in reads): the access token names the client.
export async function siteRoleClaimForClient(userId: string, jwt: Record<string, unknown>) {
  const clientId = typeof jwt.azp === "string" ? jwt.azp : typeof jwt.client_id === "string" ? jwt.client_id : null;
  if (!clientId) return {};
  const [c] = await db.select({ metadata: oauthClient.metadata }).from(oauthClient).where(eq(oauthClient.clientId, clientId));
  return siteRoleClaim(userId, c?.metadata ?? undefined);
}

// ID-token / userinfo claim for a site's client: the person's role in the site's org (null = not a member, and the
// site refuses the sign-in).
export async function siteRoleClaim(userId: string, metadata: Record<string, unknown> | undefined) {
  const siteId = typeof metadata?.siteId === "string" ? metadata.siteId : null;
  if (!siteId) return {};
  const [s] = await db.select({ org: sites.organizationId, enabled: sites.enabled }).from(sites).where(eq(sites.id, siteId));
  if (!s) return {};
  const [m] = await db.select({ role: member.role }).from(member).where(and(eq(member.organizationId, s.org), eq(member.userId, userId)));
  return { [SITE_ROLE_CLAIM]: { org: s.org, role: s.enabled ? (m?.role ?? null) : null } };
}
