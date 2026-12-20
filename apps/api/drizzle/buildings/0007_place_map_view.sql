-- D144: the organization's sensor-map view of a place (a site, a building): {"2d": {lat,lng,zoom}, "3d": {lat,lng,altitude,range,tilt,heading}}
ALTER TABLE "buildings"."place_details" ADD COLUMN IF NOT EXISTS "map_view" jsonb;
