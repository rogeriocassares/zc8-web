// Inventory costs and documents (D98): what a file really is, and documents kept as bytea with their item links.
import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { sniffDocument } from "../src/routes/inventory-costs";

describe("document type comes from the bytes", () => {
  test("PDF and images are accepted", () => {
    expect(sniffDocument(Buffer.from("%PDF-1.7\n%âãÏÓ\n"))).toBe("application/pdf");
    expect(sniffDocument(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))).toBe("image/png");
    expect(sniffDocument(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe("image/jpeg");
    expect(sniffDocument(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]))).toBe("image/webp");
  });
  test("anything else is refused, whatever its name says", () => {
    expect(sniffDocument(Buffer.from("<html><script>alert(1)</script>"))).toBeNull();
    expect(sniffDocument(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffDocument(Buffer.from("PK\x03\x04"))).toBeNull();
    expect(sniffDocument(Buffer.alloc(0))).toBeNull();
  });
});

// Against the local database, inside a transaction that is always rolled back.
const url = process.env.DATABASE_URL;
describe.skipIf(!url)("documents in Postgres", () => {
  test("bytes round-trip; links follow the item; an org's documents are hidden from another org", async () => {
    const db = new SQL(url!, { max: 1 });
    class Done extends Error {}
    try {
      await db.begin(async (tx) => {
        const [org] = await tx`select id from auth.organization limit 1`;
        if (!org) throw new Done();
        const [item] = await tx`insert into inventory.items (organization_id, name, value) values (${org.id}, 'test item (D98)', 1234.5) returning id`;
        const file = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from(crypto.getRandomValues(new Uint8Array(4096)))]);
        const [doc] = await tx`insert into inventory.documents (organization_id, kind, file_name, mime, bytes, sha256, data, amount)
          values (${org.id}, 'invoice', 'nf.pdf', 'application/pdf', ${file.length}, 'x', ${file}, 1234.5) returning id`;
        await tx`insert into inventory.document_items (organization_id, document_id, item_id) values (${org.id}, ${doc.id}, ${item.id})`;
        const [back] = await tx`select data from inventory.documents where id = ${doc.id}`;
        expect(Buffer.from(back.data).equals(file)).toBe(true);

        // RLS: as the tenant role for another org, the document isn't there
        await tx`set local role zc8_tenant`;
        await tx`select set_config('app.org', ${"00000000-0000-7000-8000-000000000000"}, true)`;
        expect((await tx`select id from inventory.documents where id = ${doc.id}`).length).toBe(0);
        await tx`select set_config('app.org', ${org.id}, true)`;
        expect((await tx`select id from inventory.documents where id = ${doc.id}`).length).toBe(1);
        await tx`reset role`;

        // deleting the item drops the link, not the invoice (it may cover other items)
        await tx`delete from inventory.items where id = ${item.id}`;
        expect((await tx`select 1 from inventory.document_items where document_id = ${doc.id}`).length).toBe(0);
        expect((await tx`select 1 from inventory.documents where id = ${doc.id}`).length).toBe(1);
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await db.close();
    }
  });
});

// The KPI route end to end against the local database, as an org admin (the access check is mocked; RLS is not
// involved because the test pool is the owner).
describe.skipIf(!url)("cost KPIs", () => {
  test("totals add up and every breakdown is present", async () => {
    const { mock } = await import("bun:test");
    const real = await import("../src/routes/inventory");
    const pg = new SQL(url!, { max: 1 });
    const [org] = await pg`select id, slug from auth.organization limit 1`;
    const [sum] = await pg`select count(*)::int n, count(value)::int priced, coalesce(sum(value), 0)::float8 cost from inventory.items where organization_id = ${org.id}`;
    await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    mock.module("../src/routes/inventory", () => ({
      ...real,
      access: async () => ({ orgId: org.id, orgSlug: org.slug, userId: "00000000-0000-7000-8000-000000000001", rights: { orgAdmin: true, member: new Set(), lead: new Set() }, slice: null }),
    }));
    const { inventoryCostRoutes } = await import("../src/routes/inventory-costs");
    const res = await inventoryCostRoutes.handle(new Request(`http://localhost/api/orgs/${org.slug}/inventory/costs`));
    expect(res.status).toBe(200);
    const k = (await res.json()) as Record<string, any>;
    expect(k.totals.items).toBe(sum.n);
    expect(k.totals.priced).toBe(sum.priced);
    expect(k.totals.cost).toBeCloseTo(sum.cost, 2);
    expect(k.inService + k.writtenOff).toBeCloseTo(sum.cost, 2);
    expect(k.byStatus.reduce((s: number, r: any) => s + r.n, 0)).toBe(sum.n);
    expect(k.byKind.map((r: any) => r.kind)).toEqual(["device", "equipment", "other"]);
    for (const key of ["byCategory", "byTeam", "byPlace", "byMonth", "unpriced"]) expect(Array.isArray(k[key])).toBe(true);
    expect(typeof k.documents.pricedWithoutInvoice.n).toBe("number");
  });
});

describe("landed cost", () => {
  const { landedCost } = require("@zc8/types") as typeof import("@zc8/types");
  test("percent taxes apply to price + shipping; amounts are added; the rate converts the total", () => {
    const c = landedCost({ unitPrice: 100, shipping: 20, taxLines: [{ name: "II", kind: "percent", value: 60 }, { name: "ICMS", kind: "amount", value: 15.5 }], fxRate: 5.5 });
    expect(c.subtotal).toBe(120);
    expect(c.lines.map((l) => l.amount)).toEqual([72, 15.5]);
    expect(c.taxes).toBe(87.5);
    expect(c.total).toBe(207.5);
    expect(c.base).toBe(1141.25);
  });
  test("each line is rounded to cents; no shipping, no taxes, no rate = the price itself", () => {
    expect(landedCost({ unitPrice: 10, taxLines: [{ name: "x", kind: "percent", value: 33.333 }] }).taxes).toBe(3.33);
    expect(landedCost({ unitPrice: 99.99 }).base).toBe(99.99);
  });
});

