-- D148: a line can run on the built-in simulator (computed in the browser, never stored) until its devices send data;
-- the app tags it "Simulated data".
ALTER TABLE "manufacturing"."lines" ADD COLUMN IF NOT EXISTS "simulated" boolean DEFAULT false NOT NULL;
