// D118: every new account gets a personal workspace -- a private free organization of its own (1 team, 10 devices on the
// Free plan), so a person can register devices right away without joining or requesting anything. Created right after
// the account (src/lib/auth.ts user.create.after); not in licensed (on-premises) mode, and off with
// auth.personalWorkspaces = false. Marked in organization.metadata ({"personal": true}); it counts as the person's one
// free organization (plans.max_per_owner).
import { AsyncLocalStorage } from "node:async_hooks";
import { eq } from "drizzle-orm";
import { RESERVED_ORG_SLUGS } from "@zc8/types";
import { ownerDb as db } from "../db/client";
import { member, organization } from "../db/auth/schema";
import { plans, subscription } from "../db/billing/schema";
import { syncPlanApps } from "../billing/limits";
import { setting } from "../settings/store";
import { licensed } from "../settings/deployment";

const slugify = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30) || "workspace";

// D122: accounts made to run the platform (/setup, scripts/first-admin.ts) get none -- they aren't anyone's workspace.
const noWorkspace = new AsyncLocalStorage<true>();
export const withoutPersonalWorkspace = <T>(fn: () => Promise<T>) => noWorkspace.run(true, fn);

export async function createPersonalWorkspace(u: { id: string; name: string; email: string }) {
  if (noWorkspace.getStore()) return null;
  if (licensed() || (setting("auth.personalWorkspaces") ?? "").trim().toLowerCase() === "false") return null;
  const base = slugify(u.email.split("@")[0] ?? u.name);
  let slug = base;
  for (let i = 0; i < 20; i++) {
    const [taken] = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, slug));
    if (!taken && !RESERVED_ORG_SLUGS.has(slug)) break;
    slug = `${base}-${Math.random().toString(36).slice(2, 6)}`;
  }
  const id = Bun.randomUUIDv7();
  await db.insert(organization).values({ id, name: u.name?.trim() || base, slug, createdAt: new Date(), metadata: JSON.stringify({ personal: true }) });
  await db.insert(member).values({ organizationId: id, userId: u.id, role: "owner" });
  const [free] = await db.select().from(plans).where(eq(plans.code, "free"));
  if (free) await db.insert(subscription).values({ plan: "free", referenceId: id, status: "active", periodStart: new Date() });
  await syncPlanApps(id);
  return { id, slug };
}
