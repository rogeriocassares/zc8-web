// D98: the exchange rate on a date, from Brazil's Central Bank (PTAX, the official closing rate; public API, no key,
// nothing about the org is sent). PTAX quotes BRL per unit of a foreign currency; a USD<->EUR rate is the cross of two
// PTAX rates of the same day. A weekend or holiday has no bulletin: the last business day before it is used, and returned.
// Past bulletins never change, so they are kept in process memory (a cache, not state: any replica can refetch them).
import type { CostCurrency } from "@zc8/types";

const PTAX = "https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoMoedaDia(moeda=@moeda,dataCotacao=@dataCotacao)";
type Bulletin = { cotacaoVenda: number; dataHoraCotacao: string; tipoBoletim: string };
const cache = new Map<string, { brl: number; date: string } | null>();

const iso = (d: Date) => d.toISOString().slice(0, 10);

// BRL per 1 unit of `currency` on that day's closing bulletin, or null when that day has none.
async function bulletin(currency: "USD" | "EUR", day: string, fetcher: typeof fetch): Promise<number | null> {
  const key = `${currency}:${day}`;
  if (cache.has(key)) return cache.get(key)?.brl ?? null;
  const [y, m, d] = day.split("-");
  const url = `${PTAX}?@moeda='${currency}'&@dataCotacao='${m}-${d}-${y}'&$format=json`;
  const res = await fetcher(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`PTAX answered ${res.status}`);
  const rows = ((await res.json()) as { value?: Bulletin[] }).value ?? [];
  // the closing rate when the day is closed; during the day, the latest intermediate bulletin (not cached)
  const close = rows.find((r) => r.tipoBoletim.startsWith("Fechamento"));
  const pick = close ?? rows.at(-1);
  if (!pick) {
    if (day < iso(new Date())) cache.set(key, null);
    return null;
  }
  if (close) cache.set(key, { brl: close.cotacaoVenda, date: day });
  return pick.cotacaoVenda;
}

async function brlPer(currency: CostCurrency, day: string, fetcher: typeof fetch): Promise<{ brl: number; date: string }> {
  if (currency === "BRL") return { brl: 1, date: day };
  const start = new Date(`${day}T12:00:00Z`);
  for (let back = 0; back < 10; back++) {
    const d = iso(new Date(start.getTime() - back * 86_400_000));
    const v = await bulletin(currency, d, fetcher);
    if (v !== null) return { brl: v, date: d };
  }
  throw new Error(`no PTAX rate for ${currency} in the 10 days up to ${day}`);
}

// How many `to` one `from` was worth on `day` (or the business day before it), per PTAX.
export async function ptaxRate(from: CostCurrency, to: CostCurrency, day: string, fetcher: typeof fetch = fetch): Promise<{ rate: number; date: string }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("the date is YYYY-MM-DD");
  if (day > iso(new Date())) throw new Error("there is no exchange rate for a future date");
  if (from === to) return { rate: 1, date: day };
  const a = await brlPer(from, day, fetcher);
  const b = await brlPer(to, day, fetcher);
  return { rate: Math.round((a.brl / b.brl) * 1e8) / 1e8, date: a.date < b.date ? a.date : b.date };
}
