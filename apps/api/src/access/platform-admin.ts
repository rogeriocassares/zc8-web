// D122: the platform admin's powers (user.role "admin") need a second factor. A platform admin session counts only
// when its account has two-factor authentication on (better-auth twoFactor, src/lib/auth.ts) and the session proved
// it within ADMIN_WINDOW_MS -- at sign-in or by a step-up code later. The most dangerous actions also need it within
// FRESH_MS. Without that, the account is an ordinary user: the web shows "set up" (enroll) or "confirm" (verify).
//
// Every platform-admin check goes through here: requirePlatformAdmin (src/routes/platform.ts), the org gates
// (src/access/org-admin.ts), getMeContext (src/access/apps.ts) and the Better Auth hooks for /admin/* and
// /organization/create (src/lib/auth.ts). Recovery when every factor is lost: scripts/admin-2fa-reset.ts.
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { adminDevices, session as sessionTable, twoFactor, user } from "../db/auth/schema";
import { sendMail } from "../lib/mail";

export const ADMIN_WINDOW_MS = 12 * 3600_000;
export const FRESH_MS = 15 * 60_000;
// Step-up codes: the same counter and lock as Better Auth's own sign-in check (10 wrong codes -> 15 min).
const MAX_FAILED = 10;
const LOCK_MS = 15 * 60_000;

export type AdminAccess = "ok" | "verify" | "enroll";
type AnySession = { user: { id: string; role?: string | null; twoFactorEnabled?: boolean | null }; session: { secondFactorAt?: Date | string | null } } | null | undefined;

const provedAt = (s: NonNullable<AnySession>) => (s.session.secondFactorAt ? new Date(s.session.secondFactorAt).getTime() : 0);

// null = not a platform admin at all.
export function adminAccess(s: AnySession): AdminAccess | null {
  if (!s || s.user.role !== "admin") return null;
  if (!s.user.twoFactorEnabled) return "enroll";
  return Date.now() - provedAt(s) < ADMIN_WINDOW_MS ? "ok" : "verify";
}
export const isPlatformAdmin = (s: AnySession) => adminAccess(s) === "ok";
export const isFreshAdmin = (s: AnySession) => isPlatformAdmin(s) && Date.now() - provedAt(s!) < FRESH_MS;

export const ADMIN_ENROLL_REQUIRED = "ADMIN_ENROLL_REQUIRED";
export const ADMIN_VERIFY_REQUIRED = "ADMIN_VERIFY_REQUIRED";

// What a platform-admin route answers when the session may not use it (null = go on). Not an admin: 404, as before.
export function adminRefusal(s: AnySession, fresh = false): { status: number; body: { error: string; code?: string } } | null {
  const a = adminAccess(s);
  if (!a) return { status: 404, body: { error: "not found" } };
  if (a === "enroll") return { status: 403, body: { error: "set up two-factor authentication to use platform admin", code: ADMIN_ENROLL_REQUIRED } };
  if (a === "verify" || (fresh && !isFreshAdmin(s))) return { status: 403, body: { error: "confirm with a code from your authenticator app", code: ADMIN_VERIFY_REQUIRED } };
  return null;
}

// --- step-up codes on an existing session (POST /api/auth/two-factor/verify-totp | verify-backup-code) ---

export async function stepUpLocked(userId: string) {
  const [r] = await db.select({ lockedUntil: twoFactor.lockedUntil }).from(twoFactor).where(eq(twoFactor.userId, userId));
  return !!r?.lockedUntil && r.lockedUntil.getTime() > Date.now();
}

export async function stepUpFailed(userId: string) {
  const [r] = await db
    .update(twoFactor)
    .set({ failedVerificationCount: sql`coalesce(${twoFactor.failedVerificationCount}, 0) + 1` })
    .where(eq(twoFactor.userId, userId))
    .returning({ n: twoFactor.failedVerificationCount });
  if ((r?.n ?? 0) >= MAX_FAILED) await db.update(twoFactor).set({ lockedUntil: new Date(Date.now() + LOCK_MS), failedVerificationCount: 0 }).where(eq(twoFactor.userId, userId));
}

// A code was right: the session proved its second factor now; a platform admin's device is noted (a new one is mailed).
export async function secondFactorProved(token: string, userId: string, userAgent: string | null, ip: string | null) {
  await db.update(sessionTable).set({ secondFactorAt: new Date() }).where(eq(sessionTable.token, token));
  await db.update(twoFactor).set({ failedVerificationCount: 0, lockedUntil: null }).where(eq(twoFactor.userId, userId));
  const [u] = await db.select({ role: user.role, name: user.name, email: user.email }).from(user).where(eq(user.id, userId));
  if (u?.role !== "admin") return;
  const device = deviceOf(userAgent);
  const made = await db
    .insert(adminDevices)
    .values({ userId, device, lastIp: ip })
    .onConflictDoUpdate({ target: [adminDevices.userId, adminDevices.device], set: { lastAt: new Date(), lastIp: ip } })
    .returning({ firstAt: adminDevices.firstAt, lastAt: adminDevices.lastAt });
  const isNew = made[0] && made[0].firstAt.getTime() === made[0].lastAt.getTime();
  if (isNew) await tellAdmins(`Novo dispositivo de administrador da plataforma: ${u.email}`, `${u.name} (${u.email}) confirmou o acesso de administrador da plataforma em um dispositivo novo.\n\nNavegador: ${userAgent ?? "?"}\nIP: ${ip ?? "?"}\nQuando: ${new Date().toISOString()}\n\nSe não foi essa pessoa, remova o papel de administrador e encerre as sessões dela.`);
}

// The browser and system, without version numbers (an update isn't a new device).
export const deviceOf = (userAgent: string | null) => createHash("sha256").update((userAgent ?? "").replace(/[\d._]+/g, "")).digest("hex").slice(0, 32);

// Every platform admin hears about changes to who can act as one.
export async function tellAdmins(subject: string, text: string) {
  const admins = await db.select({ email: user.email }).from(user).where(and(eq(user.role, "admin"), eq(user.emailVerified, true)));
  if (admins.length) await sendMail(admins.map((a) => a.email), subject, text).catch((e) => console.warn("[admin] mail:", (e as Error).message));
}

export async function noteAdminChange(userId: string, what: string) {
  const [u] = await db.select({ role: user.role, name: user.name, email: user.email }).from(user).where(eq(user.id, userId));
  if (u?.role !== "admin") return;
  console.warn(`[admin] ${u.email}: ${what}`);
  await tellAdmins(`Administrador da plataforma: ${u.email}`, `${u.name} (${u.email}): ${what}\nQuando: ${new Date().toISOString()}`);
}
