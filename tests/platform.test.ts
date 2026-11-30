import { describe, expect, it, vi } from "vitest";
import { base32Decode, base32Encode, hashRecoveryCode, hotp, looksLikeRecoveryCode, newRecoveryCodes, newSecret, otpauthUrl, stepAt, totp, verifyTotp } from "@/lib/platform/totp";
import { bearerKey, decodeCursor, encodeCursor, generateKey, hashKey, hashMatches, hasScope, keyProblem, pageLimit, parseKey } from "@/lib/platform/api-keys";
import { backoffMs, checkWebhookUrl, isPrivateAddress, MAX_ATTEMPTS, signPayload, verifySignature } from "@/lib/platform/webhook-sign";

vi.mock("@/lib/prisma", () => ({
  prisma: { auditEvent: { create: vi.fn(async () => { throw new Error("database down"); }) } },
}));

describe("TOTP (RFC 6238 appendix B, SHA-1)", () => {
  const key = Buffer.from("12345678901234567890", "ascii");
  const vectors: [number, string][] = [
    [59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"],
    [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"],
  ];
  it.each(vectors)("t=%i gives %s", (t, want) => {
    expect(hotp(key, Math.floor(t / 30), 8)).toBe(want);
    // The 6-digit code is the same truncation, mod 10^6.
    expect(hotp(key, Math.floor(t / 30))).toBe(want.slice(2));
  });

  it("matches RFC 6238 for the SHA-256 and SHA-512 seeds too", () => {
    expect(hotp(Buffer.from("12345678901234567890123456789012"), Math.floor(59 / 30), 8, "sha256")).toBe("46119246");
    expect(hotp(Buffer.from("1234567890123456789012345678901234567890123456789012345678901234"), Math.floor(59 / 30), 8, "sha512")).toBe("90693936");
  });

  it("round-trips base32 (RFC 4648 vectors)", () => {
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32Decode("MZXW6YTBOI").toString()).toBe("foobar");
    expect(base32Decode("mzxw 6ytb oi====").toString()).toBe("foobar");
    const s = newSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s)).toHaveLength(20);
    expect(() => base32Decode("1!")).toThrow();
  });

  it("accepts ±1 step of drift and nothing wider", () => {
    const s = newSecret();
    const now = 1_700_000_015_000;
    const at = (d: number) => totp(s, now + d * 30_000);
    expect(verifyTotp(s, at(0), { now })).toBe(stepAt(now));
    expect(verifyTotp(s, at(-1), { now })).toBe(stepAt(now) - 1);
    expect(verifyTotp(s, at(1), { now })).toBe(stepAt(now) + 1);
    expect(verifyTotp(s, at(2), { now })).toBeNull();
    expect(verifyTotp(s, at(-2), { now })).toBeNull();
    expect(verifyTotp(s, "12345", { now })).toBeNull();
    expect(verifyTotp(s, "abcdef", { now })).toBeNull();
  });

  it("refuses a code from a step at or before the last one used (replay)", () => {
    const s = newSecret();
    const now = 1_700_000_015_000;
    const step = verifyTotp(s, totp(s, now), { now })!;
    expect(verifyTotp(s, totp(s, now), { now, lastStep: step })).toBeNull();
    expect(verifyTotp(s, totp(s, now - 30_000), { now, lastStep: step })).toBeNull();
    expect(verifyTotp(s, totp(s, now + 30_000), { now, lastStep: step })).toBe(step + 1);
  });

  it("builds an otpauth URL authenticator apps read", () => {
    const u = new URL(otpauthUrl("JBSWY3DPEHPK3PXP", "ops@example.com"));
    expect(u.protocol).toBe("otpauth:");
    expect(u.searchParams.get("secret")).toBe("JBSWY3DPEHPK3PXP");
    expect(u.searchParams.get("issuer")).toBe("Vigilo");
    expect(decodeURIComponent(u.pathname)).toContain("Vigilo:ops@example.com");
  });
});

describe("recovery codes", () => {
  it("are 10 distinct codes, hashed case- and dash-insensitively", () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) {
      expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
      expect(looksLikeRecoveryCode(c)).toBe(true);
      expect(hashRecoveryCode(c)).toBe(hashRecoveryCode(c.toUpperCase().replace("-", " ")));
      expect(hashRecoveryCode(c)).not.toContain(c.replace("-", ""));
    }
    expect(looksLikeRecoveryCode("123456")).toBe(false);
  });
});

