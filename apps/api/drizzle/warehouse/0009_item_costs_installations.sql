-- D98 (revised 2026-12-10): every item's cost is its own, recorded in the currency it was bought in (BRL, USD, EUR):
-- unit price, shipping and tax lines ({name, kind: percent|amount, value}; a percent applies to price + shipping), and the
-- exchange rate to the org's currency on the acquisition date (fx_source: "ptax" = Brazil's Central Bank closing rate,
-- "manual" = typed; fx_date = the bulletin the rate is from). items.value stays the landed cost in the org's currency,
-- computed by the API from these (packages/zc8-types costs.ts), so the KPIs keep summing one column.
-- installation_costs: what installing something cost (labor, materials, travel, other), each line in its own currency
-- with its rate, tied to the item installed and the place / point / equipment it went into.
ALTER TABLE "inventory"."items" ADD COLUMN IF NOT EXISTS "cost_currency" text;
--> statement-breakpoint
ALTER TABLE "inventory"."items" ADD COLUMN IF NOT EXISTS "unit_price" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "inventory"."items" ADD COLUMN IF NOT EXISTS "shipping" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "inventory"."items" ADD COLUMN IF NOT EXISTS "tax_lines" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "inventory"."items" ADD COLUMN IF NOT EXISTS "taxes" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "inventory"."items" ADD COLUMN IF NOT EXISTS "fx_rate" numeric(18, 8);
--> statement-breakpoint
ALTER TABLE "inventory"."items" ADD COLUMN IF NOT EXISTS "fx_source" text;
--> statement-breakpoint
ALTER TABLE "inventory"."items" ADD COLUMN IF NOT EXISTS "fx_date" date;
--> statement-breakpoint
ALTER TABLE "inventory"."items" DROP CONSTRAINT IF EXISTS "inventory_items_cost_currency_check";
--> statement-breakpoint
ALTER TABLE "inventory"."items" ADD CONSTRAINT "inventory_items_cost_currency_check" CHECK ("cost_currency" IS NULL OR "cost_currency" IN ('BRL', 'USD', 'EUR'));
--> statement-breakpoint
-- items priced before this (one value, no breakdown): that value becomes the unit price, in the org's currency, rate 1
UPDATE "inventory"."items" i SET "unit_price" = i."value", "taxes" = 0, "fx_rate" = 1, "fx_source" = 'manual',
  "cost_currency" = coalesce((SELECT CASE WHEN s."currency" IN ('BRL', 'USD', 'EUR') THEN s."currency" END FROM "inventory"."settings" s WHERE s."organization_id" = i."organization_id"), 'BRL')
WHERE i."value" IS NOT NULL AND i."unit_price" IS NULL;
--> statement-breakpoint
UPDATE "inventory"."settings" SET "currency" = 'BRL' WHERE "currency" NOT IN ('BRL', 'USD', 'EUR');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inventory"."installation_costs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE CASCADE,
	"item_id" uuid REFERENCES "inventory"."items"("id") ON DELETE SET NULL,
	"asset_id" uuid,
	"asset_name" text,
	"incurred_on" date NOT NULL,
	"category" text DEFAULT 'labor' NOT NULL,
	"description" text,
	"currency" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"fx_rate" numeric(18, 8) NOT NULL,
	"fx_source" text NOT NULL,
	"fx_date" date,
	"value" numeric(14, 2) NOT NULL,
	"created_by" uuid REFERENCES "auth"."user"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_installation_costs_asset_fk" FOREIGN KEY ("organization_id", "asset_id") REFERENCES "public"."assets"("organization_id", "id") ON DELETE SET NULL ("asset_id"),
	CONSTRAINT "inventory_installation_costs_category_check" CHECK ("category" IN ('labor', 'materials', 'travel', 'other')),
	CONSTRAINT "inventory_installation_costs_currency_check" CHECK ("currency" IN ('BRL', 'USD', 'EUR'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inventory_installation_costs_asset_idx" ON "inventory"."installation_costs" ("organization_id", "asset_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inventory_installation_costs_item_idx" ON "inventory"."installation_costs" ("item_id");
