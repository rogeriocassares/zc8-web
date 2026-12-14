-- D105: places are listed by their saved order (drag and drop), not by floor level first. So that buildings keep showing
-- their floors ground-first after this change, each building's floors are numbered once by level (then name).
UPDATE "buildings"."place_details" d SET "sort" = o.rn
FROM (
  SELECT a."id", row_number() OVER (PARTITION BY a."parent_asset_id" ORDER BY pd."level" NULLS LAST, a."asset_name") - 1 AS rn
  FROM "public"."assets" a JOIN "buildings"."place_details" pd ON pd."asset_id" = a."id"
  WHERE a."category" = 'place' AND a."asset_type" = 'floor'
) o
WHERE d."asset_id" = o."id";
