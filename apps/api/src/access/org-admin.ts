// Admin-console gate: the org's owner/admin (auth.member.role) or a platform admin (user.role
// "admin"). Same 404-not-403 posture as src/access/guard.ts. Used by src/routes/admin*.ts.
import { and, eq } from "drizzle-orm";
import { bindTenant, ownerDb as db } from "../db/client";
import { auth } from "../lib/auth";
import { member, organization } from "../db/auth/schema";
import { ssoBlockedOrgs } from "../login/policy";
import { isPlatformAdmin as platformAdmin } from "./platform-admin";

type Set = { status?: number | string };

export async function requireOrgAdmin(request: Request, set: Set, orgSlug: string) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    set.status = 401;
    return { error: "sign in required" } as const;
  }
  const [org] = await db.select().from(organization).where(eq(organization.slug, orgSlug.toLowerCase()));
  const isPlatformAdmin = platformAdmin(session as never); // D122: a proved second factor (src/access/platform-admin.ts)
  if (org) {
    const [m] = await db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, org.id), eq(member.userId, session.user.id)));
    const ssoOk = isPlatformAdmin || m?.role !== "admin" || !(await ssoBlockedOrgs(session.user.id, [{ orgId: org.id, role: "admin" }], false)).has(org.id);
    if (isPlatformAdmin || m?.role === "owner" || (m?.role === "admin" && ssoOk)) {
      await bindTenant(org.id); // the rest of the request sees only this org (RLS, DECISIONS.md D7)
      return { org, userId: session.user.id, isPlatformAdmin } as const;
    }
  }
  set.status = 404;
  return { error: "not found" } as const;
}


// D118: the plan and usage pages -- owners, admins, the billing manager ("billing"), platform admins.
export async function requireOrgBilling(request: Request, set: Set, orgSlug: string) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    set.status = 401;
    return { error: "sign in required" } as const;
  }
  const [org] = await db.select().from(organization).where(eq(organization.slug, orgSlug.toLowerCase()));
  const isPlatformAdmin = platformAdmin(session as never); // D122: a proved second factor (src/access/platform-admin.ts)
  if (org) {
    const [m] = await db.select({ role: member.role }).from(member).where(and(eq(member.organizationId, org.id), eq(member.userId, session.user.id)));
    if (isPlatformAdmin || m?.role === "owner" || m?.role === "admin" || m?.role === "billing") {
      await bindTenant(org.id);
      return { org, userId: session.user.id, isPlatformAdmin, role: isPlatformAdmin ? "admin" : m!.role } as const;
    }
  }
  set.status = 404;
  return { error: "not found" } as const;
}

// Any member of the org (any role), or a platform admin -- for org-wide features every team uses
// (e.g. the OpenProject mirror, D63). Same 404 posture; binds the tenant like requireOrgAdmin.
export async function requireOrgMember(request: Request, set: Set, orgSlug: string) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    set.status = 401;
    return { error: "sign in required" } as const;
  }
  const [org] = await db.select().from(organization).where(eq(organization.slug, orgSlug.toLowerCase()));
  const isPlatformAdmin = platformAdmin(session as never); // D122: a proved second factor (src/access/platform-admin.ts)
  if (org) {
    const [m] = await db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, org.id), eq(member.userId, session.user.id)));
    const blocked = m && !isPlatformAdmin && (await ssoBlockedOrgs(session.user.id, [{ orgId: org.id, role: m.role }], false)).has(org.id);
    // D124: a customer is not a member here -- only the apps opened to customers (src/access/apps.ts)
    if (isPlatformAdmin || (m && !blocked && m.role !== "customer")) {
      await bindTenant(org.id);
      return { org, userId: session.user.id, userName: session.user.name, role: m?.role ?? "admin", isPlatformAdmin } as const;
    }
  }
  set.status = 404;
  return { error: "not found" } as const;
}
