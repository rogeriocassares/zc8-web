-- D147: tasks are zc8's own. The old OpenProject mirror (D63: projects / tasks / task_links as a cache of OpenProject) is
-- dropped -- it held nothing of zc8's -- and replaced by zc8 projects and tasks, each registered on the planning tools it
-- is synced to (project_refs / task_refs: the tool's id, its version, whether a push is pending).
DROP TABLE IF EXISTS "pm"."task_links";
--> statement-breakpoint
DROP TABLE IF EXISTS "pm"."tasks";
--> statement-breakpoint
DROP TABLE IF EXISTS "pm"."projects";
--> statement-breakpoint
ALTER TABLE "pm"."connections" ADD COLUMN IF NOT EXISTS "status_map" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "pm"."connections" ADD COLUMN IF NOT EXISTS "type_id" text;
--> statement-breakpoint
ALTER TABLE "pm"."connections" ADD COLUMN IF NOT EXISTS "webhook_token_sha256" text;
--> statement-breakpoint
ALTER TABLE "pm"."connections" ADD COLUMN IF NOT EXISTS "webhook_seen_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "pm"."connections" ADD COLUMN IF NOT EXISTS "web_url" text;
--> statement-breakpoint
CREATE TABLE "pm"."projects" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE cascade,
	"parent_id" uuid REFERENCES "pm"."projects"("id") ON DELETE restrict,
	"name" text NOT NULL,
	"code" text,
	"description" text,
	"archived" boolean DEFAULT false NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pm_projects_org_code" UNIQUE("organization_id","code")
);
--> statement-breakpoint
CREATE INDEX "pm_projects_org_idx" ON "pm"."projects" ("organization_id","parent_id");
--> statement-breakpoint
CREATE TABLE "pm"."tasks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE cascade,
	"project_id" uuid NOT NULL REFERENCES "pm"."projects"("id") ON DELETE restrict,
	"subject" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'todo' NOT NULL,
	"done_when" jsonb,
	"assignee" text,
	"priority" text,
	"type" text,
	"start_date" date,
	"due_date" date,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "pm_tasks_status_check" CHECK ("status" in ('todo', 'doing', 'done'))
);
--> statement-breakpoint
CREATE INDEX "pm_tasks_org_idx" ON "pm"."tasks" ("organization_id","project_id","status");
--> statement-breakpoint
CREATE TABLE "pm"."task_links" (
	"task_id" uuid NOT NULL REFERENCES "pm"."tasks"("id") ON DELETE cascade,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE cascade,
	"kind" text NOT NULL,
	"entity_id" uuid NOT NULL,
	CONSTRAINT "pm_task_links_key" UNIQUE("task_id","kind","entity_id")
);
--> statement-breakpoint
CREATE INDEX "pm_task_links_entity_idx" ON "pm"."task_links" ("organization_id","kind","entity_id");
--> statement-breakpoint
CREATE TABLE "pm"."task_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid NOT NULL REFERENCES "pm"."tasks"("id") ON DELETE cascade,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE cascade,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"by_user" uuid,
	"connection_id" uuid,
	"from_status" text,
	"to_status" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "pm_task_events_task_idx" ON "pm"."task_events" ("task_id","at");
--> statement-breakpoint
CREATE TABLE "pm"."project_refs" (
	"project_id" uuid NOT NULL REFERENCES "pm"."projects"("id") ON DELETE cascade,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE cascade,
	"connection_id" uuid NOT NULL REFERENCES "pm"."connections"("id") ON DELETE cascade,
	"external_id" text,
	"external_key" text,
	"pending" boolean DEFAULT true NOT NULL,
	"claimed_until" timestamp with time zone,
	"last_error" text,
	"synced_at" timestamp with time zone,
	CONSTRAINT "pm_project_refs_key" PRIMARY KEY("project_id","connection_id"),
	CONSTRAINT "pm_project_refs_ext" UNIQUE("connection_id","external_id")
);
--> statement-breakpoint
CREATE TABLE "pm"."task_refs" (
	"task_id" uuid NOT NULL REFERENCES "pm"."tasks"("id") ON DELETE cascade,
	"organization_id" uuid NOT NULL REFERENCES "auth"."organization"("id") ON DELETE cascade,
	"connection_id" uuid NOT NULL REFERENCES "pm"."connections"("id") ON DELETE cascade,
	"external_id" text,
	"lock_version" integer,
	"remote_updated_at" timestamp with time zone,
	"pending" boolean DEFAULT true NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"claimed_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"synced_at" timestamp with time zone,
	CONSTRAINT "pm_task_refs_key" PRIMARY KEY("task_id","connection_id"),
	CONSTRAINT "pm_task_refs_ext" UNIQUE("connection_id","external_id")
);
--> statement-breakpoint
CREATE INDEX "pm_task_refs_pending_idx" ON "pm"."task_refs" ("connection_id") WHERE "pending";
