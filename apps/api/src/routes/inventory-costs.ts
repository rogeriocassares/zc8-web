// Inventory costs and documents (DECISIONS.md D98) -- what the org's things cost, and the papers that prove it.
//
//   GET    /api/orgs/:org/inventory/costs                 KPIs over the items the caller sees (?team= slice)
//   GET    /api/orgs/:org/inventory/fx?currency&date      the PTAX rate of that date into the org's currency (a suggestion)
//   PUT    /api/orgs/:org/inventory/items/:id/cost        { currency, unitPrice, shipping?, taxLines, acquiredAt?, fxRate? }
//                                                         one item's cost; no fxRate = the PTAX rate of the acquisition date
//   DELETE /api/orgs/:org/inventory/items/:id/cost
//   GET    /api/orgs/:org/inventory/installation-costs?item|asset
//   POST   /api/orgs/:org/inventory/installation-costs    { itemId?, assetId?, incurredOn, category, description?, currency, amount, fxRate? }
//   DELETE /api/orgs/:org/inventory/installation-costs/:id
//   GET    /api/orgs/:org/inventory/reports/installations  ?place= (that place and everything in it; none = one line per place)
//                                                         &format=csv
// Every cost is recorded as paid (its currency, price, shipping, tax lines) with the exchange rate of its date; the API
// computes the landed cost in the org's currency (@zc8/types landedCost) -- items.value / installation_costs.value.
//   GET    /api/orgs/:org/inventory/documents?item=       documents (no file bytes), or one item's
//   POST   /api/orgs/:org/inventory/documents             raw file body (PDF, PNG, JPEG, WebP; <= 10 MB)
//                                                         ?kind&fileName&number&supplier&issuedOn&amount&items=id,id
//   GET    /api/orgs/:org/inventory/documents/:id/file    the file (inline; ?download=1 to save)
//   PATCH  /api/orgs/:org/inventory/documents/:id         { kind?, number?, supplier?, issuedOn?, amount?, addItems?, removeItems? }
//   DELETE /api/orgs/:org/inventory/documents/:id
//
// Files are bytea in inventory.documents (like Facilities photos): one backup and row-level security cover them.
// A document is seen by whoever may see its team (null = the org's) -- the same rule as items; it is edited by who
// may edit that team's items, or who uploaded it.
import { Elysia, t } from "elysia";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, ownerDb } from "../db/client";
import { team } from "../db/auth/schema";
import { assets } from "../db/schema";
import { DOCUMENT_KINDS, ITEM_STATUSES, documentItems, documents, installationCosts, items, movements, settings, type DocumentKind } from "../db/inventory/schema";
import { COST_CURRENCIES, INSTALL_COST_CATEGORIES, landedCost, type CostCurrency, type TaxLine } from "@zc8/types";
import { ptaxRate } from "../inventory/fx";
import { projects } from "../db/projects/schema";
import { oneOf } from "../lib/one-of";
import { access, canEdit, canSee, visible, UUID, type Ctx } from "./inventory";

type Set = { status?: number | string };
const fail = (set: Set, status: number, error: string) => ((set.status = status), { error });

