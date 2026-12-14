-- D98: what things cost, and the papers that prove it.
-- (1) items.value is the item's purchase cost (unchanged column); the org says in which currency (settings.currency).
-- (2) documents: invoices, warranties, manuals -- PDFs or images kept in Postgres as bytea (same as Facilities photos
-- and floor plans: one backup, row-level security, no second store), at most 10 MB each. One invoice usually covers
-- several items, so items are linked through document_items. An invoice may carry its number, supplier, date and total.
ALTER TABLE "inventory"."settings" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'BRL' NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inventory"."documents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE CASCADE,
	"team_id" uuid REFERENCES "auth"."team"("id") ON DELETE SET NULL,
	"kind" text DEFAULT 'invoice' NOT NULL,
	"number" text,
	"supplier" text,
	"issued_on" date,
	"amount" numeric(14, 2),
	"file_name" text NOT NULL,
	"mime" text NOT NULL,
	"bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"data" bytea NOT NULL,
	"created_by" uuid REFERENCES "auth"."user"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_documents_org_id_key" UNIQUE ("organization_id", "id"),
	CONSTRAINT "inventory_documents_kind_check" CHECK ("kind" IN ('invoice', 'warranty', 'manual', 'other'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inventory_documents_org_idx" ON "inventory"."documents" ("organization_id", "issued_on");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inventory"."document_items" (
	"organization_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"item_id" uuid NOT NULL REFERENCES "inventory"."items"("id") ON DELETE CASCADE,
	CONSTRAINT "inventory_document_items_pkey" PRIMARY KEY ("document_id", "item_id"),
	CONSTRAINT "inventory_document_items_doc_fk" FOREIGN KEY ("organization_id", "document_id") REFERENCES "inventory"."documents"("organization_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inventory_document_items_item_idx" ON "inventory"."document_items" ("item_id");
