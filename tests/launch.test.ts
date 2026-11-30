import { describe, expect, it } from "vitest";
import { checkEnv } from "@/lib/env";
import { clientIp, memoryHit as hit } from "@/lib/rate-limit";

const good = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://u:p@db.example.com/vigilo",
  NEXTAUTH_SECRET: "x".repeat(40),
  NEXTAUTH_URL: "https://roster.example.com.au",
  TWILIO_ACCOUNT_SID: "AC1",
  TWILIO_AUTH_TOKEN: "t",
  TWILIO_FROM_NUMBER: "+61400000000",
  CRON_SECRET: "c",
  INTEGRATIONS_KEY: "k",
  TRUST_PROXY: "true",
};

describe("checkEnv", () => {
  it("accepts a complete production config", () => {
    expect(checkEnv(good)).toEqual({ errors: [], warnings: [] });
  });

  it("fails production on a real host with a weak secret, http, or mock SMS", () => {
    const r = checkEnv({ ...good, NEXTAUTH_SECRET: "short", NEXTAUTH_URL: "http://roster.example.com.au", SMS_MODE: "mock" });
    expect(r.errors.join("\n")).toMatch(/NEXTAUTH_SECRET is too short/);
    expect(r.errors.join("\n")).toMatch(/https/);
    expect(r.errors.join("\n")).toMatch(/SMS_MODE=mock/);
  });

  it("only warns when the production build runs on localhost", () => {
    const r = checkEnv({ ...good, NEXTAUTH_SECRET: "short", NEXTAUTH_URL: "http://localhost:3000", SMS_MODE: "mock" });
    expect(r.errors).toEqual([]);
    expect(r.warnings.length).toBeGreaterThanOrEqual(2);
  });

  it("always needs a database, a secret and the app URL", () => {
    const r = checkEnv({ NODE_ENV: "development" });
    expect(r.errors).toHaveLength(3);
  });
});

describe("rate limiter", () => {
  it("allows up to the limit in a window, then resets", () => {
    const t = 1_000_000;
    for (let i = 0; i < 3; i++) expect(hit("t:a", 3, 1000, t).ok).toBe(true);
    const blocked = hit("t:a", 3, 1000, t + 10);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfter).toBe(1);
    expect(hit("t:a", 3, 1000, t + 1001).ok).toBe(true);
  });

  it("reads the first forwarded address only behind a trusted proxy", () => {
    const trusted = { TRUST_PROXY: "true" };
    expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" }), trusted)).toBe("203.0.113.9");
    expect(clientIp({ "x-real-ip": "198.51.100.2" }, { ...trusted, TRUST_PROXY_HEADER: "x-real-ip" })).toBe("198.51.100.2");
    expect(clientIp(undefined, trusted)).toBe("unknown");
    // Without a trusted proxy a forged header is ignored.
    expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.9" }), {})).toBe("unknown");
    expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.9" }), { VERCEL: "1" })).toBe("203.0.113.9");
    expect(clientIp(new Headers({ "x-forwarded-for": "<script>" }), trusted)).toBe("unknown");
  });
});
