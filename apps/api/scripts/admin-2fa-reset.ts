// D122 recovery: a platform admin who lost the authenticator app AND the backup codes. Run on the server (whoever can
// run this already holds the database): turns that account's two-factor authentication off and ends its sessions, so
// the next sign-in asks to set it up again. Every platform admin is mailed.
//
//   bun scripts/admin-2fa-reset.ts person@example.com
import { eq } from "drizzle-orm";
import { ownerDb as db } from "../src/db/client";
import { adminDevices, session, twoFactor, user } from "../src/db/auth/schema";
import { noteAdminChange } from "../src/access/platform-admin";

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error("usage: bun scripts/admin-2fa-reset.ts <email>");
  process.exit(2);
}
const [u] = await db.select({ id: user.id, role: user.role }).from(user).where(eq(user.email, email));
if (!u) {
  console.error(`no account ${email}`);
  process.exit(1);
}
await db.transaction(async (tx) => {
  await tx.delete(twoFactor).where(eq(twoFactor.userId, u.id));
  await tx.update(user).set({ twoFactorEnabled: false, updatedAt: new Date() }).where(eq(user.id, u.id));
  await tx.delete(session).where(eq(session.userId, u.id));
  await tx.delete(adminDevices).where(eq(adminDevices.userId, u.id));
});
await noteAdminChange(u.id, "teve a autenticação em dois fatores redefinida no servidor (scripts/admin-2fa-reset.ts)");
console.log(`[admin-2fa-reset] ${email}: two-factor off, sessions ended${u.role === "admin" ? " -- set it up again at the next sign-in" : ""}`);
process.exit(0);