const DOC_MAX = 10 * 1024 * 1024;
// The kind of file the bytes really are (never the declared type alone).
export function sniffDocument(buf: Buffer): string | null {
  if (buf.length > 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

async function currency(orgId: string): Promise<CostCurrency> {
  const [s] = await db.select({ currency: settings.currency }).from(settings).where(eq(settings.organizationId, orgId));
  return (s?.currency ?? "BRL") as CostCurrency;
}

// The rate to use: the one typed ("manual"), 1 for the org's own currency, else PTAX of the date.
async function resolveRate(from: CostCurrency, base: CostCurrency, day: string | null, typed: number | null | undefined): Promise<{ rate: number; source: "ptax" | "manual"; date: string | null } | { error: string }> {
  if (typed !== null && typed !== undefined) return { rate: typed, source: "manual", date: day };
  if (from === base) return { rate: 1, source: "manual", date: day };
  if (!day) return { error: "give the acquisition date (for its exchange rate) or type the rate" };
  try {
    const r = await ptaxRate(from, base, day);
    return { rate: r.rate, source: "ptax", date: r.date };
  } catch (err) {
    return { error: `couldn't get the PTAX rate (${(err as Error).message}): type the rate` };
  }
}

const money = (n: number) => n.toFixed(2);
const taxLineT = t.Object({ name: t.String({ minLength: 1, maxLength: 60 }), kind: oneOf(["percent", "amount"] as const), value: t.Number({ minimum: 0, maximum: 999_999_999 }) });
const currencyT = oneOf(COST_CURRENCIES);
const dateT = t.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const docCols = {
  id: documents.id,
  teamId: documents.teamId,
  kind: documents.kind,
  number: documents.number,
  supplier: documents.supplier,
  issuedOn: documents.issuedOn,
  amount: documents.amount,
  fileName: documents.fileName,
  mime: documents.mime,
  bytes: documents.bytes,
  createdBy: documents.createdBy,
  createdAt: documents.createdAt,
};

// Documents with the items each covers (ids + names), for the ones the caller may see.
async function listDocs(ctx: Ctx, where?: ReturnType<typeof and>) {
  const rows = (await db.select(docCols).from(documents).where(and(eq(documents.organizationId, ctx.orgId), where)).orderBy(desc(documents.issuedOn), desc(documents.createdAt)).limit(500)).filter((d) => canSee(ctx, d.teamId));
  const links = rows.length
    ? await db.select({ documentId: documentItems.documentId, id: items.id, name: items.name, code: items.code }).from(documentItems).innerJoin(items, eq(items.id, documentItems.itemId)).where(inArray(documentItems.documentId, rows.map((d) => d.id)))
    : [];
  return rows.map((d) => ({
    ...d,
    url: `/api/orgs/${ctx.orgSlug}/inventory/documents/${d.id}/file`,
    items: links.filter((l) => l.documentId === d.id).map(({ id, name, code }) => ({ id, name, code })),
    canEdit: canEdit(ctx, d.teamId) || d.createdBy === ctx.userId,
  }));
}

async function oneDoc(ctx: Ctx, id: string) {
  if (!UUID.test(id)) return null;
  const [d] = await db.select(docCols).from(documents).where(and(eq(documents.organizationId, ctx.orgId), eq(documents.id, id)));
  return d && canSee(ctx, d.teamId) ? d : null;
}

// Items the caller may link: in this org and visible to them.
async function linkable(ctx: Ctx, ids: string[]) {
  const want = [...new globalThis.Set(ids.filter((x) => UUID.test(x)))];
  if (!want.length) return [];
  return db.select({ id: items.id, teamId: items.teamId }).from(items).where(and(eq(items.organizationId, ctx.orgId), inArray(items.id, want), visible(ctx)));
}

const idParam = t.Object({ org: t.String(), id: t.String({ format: "uuid" }) });
const nullableStr = (max: number) => t.Optional(t.Union([t.String({ maxLength: max }), t.Null()]));

export const inventoryCostRoutes = new Elysia()
  // ---------------------------------------------------------------- KPIs
  .get(
    "/api/orgs/:org/inventory/costs",
    async ({ request, params, query, set }) => {
      const ctx = await access(request, set, params.org, query.team);
      if ("error" in ctx) return ctx;
      const base = and(eq(items.organizationId, ctx.orgId), visible(ctx));
      const cost = sql<string>`coalesce(sum(${items.value}), 0)`;
      const priced = sql<number>`count(${items.value})::int`;
      const n = sql<number>`count(*)::int`;
      const kind = sql<string>`case when ${items.deviceId} is not null then 'device' when ${items.equipmentId} is not null then 'equipment' else 'other' end`;
      const [tot] = await db.select({ n, priced, cost, avg: sql<string | null>`avg(${items.value})` }).from(items).where(base);
      const byStatus = await db.select({ status: items.status, n, priced, cost }).from(items).where(base).groupBy(items.status);
      const byKind = await db.select({ kind, n, priced, cost }).from(items).where(base).groupBy(kind);
      const byCategory = await db.select({ category: sql<string | null>`${items.category}`, n, priced, cost }).from(items).where(base).groupBy(items.category).orderBy(desc(cost), desc(n)).limit(12);
      const byTeamRows = await db.select({ teamId: items.teamId, n, priced, cost }).from(items).where(base).groupBy(items.teamId).orderBy(desc(cost));
      // team names are Better Auth rows (auth.team): owner pool, filtered to this org
      const teamNames = new Map((await ownerDb.select({ id: projects.id, name: team.name }).from(projects).innerJoin(team, eq(team.id, projects.id)).where(eq(projects.organizationId, ctx.orgId))).map((r) => [r.id, r.name]));
      const byPlace = await db
        .select({ assetId: items.assetId, name: assets.asset_name, n, cost })
        .from(items)
        .innerJoin(assets, eq(assets.id, items.assetId))
        .where(and(base, eq(items.status, "installed")))
        .groupBy(items.assetId, assets.asset_name)
        .orderBy(desc(cost), desc(n))
        .limit(10);
      const month = sql<string>`to_char(date_trunc('month', ${items.acquiredAt}), 'YYYY-MM')`;
      const byMonth = await db
        .select({ month, n, cost })
        .from(items)
        .where(and(base, sql`${items.acquiredAt} >= (date_trunc('month', now()) - interval '23 months')::date`))
        .groupBy(month)
        .orderBy(asc(month));
      // what to price next: each item without a cost (priced one by one, in its sheet)
      const unpricedRows = await db
        .select({ id: items.id, code: items.code, name: items.name, category: items.category, model: items.model, status: items.status })
        .from(items)
        .where(and(base, isNull(items.value), sql`${items.status} not in ('retired', 'lost')`))
        .orderBy(asc(items.name))
        .limit(50);
      // the landed cost split into what was paid for: price, shipping, taxes (each converted at its item's rate)
      const [parts] = await db
        .select({
          price: sql<string>`coalesce(sum(${items.unitPrice} * ${items.fxRate}), 0)`,
          shipping: sql<string>`coalesce(sum(${items.shipping} * ${items.fxRate}), 0)`,
          taxes: sql<string>`coalesce(sum(${items.taxes} * ${items.fxRate}), 0)`,
        })
        .from(items)
        .where(and(base, sql`${items.value} is not null`));
      // what was paid in each currency (before conversion) and what that came to
      const byCurrency = await db
        .select({ currency: items.costCurrency, n, paid: sql<string>`coalesce(sum(${items.unitPrice} + coalesce(${items.shipping}, 0) + coalesce(${items.taxes}, 0)), 0)`, cost })
        .from(items)
        .where(and(base, sql`${items.costCurrency} is not null`))
        .groupBy(items.costCurrency);
      // installation costs of the items the caller sees (and the org's own lines for admins)
      const inst = await db
        .select({ category: installationCosts.category, n, value: sql<string>`coalesce(sum(${installationCosts.value}), 0)` })
        .from(installationCosts)
        .leftJoin(items, eq(items.id, installationCosts.itemId))
        .where(and(eq(installationCosts.organizationId, ctx.orgId), ctx.rights.orgAdmin && !ctx.slice ? undefined : and(sql`${installationCosts.itemId} is not null`, visible(ctx))))
        .groupBy(installationCosts.category);
      const docsRows = (await db.select({ teamId: documents.teamId, kind: documents.kind, amount: documents.amount }).from(documents).where(eq(documents.organizationId, ctx.orgId))).filter((d) => canSee(ctx, d.teamId));
      const [noInvoice] = await db
        .select({ n, cost })
        .from(items)
        .where(and(base, sql`${items.value} is not null`, sql`not exists (select 1 from ${documentItems} di join ${documents} d on d.id = di.document_id where di.item_id = ${items.id} and d.kind = 'invoice')`));
      const total = num(tot?.cost);
      return {
        currency: await currency(ctx.orgId),
        totals: { items: tot?.n ?? 0, priced: tot?.priced ?? 0, cost: total, average: tot?.avg === null || tot?.avg === undefined ? null : Number(tot.avg) },
        // in service = in stock + in use + installed + maintenance; written off = lost + retired
        inService: byStatus.filter((r) => !["lost", "retired"].includes(r.status)).reduce((s, r) => s + num(r.cost), 0),
        writtenOff: byStatus.filter((r) => ["lost", "retired"].includes(r.status)).reduce((s, r) => s + num(r.cost), 0),
        byStatus: ITEM_STATUSES.map((st) => {
          const r = byStatus.find((x) => x.status === st);
          return { status: st, n: r?.n ?? 0, priced: r?.priced ?? 0, cost: num(r?.cost) };
        }),
        byKind: (["device", "equipment", "other"] as const).map((k) => {
          const r = byKind.find((x) => x.kind === k);
          return { kind: k, n: r?.n ?? 0, priced: r?.priced ?? 0, cost: num(r?.cost) };
        }),
        byCategory: byCategory.map((r) => ({ ...r, cost: num(r.cost) })),
        byTeam: byTeamRows.map((r) => ({ teamId: r.teamId, name: r.teamId ? (teamNames.get(r.teamId) ?? null) : null, n: r.n, priced: r.priced, cost: num(r.cost) })),
        byPlace: byPlace.map((r) => ({ ...r, cost: num(r.cost) })),
        byMonth: byMonth.map((r) => ({ ...r, cost: num(r.cost) })),
        unpriced: unpricedRows,
        unpricedTotal: (tot?.n ?? 0) - (tot?.priced ?? 0),
        parts: { price: num(parts?.price), shipping: num(parts?.shipping), taxes: num(parts?.taxes) },
        byCurrency: byCurrency.map((r) => ({ currency: r.currency!, n: r.n, paid: num(r.paid), cost: num(r.cost) })),
        installation: { total: inst.reduce((s, r) => s + num(r.value), 0), byCategory: INSTALL_COST_CATEGORIES.map((c) => ({ category: c, n: inst.find((r) => r.category === c)?.n ?? 0, value: num(inst.find((r) => r.category === c)?.value) })) },
        documents: {
          n: docsRows.length,
          invoices: docsRows.filter((d) => d.kind === "invoice").length,
          invoiced: docsRows.filter((d) => d.kind === "invoice").reduce((s, d) => s + num(d.amount), 0),
          pricedWithoutInvoice: { n: noInvoice?.n ?? 0, cost: num(noInvoice?.cost) },
        },
      };
    },
    { params: t.Object({ org: t.String() }), query: t.Object({ team: t.Optional(t.String()) }), detail: { summary: "Inventory cost KPIs", tags: ["inventory"] } },
  )
  // ---------------------------------------------------------------- exchange rate (a suggestion for the forms)
  .get(
    "/api/orgs/:org/inventory/fx",
    async ({ request, params, query, set }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const base = await currency(ctx.orgId);
      try {
        const r = await ptaxRate(query.currency, base, query.date);
        return { from: query.currency, to: base, rate: r.rate, date: r.date, source: "ptax" as const };
      } catch (err) {
        return fail(set, 502, `couldn't get the PTAX rate: ${(err as Error).message}`);
      }
    },
    { params: t.Object({ org: t.String() }), query: t.Object({ currency: currencyT, date: dateT }), detail: { summary: "Exchange rate on a date (PTAX)", tags: ["inventory"] } },
  )
  // ---------------------------------------------------------------- one item's cost
  .put(
    "/api/orgs/:org/inventory/items/:id/cost",
    async ({ request, params, body, set }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      if (!UUID.test(params.id)) return fail(set, 404, "not found");
      const [row] = await db.select({ id: items.id, teamId: items.teamId, status: items.status, acquiredAt: items.acquiredAt }).from(items).where(and(eq(items.organizationId, ctx.orgId), eq(items.id, params.id)));
      if (!row || !canSee(ctx, row.teamId)) return fail(set, 404, "not found");
      if (!canEdit(ctx, row.teamId)) return fail(set, 403, "only org owners/admins and the team's leads can set its items' costs");
      const day = body.acquiredAt ?? row.acquiredAt ?? null;
      const base = await currency(ctx.orgId);
      const fx = await resolveRate(body.currency, base, day, body.fxRate);
      if ("error" in fx) return fail(set, 400, fx.error);
      const c = landedCost({ unitPrice: body.unitPrice, shipping: body.shipping ?? 0, taxLines: body.taxLines as TaxLine[], fxRate: fx.rate });
      await db.transaction(async (tx) => {
        await tx
          .update(items)
          .set({
            costCurrency: body.currency,
            unitPrice: money(body.unitPrice),
            shipping: body.shipping === null || body.shipping === undefined ? null : money(body.shipping),
            taxLines: body.taxLines as TaxLine[],
            taxes: money(c.taxes),
            fxRate: String(fx.rate),
            fxSource: fx.source,
            fxDate: fx.date,
            value: money(c.base),
            ...(body.acquiredAt !== undefined ? { acquiredAt: body.acquiredAt } : {}),
            updatedAt: new Date(),
          })
          .where(eq(items.id, row.id));
        await tx.insert(movements).values({ organizationId: ctx.orgId, itemId: row.id, kind: "edit", fromStatus: row.status, toStatus: row.status, note: `cost: ${money(c.total)} ${body.currency}${body.currency !== base ? ` × ${fx.rate} = ${money(c.base)} ${base}` : ""}`, byUserId: ctx.userId });
      });
      return { cost: { ...c, currency: body.currency, base, fxSource: fx.source, fxDate: fx.date } };
    },
    {
      params: t.Object({ org: t.String(), id: t.String() }),
      body: t.Object({
        currency: currencyT,
        unitPrice: t.Number({ minimum: 0, maximum: 999_999_999_999 }),
        shipping: t.Optional(t.Union([t.Number({ minimum: 0, maximum: 999_999_999_999 }), t.Null()])),
        taxLines: t.Array(taxLineT, { maxItems: 20 }),
        acquiredAt: t.Optional(t.Union([dateT, t.Null()])),
        fxRate: t.Optional(t.Union([t.Number({ exclusiveMinimum: 0, maximum: 1_000_000 }), t.Null()])),
      }),
      detail: { summary: "Set one item's cost (currency, price, shipping, taxes, rate)", tags: ["inventory"] },
    },
  )
  .delete(
    "/api/orgs/:org/inventory/items/:id/cost",
    async ({ request, params, set }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      if (!UUID.test(params.id)) return fail(set, 404, "not found");
      const [row] = await db.select({ id: items.id, teamId: items.teamId, status: items.status }).from(items).where(and(eq(items.organizationId, ctx.orgId), eq(items.id, params.id)));
      if (!row || !canSee(ctx, row.teamId)) return fail(set, 404, "not found");
      if (!canEdit(ctx, row.teamId)) return fail(set, 403, "only org owners/admins and the team's leads can set its items' costs");
      await db.transaction(async (tx) => {
        await tx.update(items).set({ costCurrency: null, unitPrice: null, shipping: null, taxLines: [], taxes: null, fxRate: null, fxSource: null, fxDate: null, value: null, updatedAt: new Date() }).where(eq(items.id, row.id));
        await tx.insert(movements).values({ organizationId: ctx.orgId, itemId: row.id, kind: "edit", fromStatus: row.status, toStatus: row.status, note: "cost cleared", byUserId: ctx.userId });
      });
      return { ok: true };
    },
    { params: t.Object({ org: t.String(), id: t.String() }) },
  )
  // ---------------------------------------------------------------- installation costs
  .get(
    "/api/orgs/:org/inventory/installation-costs",
    async ({ request, params, query, set }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      if ((query.item && !UUID.test(query.item)) || (query.asset && !UUID.test(query.asset))) return fail(set, 400, "item / asset are ids");
      const rows = await db
        .select({ cost: installationCosts, itemTeam: items.teamId, itemName: items.name, itemCode: items.code })
        .from(installationCosts)
        .leftJoin(items, eq(items.id, installationCosts.itemId))
        .where(and(eq(installationCosts.organizationId, ctx.orgId), query.item ? eq(installationCosts.itemId, query.item) : undefined, query.asset ? eq(installationCosts.assetId, query.asset) : undefined))
        .orderBy(desc(installationCosts.incurredOn), desc(installationCosts.createdAt))
        .limit(500);
      return {
        currency: await currency(ctx.orgId),
        costs: rows
          .filter((r) => (r.cost.itemId ? canSee(ctx, r.itemTeam ?? null) : ctx.rights.orgAdmin))
          .map((r) => ({ ...r.cost, item: r.cost.itemId ? { id: r.cost.itemId, name: r.itemName, code: r.itemCode } : null, canEdit: r.cost.itemId ? canEdit(ctx, r.itemTeam ?? null) : ctx.rights.orgAdmin })),
      };
    },
    { params: t.Object({ org: t.String() }), query: t.Object({ item: t.Optional(t.String()), asset: t.Optional(t.String()) }) },
  )
  .post(
    "/api/orgs/:org/inventory/installation-costs",
    async ({ request, params, body, set }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      let assetId = body.assetId ?? null;
      if (body.itemId) {
        const [it] = await db.select({ teamId: items.teamId, assetId: items.assetId }).from(items).where(and(eq(items.organizationId, ctx.orgId), eq(items.id, body.itemId)));
        if (!it || !canSee(ctx, it.teamId)) return fail(set, 404, "item not found");
        if (!canEdit(ctx, it.teamId)) return fail(set, 403, "only org owners/admins and the team's leads record its installation costs");
        assetId = assetId ?? it.assetId;
      } else if (!ctx.rights.orgAdmin) return fail(set, 403, "an installation cost without an item is recorded by org owners/admins");
      if (!assetId && !body.itemId) return fail(set, 400, "say where it was installed (assetId) or which item (itemId)");
      let assetName: string | null = null;
      if (assetId) {
        const [a] = await db.select({ name: assets.asset_name }).from(assets).where(and(eq(assets.organization_id, ctx.orgId), eq(assets.id, assetId)));
        if (!a) return fail(set, 400, "that place / point / equipment isn't part of this organization");
        assetName = a.name;
      }
      const base = await currency(ctx.orgId);
      const fx = await resolveRate(body.currency, base, body.incurredOn, body.fxRate);
      if ("error" in fx) return fail(set, 400, fx.error);
      const value = Math.round(body.amount * fx.rate * 100) / 100;
      const [row] = await db
        .insert(installationCosts)
        .values({ organizationId: ctx.orgId, itemId: body.itemId ?? null, assetId, assetName, incurredOn: body.incurredOn, category: body.category, description: body.description?.trim() || null, currency: body.currency, amount: money(body.amount), fxRate: String(fx.rate), fxSource: fx.source, fxDate: fx.date, value: money(value), createdBy: ctx.userId })
        .returning();
      set.status = 201;
      return { cost: row };
    },
    {
      params: t.Object({ org: t.String() }),
      body: t.Object({
        itemId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
        assetId: t.Optional(t.Union([t.String({ format: "uuid" }), t.Null()])),
        incurredOn: dateT,
        category: oneOf(INSTALL_COST_CATEGORIES),
        description: t.Optional(t.Union([t.String({ maxLength: 300 }), t.Null()])),
        currency: currencyT,
        amount: t.Number({ minimum: 0, maximum: 999_999_999_999 }),
        fxRate: t.Optional(t.Union([t.Number({ exclusiveMinimum: 0, maximum: 1_000_000 }), t.Null()])),
      }),
      detail: { summary: "Record an installation cost", tags: ["inventory"] },
    },
  )
  .delete(
    "/api/orgs/:org/inventory/installation-costs/:id",
    async ({ request, params, set }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const [r] = await db.select({ id: installationCosts.id, itemTeam: items.teamId, itemId: installationCosts.itemId }).from(installationCosts).leftJoin(items, eq(items.id, installationCosts.itemId)).where(and(eq(installationCosts.organizationId, ctx.orgId), eq(installationCosts.id, params.id)));
      if (!r) return fail(set, 404, "not found");
      if (r.itemId ? !canEdit(ctx, r.itemTeam ?? null) : !ctx.rights.orgAdmin) return fail(set, 403, "you may not delete this cost");
      await db.delete(installationCosts).where(eq(installationCosts.id, r.id));
      return { ok: true };
    },
    { params: idParam },
  )
  // ---------------------------------------------------------------- the installation report
  .get(
    "/api/orgs/:org/inventory/reports/installations",
    async ({ request, params, query, set }) => {
      const ctx = await access(request, set, params.org, query.team);
      if ("error" in ctx) return ctx;
      const base = await currency(ctx.orgId);
      if (query.place && !UUID.test(query.place)) return fail(set, 400, "place is an id");
      // the place and everything in it (assets.ancestors), or every place
      const inPlace = query.place ? sql`(${assets.id} = ${query.place} or ${query.place}::uuid = any(${assets.ancestors}))` : undefined;
      const placeRow = query.place ? (await db.select({ id: assets.id, name: assets.asset_name }).from(assets).where(and(eq(assets.organization_id, ctx.orgId), eq(assets.id, query.place))))[0] : null;
      if (query.place && !placeRow) return fail(set, 404, "place not found");
      const itemRows = await db
        .select({
          id: items.id, code: items.code, name: items.name, category: items.category, assetId: items.assetId, place: assets.asset_name, placeCode: assets.code,
          currency: items.costCurrency, unitPrice: items.unitPrice, shipping: items.shipping, taxes: items.taxes, fxRate: items.fxRate, fxSource: items.fxSource, fxDate: items.fxDate, value: items.value, acquiredAt: items.acquiredAt,
        })
        .from(items)
        .innerJoin(assets, eq(assets.id, items.assetId))
        .where(and(eq(items.organizationId, ctx.orgId), visible(ctx), eq(items.status, "installed"), inPlace))
        .orderBy(asc(assets.asset_name), asc(items.name));
      const costRows = (
        await db
          .select({ cost: installationCosts, itemTeam: items.teamId, itemName: items.name, itemCode: items.code, assetCode: assets.code })
          .from(installationCosts)
          .leftJoin(items, eq(items.id, installationCosts.itemId))
          .leftJoin(assets, eq(assets.id, installationCosts.assetId))
          .where(and(eq(installationCosts.organizationId, ctx.orgId), query.place ? inPlace : undefined))
          .orderBy(asc(installationCosts.incurredOn))
      ).filter((r) => (r.cost.itemId ? canSee(ctx, r.itemTeam ?? null) && (!ctx.slice || ctx.slice.includes(r.itemTeam ?? "")) : ctx.rights.orgAdmin && !ctx.slice));
      const itemsTotal = itemRows.reduce((s, r) => s + num(r.value), 0);
      const installTotal = costRows.reduce((s, r) => s + num(r.cost.value), 0);
      // per place: what is installed there + what installing cost
      const byPlace = new Map<string, { assetId: string | null; place: string; items: number; unpriced: number; itemsValue: number; installValue: number }>();
      const slot = (id: string | null, name: string | null) => {
        const k = id ?? `name:${name ?? "-"}`;
        if (!byPlace.has(k)) byPlace.set(k, { assetId: id, place: name ?? "—", items: 0, unpriced: 0, itemsValue: 0, installValue: 0 });
        return byPlace.get(k)!;
      };
      for (const r of itemRows) {
        const p = slot(r.assetId, r.place);
        p.items++;
        if (r.value === null) p.unpriced++;
        p.itemsValue += num(r.value);
      }
      for (const r of costRows) slot(r.cost.assetId, r.cost.assetName).installValue += num(r.cost.value);
      const report = {
        currency: base,
        place: placeRow,
        totals: { items: itemRows.length, unpriced: itemRows.filter((r) => r.value === null).length, itemsValue: itemsTotal, installValue: installTotal, total: itemsTotal + installTotal },
        byPlace: [...byPlace.values()].sort((a, b) => b.itemsValue + b.installValue - (a.itemsValue + a.installValue)),
        items: itemRows.map((r) => ({ ...r, unitPrice: r.unitPrice === null ? null : num(r.unitPrice), shipping: r.shipping === null ? null : num(r.shipping), taxes: r.taxes === null ? null : num(r.taxes), fxRate: r.fxRate === null ? null : num(r.fxRate), value: r.value === null ? null : num(r.value) })),
        installationCosts: costRows.map((r) => ({ ...r.cost, assetCode: r.assetCode, amount: num(r.cost.amount), fxRate: num(r.cost.fxRate), value: num(r.cost.value), item: r.cost.itemId ? { id: r.cost.itemId, name: r.itemName, code: r.itemCode } : null })),
      };
      if (query.format !== "csv") return report;
      // one CSV: the items, then the installation costs, both in the org's currency at the rates recorded
      const q = (v: unknown) => (v === null || v === undefined ? "" : /[",\n;]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
      const lines = [
        ["type", "place_code", "place", "code", "name", "date", "currency", "unit_price", "shipping", "taxes", "amount", "fx_rate", "fx_source", "fx_date", `value_${base}`].join(","),
        ...report.items.map((r) => ["item", r.placeCode, r.place, r.code, r.name, r.acquiredAt, r.currency, r.unitPrice, r.shipping, r.taxes, "", r.fxRate, r.fxSource, r.fxDate, r.value].map(q).join(",")),
        ...report.installationCosts.map((r) => [`installation:${r.category}`, r.assetCode, r.assetName, r.item?.code, r.description ?? r.item?.name, r.incurredOn, r.currency, "", "", "", r.amount, r.fxRate, r.fxSource, r.fxDate, r.value].map(q).join(",")),
      ];
      const name = `installations-${(placeRow?.name ?? "all").replace(/[^\w.-]+/g, "_")}.csv`;
      return new Response("﻿" + lines.join("\n") + "\n", { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"` } });
    },
    { params: t.Object({ org: t.String() }), query: t.Object({ place: t.Optional(t.String()), format: t.Optional(t.String()), team: t.Optional(t.String()) }), detail: { summary: "Installation financial report", tags: ["inventory"] } },
  )
  // ---------------------------------------------------------------- documents
  .get(
    "/api/orgs/:org/inventory/documents",
    async ({ request, params, query, set }) => {
      const ctx = await access(request, set, params.org, query.team);
      if ("error" in ctx) return ctx;
      if (query.item && !UUID.test(query.item)) return fail(set, 400, "item is an item id");
      const where = query.item ? inArray(documents.id, db.select({ id: documentItems.documentId }).from(documentItems).where(eq(documentItems.itemId, query.item))) : undefined;
      return { documents: await listDocs(ctx, where), currency: await currency(ctx.orgId) };
    },
    { params: t.Object({ org: t.String() }), query: t.Object({ item: t.Optional(t.String()), team: t.Optional(t.String()) }) },
  )
  .post(
    "/api/orgs/:org/inventory/documents",
    async ({ request, params, query, set }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const kind = (query.kind ?? "invoice") as DocumentKind;
      if (!DOCUMENT_KINDS.includes(kind)) return fail(set, 400, `kind is ${DOCUMENT_KINDS.join(", ")}`);
      const linked = await linkable(ctx, (query.items ?? "").split(",").filter(Boolean));
      const teamId = linked.find((l) => l.teamId)?.teamId ?? null;
      // a document for items goes with their team; one with no items is the org's (owners/admins) or the uploader's team items
      if (linked.length ? !linked.every((l) => canEdit(ctx, l.teamId)) : !ctx.rights.orgAdmin) return fail(set, 403, "you may attach documents only to items you may edit");
      const len = Number(request.headers.get("content-length") ?? 0);
      if (len > DOC_MAX) return fail(set, 413, "a file of at most 10 MB");
      const buf = Buffer.from(await request.arrayBuffer());
      if (!buf.length || buf.length > DOC_MAX) return fail(set, 413, "a file of at most 10 MB");
      const mime = sniffDocument(buf);
      if (!mime) return fail(set, 415, "PDF, PNG, JPEG or WebP");
      const amount = query.amount ? Number(query.amount) : null;
      if (amount !== null && !(Number.isFinite(amount) && amount >= 0)) return fail(set, 400, "amount is a number");
      if (query.issuedOn && !/^\d{4}-\d{2}-\d{2}$/.test(query.issuedOn)) return fail(set, 400, "issuedOn is YYYY-MM-DD");
      const fileName = (query.fileName ?? "").replace(/[\\/\r\n"]/g, "_").slice(0, 200) || (mime === "application/pdf" ? "document.pdf" : "document");
      const id = await db.transaction(async (tx) => {
        const [d] = await tx
          .insert(documents)
          .values({
            organizationId: ctx.orgId,
            teamId,
            kind,
            number: query.number?.trim() || null,
            supplier: query.supplier?.trim() || null,
            issuedOn: query.issuedOn || null,
            amount: amount === null ? null : amount.toFixed(2),
            fileName,
            mime,
            bytes: buf.length,
            sha256: createHash("sha256").update(buf).digest("hex"),
            data: buf,
            createdBy: ctx.userId,
          })
          .returning({ id: documents.id });
        if (linked.length) await tx.insert(documentItems).values(linked.map((l) => ({ organizationId: ctx.orgId, documentId: d!.id, itemId: l.id })));
        return d!.id;
      });
      const [doc] = await listDocs(ctx, eq(documents.id, id));
      return { document: doc };
    },
    {
      params: t.Object({ org: t.String() }),
      query: t.Object({
        kind: t.Optional(t.String()),
        fileName: t.Optional(t.String({ maxLength: 300 })),
        number: t.Optional(t.String({ maxLength: 100 })),
        supplier: t.Optional(t.String({ maxLength: 200 })),
        issuedOn: t.Optional(t.String()),
        amount: t.Optional(t.String()),
        items: t.Optional(t.String({ maxLength: 20_000 })),
      }),
      parse: "none",
      detail: { summary: "Upload a document (invoice, warranty, manual)", tags: ["inventory"] },
    },
  )
  .get(
    "/api/orgs/:org/inventory/documents/:id/file",
    async ({ request, params, query, set }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const d = await oneDoc(ctx, params.id);
      if (!d) return fail(set, 404, "not found");
      const [f] = await db.select({ data: documents.data, sha: documents.sha256 }).from(documents).where(eq(documents.id, d.id));
      const etag = `"${f!.sha.slice(0, 32)}"`;
      const name = encodeURIComponent(d.fileName);
      const headers = {
        etag,
        "content-type": d.mime,
        "content-disposition": `${query.download ? "attachment" : "inline"}; filename*=UTF-8''${name}`,
        "cache-control": "private, max-age=86400",
        "x-content-type-options": "nosniff",
        // a PDF opens in the browser's own viewer; nothing in the file may run as this origin
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; object-src 'self'; sandbox",
      };
      if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
      return new Response(new Uint8Array(f!.data), { headers });
    },
    { params: idParam, query: t.Object({ download: t.Optional(t.String()) }) },
  )
  .patch(
    "/api/orgs/:org/inventory/documents/:id",
    async ({ request, params, body, set }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const d = await oneDoc(ctx, params.id);
      if (!d) return fail(set, 404, "not found");
      if (!canEdit(ctx, d.teamId) && d.createdBy !== ctx.userId) return fail(set, 403, "you may not change this document");
      const add = await linkable(ctx, body.addItems ?? []);
      if (!add.every((l) => canEdit(ctx, l.teamId))) return fail(set, 403, "you may attach documents only to items you may edit");
      const patch: Partial<typeof documents.$inferInsert> = {};
      if (body.kind !== undefined) patch.kind = body.kind;
      if (body.number !== undefined) patch.number = body.number?.trim() || null;
      if (body.supplier !== undefined) patch.supplier = body.supplier?.trim() || null;
      if (body.issuedOn !== undefined) patch.issuedOn = body.issuedOn;
      if (body.amount !== undefined) patch.amount = body.amount === null ? null : body.amount.toFixed(2);
      await db.transaction(async (tx) => {
        if (Object.keys(patch).length) await tx.update(documents).set(patch).where(eq(documents.id, d.id));
        if (add.length) await tx.insert(documentItems).values(add.map((l) => ({ organizationId: ctx.orgId, documentId: d.id, itemId: l.id }))).onConflictDoNothing();
        const rm = (body.removeItems ?? []).filter((x) => UUID.test(x));
        if (rm.length) await tx.delete(documentItems).where(and(eq(documentItems.documentId, d.id), inArray(documentItems.itemId, rm)));
      });
      const [doc] = await listDocs(ctx, eq(documents.id, d.id));
      return { document: doc };
    },
    {
      params: idParam,
      body: t.Object({
        kind: t.Optional(oneOf(DOCUMENT_KINDS)),
        number: nullableStr(100),
        supplier: nullableStr(200),
        issuedOn: t.Optional(t.Union([t.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }), t.Null()])),
        amount: t.Optional(t.Union([t.Number({ minimum: 0, maximum: 999_999_999_999 }), t.Null()])),
        addItems: t.Optional(t.Array(t.String(), { maxItems: 500 })),
        removeItems: t.Optional(t.Array(t.String(), { maxItems: 500 })),
      }),
    },
  )
  .delete(
    "/api/orgs/:org/inventory/documents/:id",
    async ({ request, params, set }) => {
      const ctx = await access(request, set, params.org);
      if ("error" in ctx) return ctx;
      const d = await oneDoc(ctx, params.id);
      if (!d) return fail(set, 404, "not found");
      if (!canEdit(ctx, d.teamId) && d.createdBy !== ctx.userId) return fail(set, 403, "you may not delete this document");
      await db.delete(documents).where(eq(documents.id, d.id));
      return { ok: true };
    },
    { params: idParam },
  );
