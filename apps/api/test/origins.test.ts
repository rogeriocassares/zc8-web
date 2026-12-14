// D99: which browser origins the API trusts -- its public address and aliases everywhere; any private-network origin
// only when the install itself is on a private address (src/lib/public-url.ts, src/domains/origins.ts).
import { describe, expect, test } from "bun:test";
import { isPrivateHost, lanInstall } from "../src/lib/public-url";
import { isTrustedOrigin, trustedOrigins } from "../src/domains/origins";

describe("private hosts", () => {
  test("loopback, RFC 1918, link-local, CGNAT, IPv6 ULA and mDNS names are private", () => {
    for (const h of ["localhost", "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.42", "169.254.1.1", "100.64.0.1", "::1", "[fd12:3456::1]", "fe80::1", "zc8-pi.local"]) expect(isPrivateHost(h)).toBe(true);
  });
  test("public addresses and look-alike names are not", () => {
    for (const h of ["8.8.8.8", "172.32.0.1", "192.169.0.1", "100.128.0.1", "zc8.example.com", "192.168.0.1.attacker.com", "10.0.0.300", "local.attacker.com"]) expect(isPrivateHost(h)).toBe(false);
  });
});

describe("trusted origins", () => {
  test("a LAN origin is trusted exactly when the install is on a private address", async () => {
    const lan = "http://192.168.0.42:3000";
    expect(isTrustedOrigin(lan)).toBe(lanInstall());
    const req = new Request("http://localhost/api/auth/sign-in/email", { headers: { origin: lan } });
    expect((await trustedOrigins(req)).includes(lan)).toBe(lanInstall());
  });
  test("a public origin, a path, or a non-http scheme is never trusted that way", () => {
    expect(isTrustedOrigin("https://attacker.example")).toBe(false);
    expect(isTrustedOrigin("http://192.168.0.42/path")).toBe(false);
    expect(isTrustedOrigin("file://192.168.0.42")).toBe(false);
    expect(isTrustedOrigin(null)).toBe(false);
  });
});
