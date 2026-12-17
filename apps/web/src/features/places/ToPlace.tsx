// Places › To place: everything that isn't anywhere yet -- equipment in no place, devices not installed -- put where it
// is. Three ways, same result: (1) suggested matches from the names, accepted together; (2) drag cards onto the tree;
// (3) select cards, then "Place here" on a node (touch, keyboard). Equipment moves through its placement (history and
// who/why kept, PUT /assets/:id/placement); devices through the one installation route (D100). Undo puts the last
// batch back where it was (nowhere).
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronRight, Cpu, Gauge, MapPin, Undo2, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { registryFetch } from "@/features/registry/api";
import { installDevice } from "@/features/registry/install";
import { suggestPlace, type MatchPlace } from "./match";
import { assetsQuery, devicesQuery, type Node } from "./to-place";
import { typeLabel } from "@/features/inventory/type-label";

type Card = { key: string; id: string; kind: "equipment" | "device"; label: string; sub: string };
type Moved = { card: Card; to: string };

// Where a card may go: equipment stands in a place or other equipment; a device is installed in a place, equipment or at a point.
const accepts = (card: Card, target: Node) => (card.kind === "equipment" ? target.category === "place" || (target.category === "equipment" && target.id !== card.id) : target.category === "place" || target.category === "equipment" || target.category === "point");

