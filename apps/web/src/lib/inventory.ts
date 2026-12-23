import { queryOptions } from "@tanstack/react-query";
import { API_URL, apiFetch } from "./api";
import { withTeam } from "./team-search";
import type { CostCurrency, InstallCostCategory, TaxLine } from "@zc8/types";

// Inventory API (apps/api/src/routes/inventory.ts; DECISIONS.md D39, renamed D81).
export const ITEM_STATUSES = ["in_stock", "in_use", "installed", "maintenance", "lost", "retired"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];
// D93: storage only -- places (sites, buildings, rooms...) come from Places (Overview.places).
export const LOCATION_KINDS = ["cabinet", "shelf", "bin", "other"] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];
export type Action = "check_out" | "return" | "move" | "audit" | "install" | "maintenance" | "retire" | "lost" | "found";

export type Location = { id: string; teamId: string | null; parentId: string | null; placeId: string | null; kind: LocationKind; name: string; code: string | null; canEdit: boolean };
// D93: a place (Places) or an equipment asset, as Inventory's pickers see them
export type PlaceNode = { id: string; name: string; code: string | null; kind: string | null; category: "place" | "supply" | "meter" | "vehicle" | "equipment"; parentId: string | null; ancestors: string[]; mobile: boolean; teamId: string | null; utility?: string | null };
export type Team = { id: string; slug: string; name: string };
export type Overview = {
  settings: { codePrefix: string; codeDigits: number; nextSeq: number; numbering: "auto" | "external"; currency: CostCurrency };
  orgAdmin: boolean;
  editTeams: string[];
  memberTeams: string[];
  teams: Team[];
  locations: Location[];
  places: PlaceNode[];
  equipment: PlaceNode[];
  counts: Record<ItemStatus, number>;
  overdue: number;
  slice: string | null;
  me: string;
};
export type Item = {
  id: string;
  teamId: string | null;
  code: string | null; // null = to be labeled (D86: a device's item in an org with external numbering)
  name: string;
  category: string | null;
  manufacturer: string | null;
  model: string | null;
  serialNumber: string | null;
  rfidEpc: string | null;
  status: ItemStatus;
  locationId: string | null;
  holderUserId: string | null;
  holderName: string | null;
  holder: string | null;
  dueAt: string | null;
  deviceId: string | null;
  device: { id: string; label: string; model: string | null } | null;
  // D126: what it is -- a device, equipment or another thing; its type (shared list) and supply; equipment's points
  equipmentId: string | null;
  kind: ItemKind;
  type: string | null;
  utility: "energy" | "water" | "gas" | null;
  points: { id: string; name: string; utility: "energy" | "water" | "gas" | null; meters: { id: string; label: string; model: string }[] }[];
  onIt: { id: string; label: string; model: string }[];
  // D128: the measurement points it measures ("QGBT-A › Energy") -- a device's attributed sensors, a meter's point
  measures: { id: string; name: string; utility: "energy" | "water" | "gas" | null; measure: "consumption" | "condition" }[];
  assetId: string | null;
  assetName: string | null;
  acquiredAt: string | null;
  value: string | null; // D98: landed cost in the org's currency
  costCurrency: CostCurrency | null;
  unitPrice: string | null;
  shipping: string | null;
  taxLines: TaxLine[];
  taxes: string | null;
  fxRate: string | null;
  fxSource: "ptax" | "manual" | null;
  fxDate: string | null;
  notes: string | null;
  overdue: boolean;
  canEdit: boolean;
  createdAt: string;
  updatedAt: string;
};
export type Movement = {
  id: string;
  kind: "created" | "edit" | Action;
  fromStatus: ItemStatus | null;
  toStatus: ItemStatus | null;
  fromLocationId: string | null;
  toLocationId: string | null;
  holder: string | null;
  dueAt: string | null;
  note: string | null;
  by: string | null;
  at: string;
};
// D128: what a thing is (the API derives it from the tree category)
export type ItemKind = "device" | "meter" | "vehicle" | "equipment" | "other";
// supply points have no item (D129): they are Places' (What's here), not a kind of the Inventory list
export const ITEM_KINDS: ItemKind[] = ["device", "meter", "vehicle", "equipment", "other"];

export type ItemFilter = { q?: string; status?: string; team?: string; location?: string; holder?: string; overdue?: boolean; kind?: ItemKind };

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `${res.status}`);
  return res.json() as Promise<T>;
}
export const whBase = (org: string) => `${API_URL}/api/orgs/${org}/inventory`;

