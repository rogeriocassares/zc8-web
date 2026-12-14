import { createAuthClient } from "better-auth/react";
import { organizationClient } from "better-auth/client/plugins";
import { API_URL } from "@/lib/host";
import { writeHappened } from "@/lib/query-client";

// Real Better Auth client (apps/api/src/lib/auth.ts is the server side) -- credentials:
// "include" so the session cookie round-trips cross-origin in dev (API on :3333, web on
// :3000); apps/api's cors() config (src/index.ts) is the matching server-side half.

export const authClient = createAuthClient({
  baseURL: API_URL,
  // a member / team / invitation change refreshes what's on screen, like every other write (lib/query-client.ts)
  fetchOptions: {
    credentials: "include",
    onSuccess: (ctx) => {
      if ((ctx.request.method ?? "GET").toUpperCase() !== "GET") writeHappened();
    },
  },
  plugins: [organizationClient({ teams: { enabled: true } })],
});

export const { useSession, signIn, signOut } = authClient;
