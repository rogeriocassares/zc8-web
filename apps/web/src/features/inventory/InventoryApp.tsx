import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Plus, Printer, ScanLine, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { MeterModel } from "@/features/registry/meters-api";
import { AddMeterOrDevice } from "./AddMeterOrDevice";
import { ITEM_KINDS, ITEM_STATUSES, itemsQuery, locationPath, lookup, overviewQuery, type Item, type ItemFilter, type ItemKind } from "@/lib/inventory";
import { fmtDate, fmtMoney, t } from "@/i18n";
import { CostsTab } from "./Costs";
import { DocumentsTab } from "./Documents";
import { ItemForm, input } from "./ItemForm";
import { ItemSheet } from "./ItemSheet";
import { ReceiveDevice } from "./ReceiveDevice";
import { EquipmentTab, NewEquipment } from "./Equipment";
import { typeLabel } from "./type-label";
import { EQUIPMENT_TYPES } from "@zc8/types";
import { TasksTab } from "./Tasks";
import { PrintSheet } from "./Labels";
import { Locations, Settings } from "./Locations";
import { Scanner } from "./Scanner";
import { StatusBadge } from "./StatusBadge";
import { STATUS_TONE, cameraScanSupported } from "./ui";
import { meContextQuery } from "@/lib/me-context";
import { RegistryPage } from "@/features/registry/RegistryPage";

export type InventoryTab = "items" | "devices" | "equipment" | "locations" | "costs" | "documents" | "tasks" | "settings";

// D126: one Items list -- devices, equipment and other things -- with Kind / Type / Supply filters; equipment rows show
// their measurement points and what measures them, and their actions (points, move). ?tab=equipment opens it on
// Equipment grouped by place (the old Equipment tab).
// Inventory (DECISIONS.md D39, renamed D81): items with search/scan, status filters, item detail with actions and
// history, labels, storage, costs and documents (D98), the org's OpenProject tasks (D63, moved here by D110) and the
// org's numbering.
type Props = { org: string; orgName: string; team?: string; tab: InventoryTab; itemId?: string };

// D133: the Devices app is Inventory's Devices tab (its own entitlement, `devices`): an org with Devices but not
// Inventory sees only that tab. Live data is the Live app's.
export function InventoryApp(props: Props) {
  const { data: me } = useQuery(meContextQuery);
  const myOrg = me?.orgs.find((o) => o.slug === props.org);
  if (!me) return <main className="p-6 text-sm text-muted-foreground">{t("inventory.loading")}</main>;
  const hasInventory = !!myOrg?.apps.includes("inventory");
  const hasDevices = !!myOrg?.apps.includes("devices");
  const canAdmin = me.user.platformRole === "admin" || myOrg?.role === "owner" || myOrg?.role === "admin";
  const tab: InventoryTab = !hasInventory ? "devices" : props.tab === "devices" && !hasDevices ? "items" : props.tab;
  if (tab !== "devices") return <InventoryMain {...props} tab={tab} hasDevices={hasDevices} />;
  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight">{hasInventory ? t("apps.inventory") : t("apps.devices")}</h1>
          <p className="text-sm text-muted-foreground">{t("devices.help.devices")}</p>
        </div>
        {hasInventory && <InventoryNav org={props.org} tab="devices" tabs={inventoryTabs(true, canAdmin)} />}
      </header>
      <RegistryPage org={props.org} canAdmin={canAdmin} />
    </main>
  );
}

const inventoryTabs = (devices: boolean, admin: boolean): InventoryTab[] => ["items", ...(devices ? (["devices"] as const) : []), "locations", "costs", "documents", "tasks", ...(admin ? (["settings"] as const) : [])];

function InventoryNav({ org, tab, tabs }: { org: string; tab: InventoryTab; tabs: InventoryTab[] }) {
  const navigate = useNavigate();
  return (
    <nav className="flex flex-wrap rounded-lg border bg-card p-0.5 text-sm" aria-label={t("apps.inventory")}>
      {tabs.map((k) => (
        <button
          key={k}
          type="button"
          aria-current={tab === k || (k === "items" && tab === "equipment") ? "page" : undefined}
          onClick={() => void navigate({ to: "/$org/inventory", params: { org }, search: (s: Record<string, unknown>) => ({ ...s, tab: k === "items" ? undefined : k, item: undefined, device: undefined }) as never })}
          className="rounded-md px-3 py-1.5 font-medium text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground"
        >
          {t(`inventory.tabs.${k}`)}
        </button>
      ))}
    </nav>
  );
}

