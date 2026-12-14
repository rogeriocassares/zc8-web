// One public address for the whole platform (DECISIONS.md D48): PUBLIC_URL, e.g.
// https://zc8.example.com. The edge (infra/edge, Caddy) serves the web at `/`, the API at `/api` and
// NATS WebSocket at `/nats` on that one origin, so every URL the API needs follows from it:
//   Better Auth baseURL (APP_URL)           = PUBLIC_URL
//   trusted browser origins (WEB_ORIGIN)    = PUBLIC_URL (+ verified white-label hosts, D17)
//   links in e-mails / TV player (WEB_URL)  = PUBLIC_URL
//   Secure cookies (AUTH_SECURE_COOKIES)    = PUBLIC_URL is https
//   browser/TV NATS (NATS_WS_URL)           = ws(s)://{host}/nats
// Each specific variable still wins when set (local dev: web on :3000, API on :3333, NATS on :4223).
// Going live on a real domain = DNS + PUBLIC_URL; nothing else changes.
import { setting } from "../settings/store";
const raw = (setting("public.url") ?? "").trim().replace(/\/$/, "");

export const PUBLIC_URL: string | null = raw || null;

export const publicWsUrl = (): string | null => {
  if (!PUBLIC_URL) return null;
  const u = new URL(PUBLIC_URL);
  return `${u.protocol === "https:" ? "wss" : "ws"}://${u.host}/nats`;
};

export const appUrl = () => process.env.APP_URL || PUBLIC_URL || "http://localhost:3333";
export const webUrl = () => (process.env.WEB_URL || PUBLIC_URL || process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
export const webOrigins = () => (process.env.WEB_ORIGIN || PUBLIC_URL || "http://localhost:3000").split(",").map((o) => o.trim()).filter(Boolean);
export const natsWsUrl = () => setting("nats.wsUrl") || publicWsUrl() || "ws://localhost:4223";

// Private-network hosts: loopback, RFC 1918, link-local, CGNAT (Tailscale), IPv6 ULA/link-local, mDNS names.
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h === "::1") return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if ([m[1], m[2], m[3], m[4]].some((x) => Number(x) > 255)) return false;
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
}

// An install whose own address is private (or unset: local dev) -- a dev machine, a site's box on its LAN. Such an
// install is reached by whatever LAN address the browser has (an IP from a phone), so any private-network origin is
// trusted; an install on a public address trusts only its own address, its aliases and verified domains.
export const lanInstall = (): boolean => {
  if (!PUBLIC_URL) return true;
  try {
    return isPrivateHost(new URL(PUBLIC_URL).hostname);
  } catch {
    return false;
  }
};

// public.aliases: other origins of this same platform ("http://192.168.1.50", "https://zc8.internal").
export const aliasOrigins = (): string[] =>
  (setting("public.aliases") ?? "")
    .split(/[\s,]+/)
    .map((o) => {
      try {
        return o ? new URL(o).origin : "";
      } catch {
        return "";
      }
    })
    .filter(Boolean);

// A trusted origin on another host than the public address (a LAN IP, an alias): the browser reaches NATS through the
// edge on that same host (/nats), unless nats.wsUrl is set explicitly.
// An explicit loopback nats.wsUrl (local dev: ws://localhost:4223) means nothing to a phone on the LAN, so it gets
// the origin's /nats too (the Vite dev server and the edge both proxy it).
export function natsWsUrlFor(origin: string | null | undefined): string {
  const fallback = natsWsUrl();
  if (!origin) return fallback;
  try {
    const o = new URL(origin);
    const f = new URL(fallback);
    if (f.host === o.host) return fallback;
    const explicit = setting("nats.wsUrl");
    if (explicit && !(isLoopback(f.hostname) && !isLoopback(o.hostname))) return fallback;
    if (!explicit && PUBLIC_URL && new URL(PUBLIC_URL).origin === o.origin) return fallback;
    return `${o.protocol === "https:" ? "wss" : "ws"}://${o.host}/nats`;
  } catch {
    return fallback;
  }
}
const isLoopback = (h: string) => h === "localhost" || h === "::1" || h === "[::1]" || h.startsWith("127.");
export const secureCookies = () => (process.env.AUTH_SECURE_COOKIES ? process.env.AUTH_SECURE_COOKIES !== "false" : PUBLIC_URL ? PUBLIC_URL.startsWith("https://") : true);