describe("API keys", () => {
  it("generates keys in the documented format and hashes them", () => {
    const k = generateKey();
    expect(k.key).toMatch(/^vg_live_[a-z0-9]{10}_[A-Za-z0-9]{40}$/);
    expect(parseKey(k.key)).toEqual({ prefix: k.prefix });
    expect(k.hash).toBe(hashKey(k.key));
    expect(hashMatches(k.key, k.hash)).toBe(true);
    expect(hashMatches(k.key + "x", k.hash)).toBe(false);
    expect(generateKey().key).not.toBe(k.key);
  });

  it("parses the Authorization header", () => {
    const { key } = generateKey();
    expect(bearerKey(null)).toBeNull();
    expect(bearerKey(`Bearer ${key}`)).toBe(key);
    expect(bearerKey(`bearer   ${key}  `)).toBe(key);
    expect(bearerKey("Bearer vgm_mobiletoken")).toBe("invalid");
    expect(bearerKey(`Basic ${key}`)).toBe("invalid");
    expect(parseKey("vg_live_short_x")).toBeNull();
    expect(parseKey(`vg_test_${key.slice(8)}`)).toBeNull();
  });

  it("checks scopes, with write implying read for shifts only", () => {
    expect(hasScope(["shifts:read"], "shifts:read")).toBe(true);
    expect(hasScope(["shifts:read"], "shifts:write")).toBe(false);
    expect(hasScope(["shifts:write"], "shifts:read")).toBe(true);
    expect(hasScope(["employees:read"], "invoices:read")).toBe(false);
    expect(hasScope([], "sites:read")).toBe(false);
  });

  it("reports revoked and expired keys", () => {
    const now = new Date("2026-12-01T00:00:00Z");
    expect(keyProblem({ revokedAt: null, expiresAt: null }, now)).toBeNull();
    expect(keyProblem({ revokedAt: now, expiresAt: null }, now)).toBe("revoked");
    expect(keyProblem({ revokedAt: null, expiresAt: new Date("2026-11-30T00:00:00Z") }, now)).toBe("expired");
  });

  it("round-trips cursors and validates page sizes", () => {
    const c = encodeCursor(["2026-12-01T00:00:00.000Z", "abc"]);
    expect(decodeCursor(c)).toEqual(["2026-12-01T00:00:00.000Z", "abc"]);
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(decodeCursor(Buffer.from('{"a":1}').toString("base64url"))).toBeNull();
    expect(pageLimit(null)).toBe(50);
    expect(pageLimit("200")).toBe(200);
    expect(pageLimit("201")).toBeNull();
    expect(pageLimit("0")).toBeNull();
    expect(pageLimit("1.5")).toBeNull();
  });
});

describe("webhook signing", () => {
  it("signs t.body with HMAC-SHA256 and verifies within the tolerance", () => {
    const secret = "whsec_test";
    const body = JSON.stringify({ id: "evt_1", type: "shift.created" });
    const header = signPayload(secret, body, 1_800_000_000);
    expect(header).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/);
    expect(verifySignature(secret, body, header, 300, 1_800_000_100)).toBe(true);
    expect(verifySignature(secret, body + " ", header, 300, 1_800_000_100)).toBe(false);
    expect(verifySignature("whsec_other", body, header, 300, 1_800_000_100)).toBe(false);
    expect(verifySignature(secret, body, header, 300, 1_800_000_400)).toBe(false); // too old
    expect(verifySignature(secret, body, "t=abc,v1=00", 300, 1_800_000_000)).toBe(false);
  });

  it("backs off exponentially over six attempts", () => {
    expect(MAX_ATTEMPTS).toBe(6);
    expect([1, 2, 3, 4, 5].map(backoffMs)).toEqual([30_000, 120_000, 480_000, 1_920_000, 7_680_000]);
  });
});

describe("SSRF guard", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "not-an-ip"])("refuses %s", (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });
  it.each(["8.8.8.8", "172.32.0.1", "1.1.1.1", "2606:4700:4700::1111"])("allows %s", (ip) => {
    expect(isPrivateAddress(ip)).toBe(false);
  });

  it("checks endpoint URLs for production", () => {
    const prod = { allowPrivate: false };
    expect(checkWebhookUrl("https://hooks.example.com/vigilo", prod)).toBeNull();
    expect(checkWebhookUrl("http://hooks.example.com/vigilo", prod)).toMatch(/https/);
    expect(checkWebhookUrl("https://localhost/x", prod)).toMatch(/local/);
    expect(checkWebhookUrl("https://10.0.0.5/x", prod)).toMatch(/private/);
    expect(checkWebhookUrl("https://[::1]/x", prod)).toMatch(/private/);
    expect(checkWebhookUrl("https://user:pw@example.com/x", prod)).toMatch(/password/);
    expect(checkWebhookUrl("ftp://example.com", prod)).toMatch(/https/);
    expect(checkWebhookUrl("nonsense", prod)).toMatch(/full URL/);
    // Development and tests may use a local receiver.
    expect(checkWebhookUrl("http://localhost:4000/hook", { allowPrivate: true })).toBeNull();
  });
});

describe("audit()", () => {
  it("never throws when the database fails", async () => {
    const { audit } = await import("@/lib/server/audit");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(audit({ companyId: "co_1", actorType: "SYSTEM", action: "test.fail", summary: "x" })).resolves.toBeUndefined();
    await expect(audit({ companyId: "co_1", actorType: "SYSTEM", action: "bad action", summary: "x" })).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("scrubs credentials from details", async () => {
    const { scrubMeta } = await import("@/lib/server/audit");
    expect(scrubMeta({ password: "p", nested: { secret: "s", ok: 1 }, keys: ["timezone"] })).toEqual({ password: "[redacted]", nested: { secret: "[redacted]", ok: 1 }, keys: ["timezone"] });
  });
});
