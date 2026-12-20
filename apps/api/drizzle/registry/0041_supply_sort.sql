-- D134: the supply tree's order among siblings (drag and drop in Energy / Water › Supply); null = after the ordered ones, by name
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "supply_sort" integer;
