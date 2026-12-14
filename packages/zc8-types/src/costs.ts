// D98: what one inventory item (or one installation) cost, in its purchase currency and in the org's base currency.
// The API stores what this computes; the web's forms preview it with the same function.
//
//   subtotal = unit price + shipping                       (the customs value: what percentage taxes apply to)
//   taxes    = sum of the tax lines: "percent" lines on the subtotal, "amount" lines as they are (each rounded to cents)
//   total    = subtotal + taxes                             (in the purchase currency)
//   base     = total x exchange rate                        (in the org's currency; the rate of the acquisition date)
export const COST_CURRENCIES = ["BRL", "USD", "EUR"] as const;
export type CostCurrency = (typeof COST_CURRENCIES)[number];
export const CURRENCY_SYMBOL: Record<CostCurrency, string> = { BRL: "R$", USD: "US$", EUR: "€" };

export type TaxLine = { name: string; kind: "percent" | "amount"; value: number };
export const INSTALL_COST_CATEGORIES = ["labor", "materials", "travel", "other"] as const;
export type InstallCostCategory = (typeof INSTALL_COST_CATEGORIES)[number];

const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function landedCost(c: { unitPrice: number; shipping?: number | null; taxLines?: TaxLine[] | null; fxRate?: number | null }) {
  const subtotal = cents(c.unitPrice + (c.shipping ?? 0));
  const lines = (c.taxLines ?? []).map((l) => ({ ...l, amount: cents(l.kind === "percent" ? (subtotal * l.value) / 100 : l.value) }));
  const taxes = cents(lines.reduce((s, l) => s + l.amount, 0));
  const total = cents(subtotal + taxes);
  const rate = c.fxRate ?? 1;
  return { subtotal, lines, taxes, total, rate, base: cents(total * rate) };
}
