-- D150: a water / gas supply point's pipe size -- nominal diameter DN in millimetres (DN 25 = 1", DN 50 = 2"); null = not given
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "pipe_dn" integer;
DO $$ BEGIN
  ALTER TABLE "assets" ADD CONSTRAINT "assets_pipe_dn" CHECK ("pipe_dn" IS NULL OR ("pipe_dn" >= 6 AND "pipe_dn" <= 3000));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
