-- D116: a device's own LoRaWAN downlink port, when it differs from its model's (lns.model_capabilities.downlink_f_port):
-- the port the device takes commands on is set in its network setup, so a fleet configured differently -- or one meter --
-- can say so. zc8's own field: the network-server mirror (src/lns/sync.ts) never writes it. Null = the model's.
ALTER TABLE "lns"."devices" ADD COLUMN "downlink_f_port" integer;--> statement-breakpoint
ALTER TABLE "lns"."devices" ADD CONSTRAINT "lns_devices_downlink_f_port_check" CHECK ("downlink_f_port" IS NULL OR "downlink_f_port" BETWEEN 1 AND 223);
