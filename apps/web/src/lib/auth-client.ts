import { createAuthClient } from "better-auth/react";
import { organizationClient, twoFactorClient } from "better-auth/client/plugins";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { createAccessControl } from "better-auth/plugins/access";
import { adminAc, defaultStatements, memberAc, ownerAc } from "better-auth/plugins/organization/access";
import { API_URL } from "@/lib/host";
import { writeHappened } from "@/lib/query-client";

// Real Better Auth client (apps/api/src/lib/auth.ts is the server side) -- credentials:
// "include" so the session cookie round-trips cross-origin in dev (API on :3333, web on
// :3000); apps/api's cors() config (src/index.ts) is the matching server-side half.

// D118: the same org roles as the server (apps/api/src/lib/auth.ts): Better Auth's three plus "billing" and "viewer".
const ac = createAccessControl(defaultStatements);
const roles = { owner: ac.newRole(ownerAc.statements), admin: ac.newRole(adminAc.statements), member: ac.newRole(memberAc.statements), billing: ac.newRole({}), viewer: ac.newRole({}), customer: ac.newRole({}) };

export const authClient = createAuthClient({
  baseURL: API_URL,
  // a member / team / invitation change refreshes what's on screen, like every other write (lib/query-client.ts)
  fetchOptions: {
    credentials: "include",
    onSuccess: (ctx) => {
      if ((ctx.request.method ?? "GET").toUpperCase() !== "GET") writeHappened();
    },
  },
  // D120: on the platform's /login during a site's sign-in, every sign-in request carries the signed authorization request,
  // so the platform goes back to the site afterwards. (At a site, "Sign in with <platform>" is signIn.social: Better Auth 1.7
  // serves generic OAuth providers as social providers.)
  // D122: two-factor (the sign-in pages handle `twoFactorRedirect` themselves: no redirect here)
  plugins: [organizationClient({ teams: { enabled: true }, ac, roles }), oauthProviderClient(), twoFactorClient()],
});

export const { useSession, signIn, signOut } = authClient;