export const overviewQuery = (org: string, slice?: string) =>
  queryOptions({ queryKey: ["inventory", org, slice ?? "", "overview"], queryFn: async () => json<Overview>(await apiFetch(withTeam(whBase(org), slice))) });

export const itemsQuery = (org: string, slice: string | undefined, f: ItemFilter) =>
  queryOptions({
    queryKey: ["inventory", org, slice ?? "", "items", f],
    queryFn: async () => {
      const q = new URLSearchParams();
      if (f.q) q.set("q", f.q);
      if (f.status) q.set("status", f.status);
      if (f.team) q.set("team", f.team);
      if (f.location) q.set("location", f.location);
      if (f.holder) q.set("holder", f.holder);
      if (f.overdue) q.set("overdue", "1");
      if (f.kind) q.set("kind", f.kind);
      if (slice) q.set("slice", slice);
      return json<{ items: Item[] }>(await apiFetch(`${whBase(org)}/items?${q}`));
    },
    placeholderData: (prev) => prev,
  });

export const itemQuery = (org: string, id: string) =>
  queryOptions({ queryKey: ["inventory", org, "item", id], queryFn: async () => json<{ item: Item; movements: Movement[] }>(await apiFetch(`${whBase(org)}/items/${id}`)) });

export const peopleQuery = (org: string) =>
  queryOptions({ queryKey: ["inventory", org, "people"], queryFn: async () => (await json<{ people: { id: string; name: string }[] }>(await apiFetch(`${whBase(org)}/people`))).people, staleTime: 300_000 });
export const devicesQuery = (org: string) =>
  queryOptions({
    queryKey: ["inventory", org, "devices"],
    queryFn: async () => (await json<{ devices: { id: string; label: string; model: string | null; kind: string; serial: string | null }[] }>(await apiFetch(`${whBase(org)}/devices`))).devices,
  });
export const assetsQuery = (org: string) =>
  queryOptions({ queryKey: ["inventory", org, "assets"], queryFn: async () => (await json<{ assets: { id: string; name: string; type: string | null }[] }>(await apiFetch(`${whBase(org)}/assets`))).assets, staleTime: 300_000 });

export async function lookup(org: string, code: string) {
  return (await json<{ items: Item[] }>(await apiFetch(`${whBase(org)}/lookup?code=${encodeURIComponent(code)}`))).items;
}

export async function whCall<T = unknown>(org: string, method: string, path: string, body?: unknown): Promise<T> {
  return json<T>(await apiFetch(`${whBase(org)}${path}`, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined }));
}

// D98: costs and documents (apps/api/src/routes/inventory-costs.ts)
export type CostRow = { n: number; priced: number; cost: number };
export type Costs = {
  currency: string;
  totals: { items: number; priced: number; cost: number; average: number | null };
  inService: number;
  writtenOff: number;
  byStatus: (CostRow & { status: ItemStatus })[];
  byKind: (CostRow & { kind: "device" | "equipment" | "other" })[];
  byCategory: (CostRow & { category: string | null })[];
  byTeam: (CostRow & { teamId: string | null; name: string | null })[];
  byPlace: { assetId: string; name: string; n: number; cost: number }[];
  byMonth: { month: string; n: number; cost: number }[];
  unpriced: { id: string; code: string | null; name: string; category: string | null; model: string | null; status: ItemStatus }[];
  unpricedTotal: number;
  parts: { price: number; shipping: number; taxes: number };
  byCurrency: { currency: CostCurrency; n: number; paid: number; cost: number }[];
  installation: { total: number; byCategory: { category: InstallCostCategory; n: number; value: number }[] };
  documents: { n: number; invoices: number; invoiced: number; pricedWithoutInvoice: { n: number; cost: number } };
};
export type InstallCost = {
  id: string;
  itemId: string | null;
  assetId: string | null;
  assetName: string | null;
  incurredOn: string;
  category: InstallCostCategory;
  description: string | null;
  currency: CostCurrency;
  amount: string | number;
  fxRate: string | number;
  fxSource: "ptax" | "manual";
  fxDate: string | null;
  value: string | number;
  item: { id: string; name: string; code: string | null } | null;
  canEdit?: boolean;
};
export type InstallReport = {
  currency: CostCurrency;
  place: { id: string; name: string } | null;
  totals: { items: number; unpriced: number; itemsValue: number; installValue: number; total: number };
  byPlace: { assetId: string | null; place: string; items: number; unpriced: number; itemsValue: number; installValue: number }[];
  items: { id: string; code: string | null; name: string; place: string; currency: CostCurrency | null; unitPrice: number | null; shipping: number | null; taxes: number | null; fxRate: number | null; fxSource: string | null; fxDate: string | null; value: number | null; acquiredAt: string | null }[];
  installationCosts: InstallCost[];
};
export const installCostsQuery = (org: string, item: string) =>
  queryOptions({ queryKey: ["inventory", org, "install-costs", item], queryFn: async () => json<{ costs: InstallCost[]; currency: CostCurrency }>(await apiFetch(`${whBase(org)}/installation-costs?item=${item}`)) });
