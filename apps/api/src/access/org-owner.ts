// D122: an owner for an org, given by a platform admin (who is never a member of it): an existing confirmed account
// becomes owner now; any other address gets an owner invitation (7 days). Used by /admin › Organizations' "Set owner"
// and by creating an org there (src/routes/platform.ts) -- Better Auth's own invite needs the inviter to be a member.
import { and, eq } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { invitation, member, organization, user } from "../db/auth/schema";
import { sendMail } from "../lib/mail";
import { webUrl } from "../lib/public-url";
import { isBlocked } from "../login/org-access";

export type OwnerResult = { added: true } | { invited: true } | { error: string; status: number };

export async function giveOwner(orgId: string, rawEmail: string, by: { id: string; email: string }): Promise<OwnerResult> {
  const [org] = await db.select({ id: organization.id, name: organization.name, slug: organization.slug }).from(organization).where(eq(organization.id, orgId));
  if (!org) return { error: "organization not found", status: 404 };
  const email = rawEmail.trim().toLowerCase();
  const [u] = await db.select({ id: user.id, emailVerified: user.emailVerified, banned: user.banned }).from(user).where(eq(user.email, email));
  if (u?.banned) return { error: "this account is banned", status: 409 };
  if (await isBlocked(org.id, { userId: u?.id, email })) return { error: `${email} is blocked in ${org.name}: unblock them there first`, status: 409 }; // D124 step 6
  if (u?.emailVerified) {
    await db.insert(member).values({ organizationId: org.id, userId: u.id, role: "owner" }).onConflictDoUpdate({ target: [member.organizationId, member.userId], set: { role: "owner" } });
    console.warn(`[platform] ${email}: owner of ${org.slug} (by ${by.email})`);
    await sendMail(email, `Você agora é dono(a) de ${org.name} no zc8`, `${by.email} tornou você dono(a) da organização ${org.name}.\n\nAbra: ${webUrl()}/${org.slug}`).catch(() => {});
    void import("../sites/agent").then((m) => m.pushOrgSites(org.id)).catch(() => {});
    return { added: true };
  }
  await db.update(invitation).set({ status: "canceled" }).where(and(eq(invitation.organizationId, org.id), eq(invitation.email, email), eq(invitation.status, "pending")));
  const [inv] = await db
    .insert(invitation)
    .values({ organizationId: org.id, email, role: "owner", status: "pending", expiresAt: new Date(Date.now() + 7 * 86400_000), inviterId: by.id })
    .returning({ id: invitation.id });
  await sendMail(email, `Convite para ${org.name} no zc8`, `${by.email} convidou você para ser dono(a) da organização ${org.name}.\n\nAceite em: ${webUrl()}/accept-invitation/${inv!.id}`);
  console.warn(`[platform] ${email}: invited as owner of ${org.slug} (by ${by.email})`);
  return { invited: true };
}
