// D125: place codes are formatted, not typed. A floor has its level; a room, zone or area its own number as written on
// the door ("308", "20", "01", an apartment "1"). Each building (or its site) picks how its floors' and rooms' codes are
// made from those, and its own code ("W", "A") is the prefix when it has one -- a lone residential building without a
// code gets floors "11" and apartments "111". Names are never parsed or normalized for this: they stay as people write them.
//
//   floor  "hundreds"  W300 (level 3), W000 (ground), WS100 (basement 1)
//          "level"     W-3, W-0, W-S1                     (no building code: 3, 0, S1)
//          "none"      no code
//   room   "door"      W-308, U-20 -- the number as written (no building code: 308)
//          "floorUnit" the floor's level + the unit: floor 11, apartment 1 -> A-111 (no building code: 111)
//          "none"      no code
// A code typed by hand always wins; the formatted one is a suggestion that follows the fields while nobody overrides it.
export const FLOOR_CODE_FORMATS = ["hundreds", "level", "none"] as const;
export const ROOM_CODE_FORMATS = ["door", "floorUnit", "none"] as const;
export type FloorCodeFormat = (typeof FLOOR_CODE_FORMATS)[number];
export type RoomCodeFormat = (typeof ROOM_CODE_FORMATS)[number];
export type PlaceNumbering = { floor: FloorCodeFormat; room: RoomCodeFormat };
export const PLACE_NUMBERING_DEFAULT: PlaceNumbering = { floor: "level", room: "door" };

// A room's number as stored: letters and digits only, upper case ("3-08" -> "308", "a1" -> "A1").
export const placeNumber = (raw: string | null | undefined): string | null => {
  const n = (raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  return n || null;
};

const lv = (level: number) => (level < 0 ? `S${-level}` : String(level));
const prefixed = (building: string | null, rest: string) => (building ? `${building}-${rest}` : rest);

export function formatPlaceCode(
  numbering: PlaceNumbering,
  kind: string,
  at: { building: string | null; level: number | null; number: string | null },
): string | null {
  const b = at.building || null;
  if (kind === "floor") {
    if (at.level === null || at.level === undefined) return null;
    if (numbering.floor === "hundreds") return `${b ?? ""}${at.level < 0 ? `S${-at.level}00` : String(at.level * 100).padStart(3, "0")}`;
    if (numbering.floor === "level") return prefixed(b, lv(at.level));
    return null;
  }
  if (kind === "room" || kind === "zone" || kind === "area") {
    const n = placeNumber(at.number);
    if (!n) return null;
    if (numbering.room === "door") return prefixed(b, n);
    if (numbering.room === "floorUnit") return prefixed(b, `${at.level !== null && at.level !== undefined ? lv(at.level) : ""}${n}`);
    return null;
  }
  return null;
}

// What a place's formatted code is made from, read from the tree: the nearest building (else site) gives the prefix and
// the numbering (the nearest one that set it, else the default); the nearest floor gives the level.
export type CodePlace = { id: string; kind: string; parentId: string | null; code: string | null; level: number | null; number: string | null; numbering: PlaceNumbering | null };
export function formattedCode(places: readonly CodePlace[], id: string, override?: Partial<CodePlace>): string | null {
  const byId = new Map(places.map((p) => [p.id, p]));
  const self = { ...(byId.get(id) ?? ({ id, kind: "", parentId: null, code: null, level: null, number: null, numbering: null } as CodePlace)), ...override };
  let building: string | null | undefined;
  let numbering: PlaceNumbering | null = null;
  let level: number | null = self.kind === "floor" ? self.level : null;
  for (let cur = self.parentId ? byId.get(self.parentId) : undefined, i = 0; cur && i < 12; cur = cur.parentId ? byId.get(cur.parentId) : undefined, i++) {
    if (cur.kind === "floor" && level === null && self.kind !== "floor") level = cur.level;
    if ((cur.kind === "building" || cur.kind === "site") && building === undefined) building = cur.code;
    if ((cur.kind === "building" || cur.kind === "site") && !numbering && cur.numbering) numbering = cur.numbering;
  }
  return formatPlaceCode(numbering ?? PLACE_NUMBERING_DEFAULT, self.kind, { building: building ?? null, level, number: self.number });
}
