// NATS's MQTT listener as devices reach it (D53, D109): the nats.mqttUrl setting, else the public host on 1883.
import { setting } from "../settings/store";

export const natsMqttUrl = () => setting("nats.mqttUrl") || `mqtt://${new URL(setting("public.url") || "http://localhost").hostname}:1883`;