export function ToPlaceTab() {
  const qc = useQueryClient();
  const assets = useQuery(assetsQuery);
  const devices = useQuery(devicesQuery);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<{ text: string; error?: boolean }[]>([]);
  const [last, setLast] = useState<Moved[]>([]);
  const [hover, setHover] = useState<string | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set()); // suggestions unticked

  const nodes = useMemo(() => assets.data ?? [], [assets.data]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const kids = useMemo(() => {
    const m = new Map<string | null, Node[]>();
    for (const n of nodes) if (n.category === "place" || n.category === "equipment" || n.category === "point") m.set(n.parent_asset_id, [...(m.get(n.parent_asset_id) ?? []), n]);
    for (const l of m.values()) l.sort((a, b) => (a.category === b.category ? 0 : a.category === "place" ? -1 : b.category === "place" ? 1 : a.category === "equipment" ? -1 : 1) || a.asset_name.localeCompare(b.asset_name, undefined, { numeric: true }));
    return m;
  }, [nodes]);
  const metered = useMemo(() => new Set((devices.data ?? []).map((d) => d.asset_id).filter((x): x is string => !!x)), [devices.data]);

  const cards: Card[] = useMemo(
    () => [
      ...nodes.filter((n) => n.category === "equipment" && !n.parent_asset_id).map((n) => ({ key: `e:${n.id}`, id: n.id, kind: "equipment" as const, label: n.asset_name, sub: n.asset_type ? typeLabel(n.asset_type) : t("places.toPlace.equipment") })),
      ...(devices.data ?? []).filter((d) => !d.asset_id).map((d) => ({ key: `d:${d.id}`, id: d.id, kind: "device" as const, label: `${d.device_model.toUpperCase()} · ${d.serial_number ?? d.dev_eui ?? d.gateway_id ?? d.id.slice(0, 8)}`, sub: d.kind === "gateway" ? t("places.toPlace.gateway") : t("places.toPlace.device") })),
    ],
    [nodes, devices.data],
  );
  const places: MatchPlace[] = useMemo(() => nodes.filter((n) => n.category === "place").map((n) => ({ id: n.id, name: n.asset_name, code: n.code, kind: n.asset_type })), [nodes]);
  const suggestions = useMemo(() => cards.filter((c) => c.kind === "equipment").map((c) => ({ card: c, place: suggestPlace(c.label, places) })).filter((s): s is { card: Card; place: MatchPlace } => !!s.place), [cards, places]);
  const shown = q.trim() ? cards.filter((c) => `${c.label} ${c.sub}`.toLowerCase().includes(q.trim().toLowerCase())) : cards;
  const pathOf = (id: string) => {
    const out: string[] = [];
    for (let n = byId.get(id), i = 0; n && i < 20; n = n.parent_asset_id ? byId.get(n.parent_asset_id) : undefined, i++) out.unshift(n.code ? `${n.code} · ${n.asset_name}` : n.asset_name);
    return out.join(" › ");
  };

  async function place(list: { card: Card; to: string }[]) {
    if (!list.length) return;
    setBusy(true);
    const done: Moved[] = [];
    const lines: { text: string; error?: boolean }[] = [];
    for (const m of list) {
      try {
        if (m.card.kind === "equipment") await registryFetch(`/assets/${m.card.id}/placement`, { method: "PUT", body: JSON.stringify({ parent_id: m.to, note: t("places.toPlace.note") }) });
        else await installDevice(m.card.id, m.to, { note: t("places.toPlace.note") });
        done.push(m);
        lines.push({ text: `${m.card.label} → ${pathOf(m.to)}` });
      } catch (e) {
        lines.push({ text: `${m.card.label}: ${(e as Error).message}`, error: true });
      }
    }
    setLast(done);
    setLog(lines);
    setSelected(new Set());
    await qc.invalidateQueries({ queryKey: ["registry"] });
    setBusy(false);
  }
  async function undo() {
    setBusy(true);
    for (const m of last) {
      try {
        if (m.card.kind === "equipment") await registryFetch(`/assets/${m.card.id}/placement`, { method: "PUT", body: JSON.stringify({ parent_id: null, note: t("places.toPlace.undoNote") }) });
        else await installDevice(m.card.id, null, { note: t("places.toPlace.undoNote") });
      } catch {
        /* reported by the refreshed list: it stays placed */
      }
    }
    setLog([{ text: t("places.toPlace.undone", { n: last.length }) }]);
    setLast([]);
    await qc.invalidateQueries({ queryKey: ["registry"] });
    setBusy(false);
  }

  const chosen = cards.filter((c) => selected.has(c.key));
  const dropOn = (target: Node, keys: string[]) => {
    const list = cards.filter((c) => keys.includes(c.key) && accepts(c, target)).map((card) => ({ card, to: target.id }));
    void place(list);
  };

  const Tree = ({ parent, depth }: { parent: string | null; depth: number }) => (
    <ul>
      {(kids.get(parent) ?? []).map((n) => {
        const hasKids = (kids.get(n.id) ?? []).length > 0;
        const isOpen = open.has(n.id) || !!q.trim();
        const ok = chosen.length > 0 && chosen.every((c) => accepts(c, n));
        const Icon = n.category === "point" ? Gauge : n.category === "equipment" ? Wrench : MapPin;
        return (
          <li key={n.id}>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setHover(n.id);
              }}
              onDragLeave={() => setHover((h) => (h === n.id ? null : h))}
              onDrop={(e) => {
                e.preventDefault();
                setHover(null);
                const keys = (e.dataTransfer.getData("text/plain") || "").split(",").filter(Boolean);
                dropOn(n, keys);
              }}
              className={`group flex items-center gap-1.5 rounded-md py-1 pr-1 text-sm ${hover === n.id ? "bg-primary/15 ring-2 ring-primary" : "hover:bg-muted/60"}`}
              style={{ paddingLeft: 4 + depth * 16 }}
            >
              <button type="button" className="rounded p-0.5 text-muted-foreground disabled:invisible" disabled={!hasKids} onClick={() => setOpen((s) => (s.has(n.id) ? new Set([...s].filter((x) => x !== n.id)) : new Set([...s, n.id])))} aria-label={isOpen ? t("places.toPlace.collapse") : t("places.toPlace.expand")}>
                {isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              </button>
              <Icon className="size-3.5 shrink-0 text-muted-foreground" />
              {n.code && <span className="shrink-0 rounded bg-muted px-1 font-mono text-[11px] text-muted-foreground">{n.code}</span>}
              <span className="min-w-0 flex-1 truncate">{n.asset_name}</span>
              {n.category === "point" && (
                <span className={`shrink-0 text-[11px] ${metered.has(n.id) ? "text-muted-foreground" : "text-amber-700 dark:text-amber-300"}`}>{metered.has(n.id) ? t("places.toPlace.metered") : t("places.toPlace.noMeter")}</span>
              )}
              {ok && (
                <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => dropOn(n, chosen.map((c) => c.key))}>
                  {t("places.toPlace.placeHere", { n: chosen.length })}
                </Button>
              )}
            </div>
            {hasKids && isOpen && <Tree parent={n.id} depth={depth + 1} />}
          </li>
        );
      })}
    </ul>
  );

  if (assets.isPending || devices.isPending) return <p className="p-4 text-sm text-muted-foreground">{t("common.loading")}</p>;
  const todo = suggestions.filter((s) => !skip.has(s.card.key));
  return (
    <div className="grid gap-4">
      <p className="max-w-3xl text-sm text-muted-foreground">{t("places.toPlace.help")}</p>
      {(log.length > 0 || last.length > 0) && (
        <div className="flex flex-wrap items-start gap-2 rounded-lg border bg-card p-2 text-xs">
          <ul className="min-w-0 flex-1 space-y-0.5">
            {log.map((l, i) => (
              <li key={i} className={l.error ? "text-destructive" : "text-muted-foreground"}>
                {l.error ? "✕ " : "✓ "}
                {l.text}
              </li>
            ))}
          </ul>
          {last.length > 0 && (
            <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void undo()}>
              <Undo2 /> {t("places.toPlace.undo", { n: last.length })}
            </Button>
          )}
        </div>
      )}

      {suggestions.length > 0 && (
        <section className="rounded-xl border bg-card p-3 shadow-xs">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">{t("places.toPlace.suggested", { n: suggestions.length })}</h3>
            <span className="flex-1 text-xs text-muted-foreground">{t("places.toPlace.suggestedHelp")}</span>
            <Button type="button" size="sm" disabled={busy || !todo.length} onClick={() => void place(todo.map((s) => ({ card: s.card, to: s.place.id })))}>
              <Check /> {t("places.toPlace.accept", { n: todo.length })}
            </Button>
          </div>
          <ul className="grid gap-0.5 text-sm sm:grid-cols-2">
            {suggestions.map((s) => (
              <li key={s.card.key}>
                <label className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-muted/50">
                  <input type="checkbox" checked={!skip.has(s.card.key)} onChange={() => setSkip((x) => (x.has(s.card.key) ? new Set([...x].filter((k) => k !== s.card.key)) : new Set([...x, s.card.key])))} />
                  <span className="min-w-0 flex-1 truncate">
                    {s.card.label} <span className="text-muted-foreground">→ {pathOf(s.place.id)}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(16rem,22rem)_1fr]">
        <section className="rounded-xl border bg-card p-2 shadow-xs lg:max-h-[calc(100vh-16rem)] lg:overflow-y-auto">
          <div className="mb-2 flex items-center gap-2 px-1">
            <h3 className="text-sm font-semibold">{t("places.toPlace.list", { n: cards.length })}</h3>
            <span className="flex-1" />
            {selected.size > 0 && (
              <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setSelected(new Set())}>
                {t("places.toPlace.clear", { n: selected.size })}
              </button>
            )}
          </div>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("places.toPlace.search")} aria-label={t("places.toPlace.search")} className="mb-2 h-8 w-full rounded-md border bg-background px-2 text-sm" />
          {!cards.length && <p className="p-4 text-center text-sm text-muted-foreground">{t("places.toPlace.none")}</p>}
          <ul className="grid gap-1">
            {shown.map((c) => {
              const on = selected.has(c.key);
              return (
                <li key={c.key}>
                  <div
                    draggable
                    onDragStart={(e) => {
                      const keys = on ? [...selected] : [c.key];
                      e.dataTransfer.setData("text/plain", keys.join(","));
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onClick={() => setSelected((s) => (s.has(c.key) ? new Set([...s].filter((k) => k !== c.key)) : new Set([...s, c.key])))}
                    role="checkbox"
                    aria-checked={on}
                    tabIndex={0}
                    onKeyDown={(e) => (e.key === " " || e.key === "Enter") && (e.preventDefault(), setSelected((s) => (s.has(c.key) ? new Set([...s].filter((k) => k !== c.key)) : new Set([...s, c.key]))))}
                    className={`flex cursor-grab items-center gap-2 rounded-md border px-2 py-1.5 text-sm active:cursor-grabbing ${on ? "border-primary bg-primary/10" : "bg-background hover:bg-muted/50"}`}
                  >
                    {c.kind === "equipment" ? <Wrench className="size-4 shrink-0 text-muted-foreground" /> : <Cpu className="size-4 shrink-0 text-muted-foreground" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{c.label}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">{c.sub}</span>
                    </span>
                    {on && <Check className="size-4 text-primary" />}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
        <section className="rounded-xl border bg-card p-2 shadow-xs lg:max-h-[calc(100vh-16rem)] lg:overflow-y-auto">
          <h3 className="mb-1 px-1 text-sm font-semibold">{t("places.toPlace.where")}</h3>
          <p className="mb-2 px-1 text-xs text-muted-foreground">{chosen.length ? t("places.toPlace.pickTarget", { n: chosen.length }) : t("places.toPlace.dropHelp")}</p>
          <Tree parent={null} depth={0} />
        </section>
      </div>
    </div>
  );
}