describe("PTAX rate", () => {
  const { ptaxRate } = require("../src/inventory/fx") as typeof import("../src/inventory/fx");
  // a fake Central Bank: Friday 2026-12-04 has bulletins, the weekend none; BRL per USD 5.70, per EUR 6.20
  const fake = (async (url: string) => {
    const m = /@moeda='(\w+)'&@dataCotacao='(\d\d)-(\d\d)-(\d{4})'/.exec(decodeURIComponent(String(url)))!;
    const day = `${m[4]}-${m[2]}-${m[3]}`;
    const brl = m[1] === "USD" ? 5.7 : 6.2;
    const value = day === "2026-12-04" ? [{ cotacaoVenda: brl + 0.1, tipoBoletim: "Abertura", dataHoraCotacao: "" }, { cotacaoVenda: brl, tipoBoletim: "Fechamento PTAX", dataHoraCotacao: "" }] : [];
    return new Response(JSON.stringify({ value }));
  }) as unknown as typeof fetch;
  test("a weekend date uses Friday's closing rate, and says so", async () => {
    expect(await ptaxRate("USD", "BRL", "2026-12-06", fake)).toEqual({ rate: 5.7, date: "2026-12-04" });
  });
  test("USD to EUR is the cross of the two PTAX rates; the same currency is 1", async () => {
    expect((await ptaxRate("USD", "EUR", "2026-12-05", fake)).rate).toBeCloseTo(5.7 / 6.2, 8);
    expect((await ptaxRate("EUR", "EUR", "2026-12-05", fake)).rate).toBe(1);
  });
  test("no rate for a future date", async () => {
    expect(ptaxRate("USD", "BRL", "2999-01-01", fake)).rejects.toThrow();
  });
});

// The cost and installation routes end to end on the local database, as an org admin (access mocked). The test item is
// deleted afterwards (its installation costs with it).
describe.skipIf(!url)("item cost, installation cost and the installation report", () => {
  test("a USD item with shipping and taxes, installed with labor in BRL, adds up in the report", async () => {
    const { mock } = await import("bun:test");
    const real = await import("../src/routes/inventory");
    const pg = new SQL(url!, { max: 1 });
    const [org] = await pg`select id, slug from auth.organization limit 1`;
    const [place] = await pg`select id, asset_name from assets where organization_id = ${org.id} limit 1`;
    if (!place) return void (await pg.close({ timeout: 1 }));
    const [cur] = await pg`select coalesce((select currency from inventory.settings where organization_id = ${org.id}), 'BRL') c`;
    const [item] = await pg`insert into inventory.items (organization_id, name, status, asset_id) values (${org.id}, 'test item (D98 report)', 'installed', ${place.id}) returning id`;
    mock.module("../src/routes/inventory", () => ({
      ...real,
      access: async () => ({ orgId: org.id, orgSlug: org.slug, userId: null, rights: { orgAdmin: true, member: new Set(), lead: new Set() }, slice: null }),
    }));
    const { inventoryCostRoutes } = await import("../src/routes/inventory-costs");
    const call = (method: string, path: string, body?: unknown) =>
      inventoryCostRoutes.handle(new Request(`http://localhost/api/orgs/${org.slug}/inventory${path}`, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined }));
    try {
      const put = await call("PUT", `/items/${item.id}/cost`, { currency: "USD", unitPrice: 100, shipping: 20, taxLines: [{ name: "II", kind: "percent", value: 60 }], acquiredAt: "2026-12-04", fxRate: 5.5 });
      expect(put.status).toBe(200);
      const [saved] = await pg`select value::float8 v, taxes::float8 t, fx_source from inventory.items where id = ${item.id}`;
      expect(saved).toEqual({ v: 1056, t: 72, fx_source: "manual" }); // (100 + 20 + 72) x 5.5
      const ic = await call("POST", "/installation-costs", { itemId: item.id, incurredOn: "2026-12-05", category: "labor", description: "test", currency: cur.c, amount: 300 });
      expect(ic.status).toBe(201);
      const rep = (await (await call("GET", `/reports/installations?place=${place.id}`)).json()) as any;
      const mine = rep.items.find((r: any) => r.id === item.id);
      expect(mine.value).toBe(1056);
      expect(rep.installationCosts.some((c: any) => c.item?.id === item.id && c.value === 300)).toBe(true);
      expect(rep.totals.total).toBeCloseTo(rep.totals.itemsValue + rep.totals.installValue, 2);
      const csv = await (await call("GET", `/reports/installations?place=${place.id}&format=csv`)).text();
      expect(csv).toContain("test item (D98 report)");
      expect(csv).toContain("installation:labor");
      expect((await call("DELETE", `/items/${item.id}/cost`)).status).toBe(200);
      const [cleared] = await pg`select value, unit_price from inventory.items where id = ${item.id}`;
      expect(cleared).toEqual({ value: null, unit_price: null });
    } finally {
      await pg`delete from inventory.installation_costs where item_id = ${item.id}`;
      await pg`delete from inventory.items where id = ${item.id}`;
      await pg.close({ timeout: 1 }); // a bare close() can wait forever late in a full run (Bun SQL)
    }
  });
});