function InventoryMain({ org, orgName, team, tab, itemId, hasDevices }: Props & { hasDevices: boolean }) {
  const navigate = useNavigate();
  const ov = useQuery(overviewQuery(org, team));
  const [q, setQ] = useState("");
  const [applied, setApplied] = useState("");
  const [status, setStatus] = useState<string>("");
  const [teamFilter, setTeamFilter] = useState("");
  const [kind, setKind] = useState<"" | ItemKind>(tab === "equipment" ? "equipment" : "");
  const [grouped, setGrouped] = useState(tab === "equipment");
  const [typeFilter, setTypeFilter] = useState("");
  const [utilFilter, setUtilFilter] = useState("");
  const [newEquipment, setNewEquipment] = useState(false);
  // D150: Add › Meters & devices -- the pick, then the meter's or the device's form
  const [picking, setPicking] = useState(false);
  const [newMeter, setNewMeter] = useState<MeterModel | null>(null);
  const [devicePreset, setDevicePreset] = useState<{ vendor: string; code: string } | undefined>(undefined);
  const [eqMsg, setEqMsg] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const [form, setForm] = useState<{ item: Item | null } | null>(null);
  const [receiving, setReceiving] = useState(false); // D88: "Receive device" (the Devices form)
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [printing, setPrinting] = useState<Item[] | null>(null);

  const listTab = tab === "items" || tab === "equipment"; // the old Equipment tab is the list on Equipment
  const filter: ItemFilter = { q: applied || undefined, status: status === "overdue" ? undefined : status || undefined, overdue: status === "overdue", team: teamFilter || undefined, kind: kind || undefined };
  const items = useQuery({ ...itemsQuery(org, team, filter), enabled: listTab });
  const locs = useMemo(() => new Map((ov.data?.locations ?? []).map((l) => [l.id, l])), [ov.data]);
  const categories = useMemo(() => [...new Set((items.data?.items ?? []).map((i) => i.category).filter((c): c is string => !!c))].sort(), [items.data]);

  const setSearch = (patch: { tab?: InventoryTab; item?: string }) =>
    void navigate({ to: "/$org/inventory", params: { org }, search: (s: Record<string, unknown>) => ({ ...s, ...patch, tab: (patch.tab ?? s.tab) === "items" ? undefined : (patch.tab ?? s.tab) }) as never, replace: !!patch.item || patch.item === undefined });
  const openItem = (id: string | undefined) => setSearch({ item: id });

  // A scanner (keyboard wedge) or the camera gives a code: one hit opens it, else it filters.
  async function resolve(code: string) {
    setScanMsg(null);
    const raw = code.trim();
    if (!raw) {
      setApplied("");
      return;
    }
    try {
      const hits = await lookup(org, raw);
      if (hits.length === 1) {
        openItem(hits[0]!.id);
        setQ("");
        setApplied("");
        return;
      }
      setQ(raw);
      setApplied(raw);
      if (hits.length === 0 && /\/w\/[0-9a-f]{32}/i.test(raw)) setScanMsg(t("inventory.scan.notHere"));
    } catch (err) {
      setScanMsg((err as Error).message);
    }
  }

  const printItems = (list: Item[]) => {
    setPrinting(list);
    // let the sheet render, then print; clear afterwards
    setTimeout(() => {
      window.print();
      setPrinting(null);
    }, 150);
  };

  if (ov.isError) return <main className="p-6 text-sm text-destructive">{(ov.error as Error).message}</main>;
  if (!ov.data) return <main className="p-6 text-sm text-muted-foreground">{t("inventory.loading")}</main>;
  const o = ov.data;
  const canCreate = o.orgAdmin || o.editTeams.length > 0;
  const total = ITEM_STATUSES.reduce((n, s) => n + o.counts[s], 0);
  const sliceName = o.slice ? o.teams.find((tm) => tm.id === o.slice)?.name : null;
  // type and supply filter what was loaded (at most 500 rows, already narrowed by kind / status / search)
  const list = (items.data?.items ?? []).filter((i) => (!typeFilter || (typeFilter === "_none" ? !i.type : i.type === typeFilter)) && (!utilFilter || i.utility === utilFilter));
  const typesHere = [...new Set((items.data?.items ?? []).map((i) => i.type).filter((x): x is string => !!x))];
  const allSelected = list.length > 0 && list.every((i) => selected.has(i.id));

  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight">{t("apps.inventory")}</h1>
          <p className="text-sm text-muted-foreground">{sliceName ? t("inventory.sliceOf", { team: sliceName }) : t("inventory.lead")}</p>
        </div>
        <InventoryNav org={org} tab={tab} tabs={inventoryTabs(hasDevices, o.orgAdmin)} />
      </header>

      {tab === "locations" && <Locations org={org} ov={o} />}
      {tab === "settings" && o.orgAdmin && <Settings org={org} ov={o} />}
      {tab === "costs" && <CostsTab org={org} ov={o} team={team} onOpenItem={(id) => openItem(id)} />}
      {tab === "documents" && <DocumentsTab org={org} canUpload={o.orgAdmin || o.editTeams.length > 0} onOpenItem={(id) => openItem(id)} />}
      {tab === "tasks" && <TasksTab org={org} onOpenItem={(id) => openItem(id)} />}

      {listTab && (
        <>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("inventory.kind.all")}>
            {(["", ...ITEM_KINDS] as const).map((k) => (
              <button
                key={k || "all"}
                type="button"
                aria-pressed={kind === k}
                title={k ? t(`inventory.kindHelp.${k}`) : undefined}
                onClick={() => (setKind(k), k !== "equipment" && setGrouped(false))}
                className={`rounded-md border px-3 py-1 text-sm font-medium ${kind === k ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted hover:text-foreground"}`}
              >
                {t(`inventory.kind.${k || "all"}`)}
              </button>
            ))}
            {kind === "equipment" && (
              <label className="ml-2 flex items-center gap-1.5 text-sm text-muted-foreground">
                <input type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} /> {t("inventory.groupByPlace")}
              </label>
            )}
          </div>
          {kind === "equipment" && grouped ? (
            <EquipmentTab org={org} ov={o} />
          ) : (
          <>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("inventory.f.status")}>
            <Chip active={status === ""} onClick={() => setStatus("")} label={t("inventory.all")} n={total} />
            {ITEM_STATUSES.map((s) => (
              <Chip key={s} active={status === s} onClick={() => setStatus(status === s ? "" : s)} label={t(`inventory.status.${s}`)} n={o.counts[s]} tone={STATUS_TONE[s]} />
            ))}
            {o.overdue > 0 && <Chip active={status === "overdue"} onClick={() => setStatus(status === "overdue" ? "" : "overdue")} label={t("inventory.overdue")} n={o.overdue} tone="bg-red-500/15 text-red-700 dark:text-red-300" />}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <form
              className="relative min-w-[16rem] flex-1"
              onSubmit={(e) => {
                e.preventDefault();
                void resolve(q);
              }}
            >
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                className={`${input} h-10 pl-9`}
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  if (!e.target.value) setApplied("");
                }}
                placeholder={t("inventory.searchPh")}
                aria-label={t("inventory.searchPh")}
              />
            </form>
            {!o.slice && o.teams.length > 0 && (
              <select className="h-10 rounded-lg border bg-background px-2.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/40" aria-label={t("inventory.f.team")} value={teamFilter} onChange={(e) => setTeamFilter(e.target.value)}>
                <option value="">{t("inventory.allTeams")}</option>
                <option value="org">{t("inventory.orgStock")}</option>
                {o.teams.map((tm) => (
                  <option key={tm.id} value={tm.id}>
                    {tm.name}
                  </option>
                ))}
              </select>
            )}
            <select className="h-10 rounded-lg border bg-background px-2.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/40" aria-label={t("inventory.anyType")} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
              <option value="">{t("inventory.anyType")}</option>
              <option value="_none">{t("inventory.typeNone")}</option>
              {[...EQUIPMENT_TYPES.map((x) => x.code as string).filter((c) => typesHere.includes(c)), ...typesHere.filter((c) => !EQUIPMENT_TYPES.some((x) => x.code === c))].map((c) => (
                <option key={c} value={c}>
                  {typeLabel(c)}
                </option>
              ))}
            </select>
            <select className="h-10 rounded-lg border bg-background px-2.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/40" aria-label={t("inventory.anyUtility")} value={utilFilter} onChange={(e) => setUtilFilter(e.target.value)}>
              <option value="">{t("inventory.anyUtility")}</option>
              {(["energy", "water", "gas"] as const).map((u) => (
                <option key={u} value={u}>
                  {t(`inventory.utility.${u}`)}
                </option>
              ))}
            </select>
            {cameraScanSupported && (
              <Button variant="outline" className="h-10" onClick={() => setScanning(true)}>
                <ScanLine /> {t("inventory.scan.button")}
              </Button>
            )}
            {selected.size > 0 && (
              <Button variant="outline" className="h-10" onClick={() => printItems(list.filter((i) => selected.has(i.id)))}>
                <Printer /> {t("inventory.printN", { n: selected.size })}
              </Button>
            )}
            {/* D150: one Add -- Meters & devices (everything that measures: utility, vendor, model), then Others: equipment, other items */}
            {canCreate && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button className="h-10">
                      <Plus /> {t("inventory.add.button")}
                    </Button>
                  }
                />
                <DropdownMenuContent align="end" className="w-80">
                  <DropdownMenuItem onClick={() => setPicking(true)} className="flex-col items-start gap-0.5 py-2">
                    <span className="font-medium">{t("inventory.add.metersDevices")}</span>
                    <span className="text-xs text-muted-foreground">{t("inventory.add.metersDevicesHelp")}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{t("inventory.add.others")}</DropdownMenuLabel>
                    {(
                      [
                        ["equipmentOther", () => setNewEquipment(true)],
                        ["item", () => setForm({ item: null })],
                      ] as const
                    ).map(([k, go]) => (
                      <DropdownMenuItem key={k} onClick={go} className="flex-col items-start gap-0.5 py-2">
                        <span className="font-medium">{t(`inventory.add.${k}`)}</span>
                        <span className="text-xs text-muted-foreground">{t(`inventory.add.${k}Help`)}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          {scanMsg && <p className="text-sm text-muted-foreground">{scanMsg}</p>}
          {eqMsg && <p className="text-sm text-muted-foreground">{eqMsg}</p>}

          <div className="overflow-hidden rounded-2xl border bg-card shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="w-10 px-3 py-2">
                      <input
                        type="checkbox"
                        aria-label={t("inventory.selectAll")}
                        checked={allSelected}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(list.map((i) => i.id)))}
                      />
                    </th>
                    <th className="px-3 py-2 font-medium">{t("inventory.f.code")}</th>
                    <th className="px-3 py-2 font-medium">{t("inventory.f.name")}</th>
                    <th className="hidden px-3 py-2 font-medium md:table-cell">{t("inventory.measurement")}</th>
                    <th className="hidden px-3 py-2 font-medium md:table-cell">{t("inventory.f.team")}</th>
                    <th className="hidden px-3 py-2 font-medium lg:table-cell">{t("inventory.f.location")}</th>
                    <th className="hidden px-3 py-2 text-right font-medium xl:table-cell">{t("inventory.f.value")}</th>
                    <th className="px-3 py-2 font-medium">{t("inventory.f.status")}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((it) => (
                    <tr key={it.id} className="cursor-pointer border-b last:border-0 hover:bg-muted/40" onClick={() => openItem(it.id)}>
                      <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={t("inventory.select", { code: it.code ?? it.name })}
                          checked={selected.has(it.id)}
                          onChange={() =>
                            setSelected((s) => {
                              const n = new Set(s);
                              if (n.has(it.id)) n.delete(it.id);
                              else n.add(it.id);
                              return n;
                            })
                          }
                        />
                      </td>
                      <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">{it.code ?? <i className="font-sans text-muted-foreground">{t("install.toBeLabeled")}</i>}</td>
                      <td className="px-3 py-2">
                        <div className="line-clamp-1 min-w-[12rem] font-medium">{it.name}</div>
                        <div className="line-clamp-1 text-xs text-muted-foreground">
                          {[typeLabel(it.type) || it.category, it.utility && t(`inventory.utility.${it.utility}`), [it.manufacturer, it.model].filter(Boolean).join(" "), it.serialNumber && `S/N ${it.serialNumber}`, it.device && `⚡ ${it.device.label}`].filter(Boolean).join(" · ")}
                        </div>
                      </td>
                      <td className="hidden px-3 py-2 align-top text-xs md:table-cell">
                        {/* D128: what it measures, and where -- one line per measurement point; a meter also says who reads it */}
                        <div className="min-w-[12rem] space-y-0.5">
                          {it.measures.map((m) => (
                            <div key={m.id} className="line-clamp-1">
                              {m.utility && <span className="mr-1 rounded-full bg-muted px-1.5">{t(`inventory.utility.${m.utility}`)}</span>}
                              {m.name}
                              {m.measure === "condition" ? <span className="text-muted-foreground"> · {t("inventory.condition")}</span> : null}
                            </div>
                          ))}
                          {it.kind === "meter" && it.measures.length === 0 && <span className="text-amber-700 dark:text-amber-300">{t("inventory.meterNotMeasuring")}</span>}
                          {/* D150: a meter no device reads sends nothing: its reader is attached in its sheet */}
                          {it.kind === "meter" && it.onIt.length === 0 && <div className="line-clamp-1 text-amber-700 dark:text-amber-300">{t("inventory.meterNotRead")}</div>}
                          {it.kind === "meter" && it.onIt.length > 0 && <div className="line-clamp-1 text-muted-foreground">{t("inventory.readBy", { devices: it.onIt.map((m) => `${m.model.toUpperCase()} ${m.label}`).join(", ") })}</div>}
                          {it.kind !== "meter" && it.measures.length === 0 && <span className="text-muted-foreground">—</span>}
                        </div>
                      </td>
                      <td className="hidden px-3 py-2 whitespace-nowrap text-muted-foreground md:table-cell">{it.teamId ? (o.teams.find((tm) => tm.id === it.teamId)?.name ?? "—") : t("inventory.orgStock")}</td>
                      <td className="hidden px-3 py-2 text-muted-foreground lg:table-cell">
                        <div className="max-w-[18rem] truncate" title={locationPath(locs, it.locationId)}>
                          {locationPath(locs, it.locationId) || "—"}
                        </div>
                      </td>
                      <td className="hidden px-3 py-2 text-right whitespace-nowrap tabular-nums xl:table-cell">{it.value === null ? <span className="text-muted-foreground">—</span> : fmtMoney(it.value, o.settings.currency)}</td>
                      <td className="px-3 py-2">
                        <StatusBadge status={it.status} overdue={it.overdue} />
                        {(it.holder || it.assetName) && (
                          <div className="mt-0.5 truncate text-xs text-muted-foreground">
                            {it.status === "installed" ? it.assetName : it.holder}
                            {it.dueAt && it.status !== "installed" ? ` · ${fmtDate(it.dueAt)}` : ""}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {items.isSuccess && list.length === 0 && <p className="p-8 text-center text-sm text-muted-foreground">{applied || status || teamFilter || kind || typeFilter || utilFilter ? t("inventory.noMatch") : t("inventory.empty")}</p>}
            {items.isPending && <p className="p-8 text-center text-sm text-muted-foreground">{t("inventory.loading")}</p>}
            {list.length >= 500 && <p className="border-t p-2 text-center text-xs text-muted-foreground">{t("inventory.capped")}</p>}
          </div>
          </>
          )}
        </>
      )}
      {newEquipment && <NewEquipment org={org} ov={o} mode="other" onClose={() => setNewEquipment(false)} onDone={(m) => (setNewEquipment(false), setEqMsg(m), void items.refetch())} />}
      {picking && (
        <AddMeterOrDevice
          onClose={() => setPicking(false)}
          onPick={(p) => {
            setPicking(false);
            if (p.kind === "meter") setNewMeter(p.model);
            else {
              setDevicePreset({ vendor: p.vendor, code: p.code });
              setReceiving(true);
            }
          }}
        />
      )}
      {newMeter && <NewEquipment key={newMeter.code} org={org} ov={o} meterModel={newMeter} onClose={() => setNewMeter(null)} onDone={(m) => (setNewMeter(null), setEqMsg(m), void items.refetch())} />}

      {/* one sheet at a time: two open modal sheets fight over clicks (the edit form's Save / Delete stopped answering) */}
      {itemId && !form && (
        <ItemSheet
          org={org}
          ov={o}
          id={itemId}
          onClose={() => openItem(undefined)}
          onEdit={(it) => setForm({ item: it })}
          onPrint={(it) => printItems([it])}
        />
      )}
      {receiving && (
        <ReceiveDevice
          org={org}
          ov={o}
          preset={devicePreset}
          onClose={() => (setReceiving(false), setDevicePreset(undefined))}
          onDone={(msg) => {
            setReceiving(false);
            setDevicePreset(undefined);
            setScanMsg(msg);
          }}
        />
      )}
      {form && (
        <ItemForm
          org={org}
          ov={o}
          item={form.item}
          categories={categories}
          onClose={() => setForm(null)}
          onDeleted={() => (setForm(null), openItem(undefined))}
          onSaved={(it) => {
            setForm(null);
            openItem(it.id);
          }}
        />
      )}
      {scanning && (
        <Scanner
          onClose={() => setScanning(false)}
          onCode={(code) => {
            setScanning(false);
            void resolve(code);
          }}
        />
      )}
      {printing && <PrintSheet items={printing} orgName={orgName} />}
    </main>
  );
}

function Chip({ active, onClick, label, n, tone }: { active: boolean; onClick: () => void; label: string; n: number; tone?: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-sm transition-colors hover:bg-muted aria-pressed:border-primary aria-pressed:ring-2 aria-pressed:ring-primary/20"
    >
      {label}
      <span className={`rounded-full px-1.5 text-xs font-medium tabular-nums ${tone ?? "bg-muted text-muted-foreground"}`}>{n}</span>
    </button>
  );
}
