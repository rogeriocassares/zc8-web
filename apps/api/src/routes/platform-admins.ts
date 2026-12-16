// D122: who the platform admins are (user.role "admin"), managed in /admin > Platform admins. Adding or removing one
// needs a code from the last 15 minutes; the install always keeps one, and nobody removes themselves (another admin
// does). A new admin has no powers until they set up two-factor (src/access/platform-admin.ts). Every change mails
// every admin. Better Auth's own /admin/set-role stays possible for scripts (it needs the same fresh code).
//   GET    /api/platform/admins
//   POST   /api/platform/admins            { email }
//   DELETE /api/platform/admins/:userId
//   POST   /api/platform/orgs/:id/owner     { email }   an owner for an org (one with none, or one more): an existing
//          confirmed account becomes owner now; any other address gets an owner invitation. Better Auth's own invite
//          needs the inviter to be a member, which a platform admin isn't.
import { Elysia, t } from "elysia";
import { and, count, eq, max, sql } from "drizzle-orm";
import { ownerDb as db } from "../db/client";
import { adminDevices, session, user } from "../db/auth/schema";
import { giveOwner } from "../access/org-owner";
import { requirePlatformAdmin } from "./platform";
import { noteAdminChange, tellAdmins } from "../access/platform-admin";
import { sendMail } from "../lib/mail";

const fail = (set: { status?: number | string }, status: number, error: string) => {
  set.status = status;
  return { error };
};

export const platformAdminRoutes = new Elysia()
  .get("/api/platform/admins", async ({ request, set }) => {
    const ctx = await requirePlatformAdmin(request, set);
    if ("error" in ctx) return ctx;
    const rows = await db
      .select({ id: user.id, name: user.name, email: user.email, twoFactor: user.twoFactorEnabled })
      .from(user)
      .where(eq(user.role, "admin"))
      .orderBy(user.email);
    const proved = await db
      .select({ userId: session.userId, at: max(session.secondFactorAt) })
      .from(session)
      .innerJoin(user, eq(user.id, session.userId))
      .where(eq(user.role, "admin"))
      .groupBy(session.userId);
    const devices = await db
      .select({ userId: adminDevices.userId, n: count(), last: max(adminDevices.lastAt) })
      .from(adminDevices)
      .groupBy(adminDevices.userId);
    return {
      admins: rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        twoFactor: !!r.twoFactor,
        lastConfirmedAt: proved.find((p) => p.userId === r.id)?.at ?? null,
        devices: Number(devices.find((d) => d.userId === r.id)?.n ?? 0),
        lastDeviceAt: devices.find((d) => d.userId === r.id)?.last ?? null,
        me: r.id === ctx.session.user.id,
      })),
    };
  })
  .post(
    "/api/platform/admins",
    async ({ request, set, body }) => {
      const ctx = await requirePlatformAdmin(request, set, { fresh: true });
      if ("error" in ctx) return ctx;
      const email = body.email.trim().toLowerCase();
      const [u] = await db.select({ id: user.id, role: user.role, emailVerified: user.emailVerified, banned: user.banned }).from(user).where(eq(user.email, email));
      // the account must exist and own its address: a platform admin is someone who signed up (or signed in with Google)
      if (!u) return fail(set, 404, "no account with this email -- the person signs up first (or signs in with Google), then add them here");
      if (!u.emailVerified) return fail(set, 409, "this account hasn't confirmed its email yet");
      if (u.banned) return fail(set, 409, "this account is banned");
      if (u.role === "admin") return fail(set, 409, "already a platform admin");
      await db.update(user).set({ role: "admin", updatedAt: new Date() }).where(eq(user.id, u.id));
      await noteAdminChange(u.id, `recebeu o papel de administrador da plataforma (por ${ctx.session.user.email}); precisa configurar os dois fatores para usá-lo`);
      return { ok: true, id: u.id };
    },
    { body: t.Object({ email: t.String({ format: "email", maxLength: 320 }) }) },
  )
  .delete(
    "/api/platform/admins/:userId",
    async ({ request, set, params }) => {
      const ctx = await requirePlatformAdmin(request, set, { fresh: true });
      if ("error" in ctx) return ctx;
      if (params.userId === ctx.session.user.id) return fail(set, 409, "you can't remove yourself -- another platform admin does");
      const removed = await db.transaction(async (tx) => {
        // one at a time (two admins removing each other at once would leave none)
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('zc8.platform-admins'))`);
        const [{ n }] = await tx.select({ n: count() }).from(user).where(eq(user.role, "admin"));
        if (Number(n) <= 1) return "last" as const;
        const done = await tx
          .update(user)
          .set({ role: "user", updatedAt: new Date() })
          .where(and(eq(user.id, params.userId), eq(user.role, "admin")))
          .returning({ email: user.email, name: user.name });
        if (!done[0]) return null;
        await tx.delete(adminDevices).where(eq(adminDevices.userId, params.userId));
        return done[0];
      });
      if (removed === "last") return fail(set, 409, "the platform keeps at least one admin");
      if (!removed) return fail(set, 404, "not a platform admin");
      console.warn(`[admin] ${removed.email}: platform admin removed by ${ctx.session.user.email}`);
      const text = `${removed.name} (${removed.email}) deixou de ser administrador da plataforma (por ${ctx.session.user.email}).\nQuando: ${new Date().toISOString()}`;
      await tellAdmins(`Administrador da plataforma removido: ${removed.email}`, text);
      await sendMail(removed.email, "Você não é mais administrador da plataforma zc8", text).catch(() => {});
      return { ok: true };
    },
    { params: t.Object({ userId: t.String({ format: "uuid" }) }) },
  )
  .post(
    "/api/platform/orgs/:id/owner",
    async ({ request, set, params, body }) => {
      const ctx = await requirePlatformAdmin(request, set, { fresh: true });
      if ("error" in ctx) return ctx;
      const r = await giveOwner(params.id, body.email, { id: ctx.session.user.id, email: ctx.session.user.email });
      if ("error" in r) return fail(set, r.status, r.error);
      return { ok: true, ...r };
    },
    { params: t.Object({ id: t.String({ format: "uuid" }) }), body: t.Object({ email: t.String({ format: "email", maxLength: 320 }) }) },
  );
