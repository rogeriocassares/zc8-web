-- D133: a registry device is linked to ONE network-server device. Before this, the mirror sync re-linked the old server's
-- row by DevEUI after a move (D131), so commands and the Live data tag could go to the server the device had left.
-- Keep the row that heard from the device last; unlink the others (they stay mirrored, as standby copies).
UPDATE "lns"."devices" d SET "registry_device_id" = NULL
FROM (
	SELECT "id", row_number() OVER (PARTITION BY "registry_device_id" ORDER BY "last_seen_at" DESC NULLS LAST, "synced_at" DESC) AS n
	FROM "lns"."devices" WHERE "registry_device_id" IS NOT NULL
) r
WHERE d."id" = r."id" AND r.n > 1;
