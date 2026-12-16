-- D123: the plan an organization request asks for (Education / Enterprise / Pro without self-service checkout);
-- the approving platform admin starts from it.
ALTER TABLE "projects"."org_requests" ADD COLUMN IF NOT EXISTS "plan" text;
