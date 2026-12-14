import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, ExternalLink, FileText, Link2, Trash2, Unlink, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DOCUMENT_KINDS, DOC_MAX, documentUrl, documentsQuery, lookup, uploadDocument, whCall, type DocumentKind, type InvDocument, type Item } from "@/lib/inventory";
import { fmtDate, fmtMoney, fmtNumber, t } from "@/i18n";
import { field, input, label } from "./ItemForm";

// D98: invoices, warranties and manuals -- files kept in Postgres with the items they cover
// (apps/api/src/routes/inventory-costs.ts). The item sheet shows one item's; the Documents tab, every one.

const fmtBytes = (b: number) => (b >= 1_048_576 ? `${fmtNumber(b / 1_048_576, { maximumFractionDigits: 1 })} MB` : `${fmtNumber(Math.ceil(b / 1024))} kB`);

function UploadForm({ org, items, onDone }: { org: string; items: string[]; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<DocumentKind>("invoice");
  const [number, setNumber] = useState("");
  const [supplier, setSupplier] = useState("");
  const [issuedOn, setIssuedOn] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="grid gap-3 rounded-xl border bg-muted/30 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!file) return;
        if (file.size > DOC_MAX) return setError(t("inventory.docs.tooBig"));
        setBusy(true);
        setError(null);
        uploadDocument(org, file, { kind, number, supplier, issuedOn, amount, items })
          .then(onDone)
          .catch((err: Error) => setError(err.message))
          .finally(() => setBusy(false));
      }}
    >
      <label className={field}>
        <span className={label}>{t("inventory.docs.file")}</span>
        <input type="file" required accept="application/pdf,image/png,image/jpeg,image/webp" className="text-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={field}>
          <span className={label}>{t("inventory.docs.kindLabel")}</span>
          <select className={input} value={kind} onChange={(e) => setKind(e.target.value as DocumentKind)}>
            {DOCUMENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`inventory.docs.kind.${k}`)}
              </option>
            ))}
          </select>
        </label>
        <label className={field}>
          <span className={label}>{t("inventory.docs.number")}</span>
          <input className={input} maxLength={100} value={number} onChange={(e) => setNumber(e.target.value)} />
        </label>
        <label className={field}>
          <span className={label}>{t("inventory.docs.supplier")}</span>
          <input className={input} maxLength={200} value={supplier} onChange={(e) => setSupplier(e.target.value)} />
        </label>
        <label className={field}>
          <span className={label}>{t("inventory.docs.issuedOn")}</span>
          <input type="date" className={input} value={issuedOn} onChange={(e) => setIssuedOn(e.target.value)} />
        </label>
        <label className={field}>
          <span className={label}>{t("inventory.docs.amount")}</span>
          <input type="number" min={0} step="0.01" inputMode="decimal" className={input} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
      </div>
      {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">{error}</p>}
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={busy || !file}>
          <Upload /> {busy ? t("inventory.docs.uploading") : t("inventory.docs.upload")}
        </Button>
      </div>
    </form>
  );
}

function DocLine({ d, currency, children }: { d: InvDocument; currency: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
      <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="rounded bg-muted px-1.5 text-xs">{t(`inventory.docs.kind.${d.kind}`)}</span>
          <span className="font-medium">{[d.number, d.supplier].filter(Boolean).join(" · ") || d.fileName}</span>
          {d.amount !== null && <span className="tabular-nums">{fmtMoney(d.amount, currency)}</span>}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {[d.issuedOn ? fmtDate(`${d.issuedOn}T12:00:00`) : null, d.fileName, fmtBytes(d.bytes)].filter(Boolean).join(" · ")}
        </div>
        {children}
      </div>
      <a className="inline-flex items-center gap-1 text-xs text-primary hover:underline" href={documentUrl(d)} target="_blank" rel="noreferrer">
        <ExternalLink className="size-3.5" /> {t("inventory.docs.open")}
      </a>
      <a className="inline-flex items-center gap-1 text-xs text-primary hover:underline" href={documentUrl(d, true)}>
        <Download className="size-3.5" /> {t("inventory.docs.download")}
      </a>
    </div>
  );
}

