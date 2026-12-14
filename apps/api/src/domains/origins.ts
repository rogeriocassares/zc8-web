// Browser origins the API trusts (CORS + Better Auth's CSRF origin check): the configured
// WEB_ORIGIN list (PUBLIC_URL) and public.aliases, https://{every verified custom domain} (DECISIONS.md D17), and --
// only when the install itself is on a private address -- any private-network origin (D99). A white-label
// host serves /api through the edge (same origin, first-party cookies), so its origin must be
// trusted like the platform's own. Refreshed every minute; a newly verified host is usable
// within that.
import { isNotNull } from "drizzle-orm";
import { ownerDb } from "../db/client";
import { orgDomains } from "../db/projects/schema";
import { aliasOrigins, isPrivateHost, lanInstall, webOrigins } from "../lib/public-url";

export const staticOrigins = () => [...webOrigins(), ...aliasOrigins()];

// An install on a private address trusts any private-network origin (src/lib/public-url.ts lanInstall).
function lanOrigin(origin: string): boolean {
  if (!lanInstall()) return false;
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && u.origin === origin && isPrivateHost(u.hostname);
  } catch {
    return false;
  }
}

let verified = new Set<string>();
let loadedAt = 0;

async function refresh() {
  try {
    const rows = await ownerDb.select({ h: orgDomains.hostname }).from(orgDomains).where(isNotNull(orgDomains.verifiedAt));
    verified = new Set(rows.map((r) => `https://${r.h}`));
    loadedAt = Date.now();
  } catch (err) {
    console.error("[origins] refresh failed:", (err as Error).message);
  }
}

// Sync check for CORS (served from the cache, refreshed in the background).
export function isTrustedOrigin(origin: string | null | undefined): boolean {
  if (!origin) return false;
  if (Date.now() - loadedAt > 60_000) void refresh();
  return staticOrigins().includes(origin) || verified.has(origin) || lanOrigin(origin);
}

// Better Auth's trustedOrigins callback (it passes the request: a LAN origin is trusted per request).
export async function trustedOrigins(request?: Request): Promise<string[]> {
  if (Date.now() - loadedAt > 60_000) await refresh();
  const origin = request?.headers.get("origin");
  return [...staticOrigins(), ...verified, ...(origin && lanOrigin(origin) ? [origin] : [])];
}
