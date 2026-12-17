// D125: place codes formatted from a floor's level and a room's number, per building; codes follow a change of format
// while nobody typed them by hand.
import { describe, expect, test } from "bun:test";
import { formatPlaceCode, formattedCode, type CodePlace } from "@zc8/types";

const H = { floor: "hundreds", room: "door" } as const;
const R = { floor: "level", room: "floorUnit" } as const;

describe("place code formats", () => {
  test("hundreds floors, door-number rooms (W300, W-308, U-20, U-01)", () => {
    expect(formatPlaceCode(H, "floor", { building: "W", level: 3, number: null })).toBe("W300");
    expect(formatPlaceCode(H, "floor", { building: "W", level: 0, number: null })).toBe("W000");
    expect(formatPlaceCode(H, "floor", { building: "W", level: -1, number: null })).toBe("WS100");
    expect(formatPlaceCode(H, "room", { building: "W", level: 3, number: "308" })).toBe("W-308");
    expect(formatPlaceCode(H, "room", { building: "U", level: 2, number: "20" })).toBe("U-20");
    expect(formatPlaceCode(H, "room", { building: "U", level: 0, number: "01" })).toBe("U-01");
  });
  test("residential: floor number, floor + apartment; the building's code only when it has one", () => {
    expect(formatPlaceCode(R, "floor", { building: null, level: 11, number: null })).toBe("11");
    expect(formatPlaceCode(R, "room", { building: null, level: 11, number: "1" })).toBe("111");
    expect(formatPlaceCode(R, "room", { building: "A", level: 1, number: "11" })).toBe("A-111");
    expect(formatPlaceCode(R, "floor", { building: "B", level: 2, number: null })).toBe("B-2");
  });
  test("none = no code; a room without a number has none", () => {
    expect(formatPlaceCode({ floor: "none", room: "none" }, "floor", { building: "W", level: 3, number: null })).toBeNull();
    expect(formatPlaceCode(H, "room", { building: "W", level: 3, number: null })).toBeNull();
  });
  test("from the tree: the nearest building's code and numbering, the room's floor level", () => {
    const tree: CodePlace[] = [
      { id: "s", kind: "site", parentId: null, code: null, level: null, number: null, numbering: R },
      { id: "w", kind: "building", parentId: "s", code: "W", level: null, number: null, numbering: H },
      { id: "f3", kind: "floor", parentId: "w", code: null, level: 3, number: null, numbering: null },
      { id: "r", kind: "room", parentId: "f3", code: null, level: null, number: "308", numbering: null },
      { id: "a", kind: "building", parentId: "s", code: "A", level: null, number: null, numbering: null },
      { id: "a11", kind: "floor", parentId: "a", code: null, level: 11, number: null, numbering: null },
      { id: "ap", kind: "room", parentId: "a11", code: null, level: null, number: "1", numbering: null },
    ];
    expect(formattedCode(tree, "f3")).toBe("W300");
    expect(formattedCode(tree, "r")).toBe("W-308");
    // building A sets nothing: the site's residential numbering
    expect(formattedCode(tree, "a11")).toBe("A-11");
    expect(formattedCode(tree, "ap")).toBe("A-111");
    expect(formattedCode(tree, "r", { number: "309" })).toBe("W-309");
  });
});

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("codes follow a building's numbering", () => {
  test("formatted codes move, a typed one stays", async () => {
    const { ownerDb } = await import("../src/db/client");
    const { assets } = await import("../src/db/schema");
    const { placeDetails } = await import("../src/db/buildings/schema");
    const { organization } = await import("../src/db/auth/schema");
    const { registerPlace } = await import("../src/places/register");
    const { codeTree, followCodes } = await import("../src/places/numbering");
    const { eq } = await import("drizzle-orm");
    class Done extends Error {}
    const [org] = await ownerDb.select({ id: organization.id }).from(organization).limit(1);
    if (!org) return;
    try {
      await ownerDb.transaction(async (tx) => {
        const orgId = org.id;
        const b = await registerPlace(tx as never, { orgId, kind: "building", name: "Bloco ZQ (test D125)", code: "ZQ" });
        const f = await registerPlace(tx as never, { orgId, kind: "floor", name: "3º andar", code: "ZQ300", parentId: b.id });
        const r = await registerPlace(tx as never, { orgId, kind: "room", name: "Sala 308", code: "ZQ-308", parentId: f.id });
        const typed = await registerPlace(tx as never, { orgId, kind: "room", name: "Copa", code: "ZQ-COPA", parentId: f.id });
        await tx.insert(placeDetails).values([
          { assetId: b.id, organizationId: orgId, numbering: { floor: "hundreds", room: "door" } },
          { assetId: f.id, organizationId: orgId, level: 3 },
          { assetId: r.id, organizationId: orgId, number: "308" },
          { assetId: typed.id, organizationId: orgId, number: "1" },
        ]);
        const before = await codeTree(tx as never, orgId);
        await tx.update(placeDetails).set({ numbering: { floor: "level", room: "floorUnit" } }).where(eq(placeDetails.assetId, b.id));
        expect(await followCodes(tx as never, orgId, before, b.id)).toBe(2);
        const code = async (id: string) => (await tx.select({ c: assets.code }).from(assets).where(eq(assets.id, id)))[0]?.c;
        expect(await code(f.id)).toBe("ZQ-3");
        expect(await code(r.id)).toBe("ZQ-3308");
        expect(await code(typed.id)).toBe("ZQ-COPA");
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    }
  });
});