// One item's documents, in its sheet: attach a new one, open, unlink.
export function ItemDocuments({ org, item, currency }: { org: string; item: Item; currency: string }) {
  const qc = useQueryClient();
  const q = useQuery(documentsQuery(org, item.id));
  const [adding, setAdding] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["inventory", org] });
  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("inventory.docs.forItem")}</h3>
        {item.canEdit && (
          <Button size="sm" variant="outline" onClick={() => setAdding(!adding)}>
            <Upload /> {t("inventory.docs.upload")}
          </Button>
        )}
      </div>
      {adding && (
        <UploadForm
          org={org}
          items={[item.id]}
          onDone={() => {
            setAdding(false);
            void refresh();
          }}
        />
      )}
      <div className="mt-2 grid gap-2">
        {q.data?.documents.map((d) => (
          <DocLine key={d.id} d={d} currency={currency}>
            {d.items.length > 1 && <div className="text-xs text-muted-foreground">{t("inventory.docs.covers")}: {t("inventory.docs.itemsN", { n: d.items.length })}</div>}
            {d.canEdit && (
              <button type="button" className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-destructive" onClick={() => void whCall(org, "PATCH", `/documents/${d.id}`, { removeItems: [item.id] }).then(refresh)}>
                <Unlink className="size-3" /> {t("inventory.docs.remove")}
              </button>
            )}
          </DocLine>
        ))}
        {q.isSuccess && q.data.documents.length === 0 && !adding && <p className="text-sm text-muted-foreground">{t("inventory.docs.noneForItem")}</p>}
      </div>
    </section>
  );
}

// Every document the caller may see: search, add one (linked to items later), link items by number/serial/QR.
export function DocumentsTab({ org, canUpload, onOpenItem }: { org: string; canUpload: boolean; onOpenItem: (id: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery(documentsQuery(org));
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["inventory", org] });
  const currency = q.data?.currency ?? "BRL";
  const list = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data?.documents ?? []).filter((d) => !s || [d.number, d.supplier, d.fileName].some((x) => x?.toLowerCase().includes(s)));
  }, [q.data, search]);

  async function link(d: InvDocument, code: string) {
    setMsg(null);
    const hits = await lookup(org, code);
    if (!hits.length) return setMsg(t("inventory.docs.linkNone"));
    await whCall(org, "PATCH", `/documents/${d.id}`, { addItems: hits.map((h) => h.id) });
    void refresh();
  }

  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">{t("inventory.docs.lead")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <input type="search" className={`${input} h-10 max-w-md flex-1`} placeholder={t("inventory.docs.search")} aria-label={t("inventory.docs.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
        {canUpload && (
          <Button className="h-10" onClick={() => setAdding(!adding)}>
            <Upload /> {t("inventory.docs.upload")}
          </Button>
        )}
      </div>
      {adding && (
        <UploadForm
          org={org}
          items={[]}
          onDone={() => {
            setAdding(false);
            void refresh();
          }}
        />
      )}
      {msg && <p className="text-sm text-muted-foreground">{msg}</p>}
      <div className="grid gap-2">
        {list.map((d) => (
          <DocLine key={d.id} d={d} currency={currency}>
            <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
              <span className="text-muted-foreground">{t("inventory.docs.covers")}:</span>
              {d.items.length === 0 && <span className="text-muted-foreground italic">{t("inventory.docs.noItems")}</span>}
              {d.items.map((it) => (
                <button key={it.id} type="button" className="rounded border px-1.5 hover:bg-muted" onClick={() => onOpenItem(it.id)}>
                  {it.code ?? it.name}
                </button>
              ))}
            </div>
            {d.canEdit && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <LinkBox onLink={(code) => void link(d, code).catch((e: Error) => setMsg(e.message))} />
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-destructive"
                  onClick={() => window.confirm(t("inventory.docs.deleteConfirm", { name: d.fileName })) && void whCall(org, "DELETE", `/documents/${d.id}`).then(refresh)}
                >
                  <Trash2 className="size-3" /> {t("inventory.docs.delete")}
                </button>
              </div>
            )}
          </DocLine>
        ))}
        {q.isSuccess && list.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">{t("inventory.docs.empty")}</p>}
      </div>
    </div>
  );
}

function LinkBox({ onLink }: { onLink: (code: string) => void }) {
  const [code, setCode] = useState("");
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (code.trim()) onLink(code.trim());
        setCode("");
      }}
    >
      <input className="h-7 w-48 rounded border bg-background px-2 text-xs" placeholder={t("inventory.docs.linkPh")} aria-label={t("inventory.docs.linkItem")} value={code} onChange={(e) => setCode(e.target.value)} />
      <Button type="submit" size="sm" variant="ghost" className="h-7 text-xs">
        <Link2 className="size-3" /> {t("inventory.docs.linkItem")}
      </Button>
    </form>
  );
}