export const reportQuery = (org: string, place: string, slice?: string) =>
  queryOptions({ queryKey: ["inventory", org, slice ?? "", "report", place], queryFn: async () => json<InstallReport>(await apiFetch(withTeam(`${whBase(org)}/reports/installations${place ? `?place=${place}` : ""}`, slice))) });
export const reportCsvUrl = (org: string, place: string) => `${whBase(org)}/reports/installations?format=csv${place ? `&place=${place}` : ""}`;
// The PTAX rate of a date into the org's currency (a suggestion: the form keeps it editable).
export async function fxRate(org: string, currency: CostCurrency, date: string) {
  return json<{ rate: number; date: string; to: CostCurrency }>(await apiFetch(`${whBase(org)}/fx?currency=${currency}&date=${date}`));
}
export const DOCUMENT_KINDS = ["invoice", "warranty", "manual", "other"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export type InvDocument = {
  id: string;
  teamId: string | null;
  kind: DocumentKind;
  number: string | null;
  supplier: string | null;
  issuedOn: string | null;
  amount: string | null;
  fileName: string;
  mime: string;
  bytes: number;
  url: string;
  items: { id: string; name: string; code: string | null }[];
  canEdit: boolean;
  createdAt: string;
};
export const DOC_MAX = 10 * 1024 * 1024;

export const costsQuery = (org: string, slice?: string) =>
  queryOptions({ queryKey: ["inventory", org, slice ?? "", "costs"], queryFn: async () => json<Costs>(await apiFetch(withTeam(`${whBase(org)}/costs`, slice))) });
export const documentsQuery = (org: string, item?: string) =>
  queryOptions({
    queryKey: ["inventory", org, "documents", item ?? ""],
    queryFn: async () => json<{ documents: InvDocument[]; currency: string }>(await apiFetch(`${whBase(org)}/documents${item ? `?item=${item}` : ""}`)),
  });
export type DocumentMeta = { kind: DocumentKind; number?: string; supplier?: string; issuedOn?: string; amount?: string; items?: string[] };
export async function uploadDocument(org: string, file: File, meta: DocumentMeta) {
  const q = new URLSearchParams({ kind: meta.kind, fileName: file.name });
  for (const k of ["number", "supplier", "issuedOn", "amount"] as const) if (meta[k]) q.set(k, meta[k]!);
  if (meta.items?.length) q.set("items", meta.items.join(","));
  return json<{ document: InvDocument }>(await apiFetch(`${whBase(org)}/documents?${q}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file }));
}
export const documentUrl = (d: InvDocument, download = false) => `${API_URL}${d.url}${download ? "?download=1" : ""}`;
// The item's QR link: this origin + /w/{id as 32 hex} (routes/w.$id.tsx resolves it after sign-in).
export const itemLink = (id: string) => `${window.location.origin}/w/${id.replaceAll("-", "")}`;

// "Campus > Bloco H > Almoxarifado > Prateleira A"
type PathNode = { name: string; parentId: string | null };

// Storage and places in one index: a top-level storage spot's parent is its place, so paths read
// "Campus › Bloco H › Almoxarifado › Shelf A".
export function locationIndex(ov: Pick<Overview, "locations" | "places" | "equipment">): Map<string, PathNode & Partial<Location>> {
  const m = new Map<string, PathNode & Partial<Location>>();
  for (const p of [...ov.places, ...ov.equipment]) m.set(p.id, { name: p.name, parentId: p.parentId });
  for (const l of ov.locations) m.set(l.id, { ...l, parentId: l.parentId ?? l.placeId });
  return m;
}

export function locationPath(locs: Map<string, PathNode>, id: string | null, max = 8): string {
  const parts: string[] = [];
  for (let cur = id ? locs.get(id) : undefined, n = 0; cur && n < max; cur = cur.parentId ? locs.get(cur.parentId) : undefined, n++) parts.unshift(cur.name);
  return parts.join(" › ");
}

// Depth-first by path, so a <select> reads like a tree.
export function sortedLocations(list: Location[], locs: Map<string, PathNode>) {
  return [...list].sort((a, b) => locationPath(locs, a.id).localeCompare(locationPath(locs, b.id)));
}
