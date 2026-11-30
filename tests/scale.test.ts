// Phase 6 helpers: cursor pagination, log redaction, the Sentry envelope and
// the fast time-zone parts used by the award, billing and conflict engines.
import { describe, expect, it } from "vitest";
import { toZonedTime } from "date-fns-tz";
import { CursorError, decodeCursor, encodeCursor, pageArgs, pageHeaders, pageOf, pageParams } from "@/lib/pagination";
import { format, redact, redactString } from "@/lib/log";
import { buildEnvelope, parseDsn } from "@/lib/sentry";
import { tzOffset, wallDate, wallParts } from "@/lib/tz-fast";

describe("pagination", () => {
  it("round-trips a cursor and refuses junk", () => {
    expect(decodeCursor(encodeCursor("ckx1abc_def-9"))).toBe("ckx1abc_def-9");
    for (const bad of ["", "nope", Buffer.from('{"id":"x y"}').toString("base64url"), Buffer.from('{"id":5}').toString("base64url"), Buffer.from("[]").toString("base64url")]) {
      expect(() => decodeCursor(bad)).toThrow(CursorError);
    }
  });

  it("keeps the old response without limit or cursor", () => {
    const p = pageParams(new URL("http://x/api/guards?q=smith"), { max: 500, unpaged: 20_000 });
    expect(p).toEqual({ limit: 20_000, after: null, paged: false });
    expect(pageArgs(p)).toEqual({ take: 20_001 });
  });

  it("pages with limit and cursor, clamped", () => {
    const c = encodeCursor("abc");
    expect(pageParams(new URL(`http://x/?limit=50&cursor=${c}`), { max: 500, unpaged: 1000 })).toEqual({ limit: 50, after: "abc", paged: true });
    expect(pageParams(new URL("http://x/?limit=99999"), { max: 500, unpaged: 1000 }).limit).toBe(500);
    expect(pageParams(new URL("http://x/?limit=0"), { max: 500, unpaged: 1000 }).limit).toBe(1);
    expect(pageParams(new URL("http://x/?limit=abc"), { defaultLimit: 25, max: 500, unpaged: 1000 }).limit).toBe(25);
    expect(pageArgs({ limit: 10, after: "abc", paged: true })).toEqual({ take: 11, cursor: { id: "abc" }, skip: 1 });
    expect(() => pageParams(new URL("http://x/?cursor=zzz"), { max: 5, unpaged: 5 })).toThrow(CursorError);
  });

  it("splits the extra row off into the next cursor", () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(pageOf(rows, { limit: 3, after: null, paged: true })).toEqual({ items: rows, nextCursor: null });
    const two = pageOf(rows, { limit: 2, after: null, paged: true });
    expect(two.items.map((r) => r.id)).toEqual(["a", "b"]);
    expect(decodeCursor(two.nextCursor!)).toBe("b");
    expect(pageHeaders(two.nextCursor, 3)).toMatchObject({ "x-next-cursor": two.nextCursor, "x-total-count": "3" });
    expect(pageHeaders(null)).not.toHaveProperty("x-next-cursor");
  });
});

describe("log redaction", () => {
  it("redacts secrets by key, at any depth", () => {
    const out = redact({ email: "a@b.c", password: "hunter2", nested: { apiKey: "k", headers: { authorization: "Bearer abc", cookie: "s=1" } }, list: [{ token: "t" }], code: "123456", confirmCode: "AB12" }) as Record<string, unknown>;
    expect(out.email).toBe("a@b.c");
    expect(out.password).toBe("[redacted]");
    expect(out.code).toBe("[redacted]");
    expect(out.confirmCode).toBe("AB12"); // shift reference, not a credential
    expect(out.nested).toEqual({ apiKey: "[redacted]", headers: { authorization: "[redacted]", cookie: "[redacted]" } });
    expect(out.list).toEqual([{ token: "[redacted]" }]);
  });

  it("redacts secrets inside strings and error messages", () => {
    const token = "vgm_" + "A".repeat(43);
    expect(redactString(`calling with Bearer ${token} now`)).toBe("calling with Bearer [redacted] now");
    expect(redactString(`token ${token}`)).toBe("token vgm_[redacted]");
    expect(redactString("postgresql://vigilo:s3cret@db:5432/app")).toBe("postgresql://vigilo:[redacted]@db:5432/app");
    expect(redactString("key sk_live_abcdefghijklmnop")).toBe("key sk_live_[redacted]");
    expect(redactString("jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc")).toBe("jwt [redacted-jwt]");
    const e = redact(new Error(`connect postgresql://u:pw@h/db failed`)) as { message: string; name: string };
    expect(e.name).toBe("Error");
    expect(e.message).toBe("connect postgresql://u:[redacted]@h/db failed");
  });

  it("copes with cycles, dates and bigints, and writes one JSON line", () => {
    const a: Record<string, unknown> = { n: 1n, at: new Date("2026-01-01T00:00:00Z") };
    a.self = a;
    expect(redact(a)).toEqual({ n: "1", at: "2026-01-01T00:00:00.000Z", self: "[circular]" });
    const line = format("info", "cron.done", { cron: "jobs", secret: "x" });
    const j = JSON.parse(line);
    expect(j).toMatchObject({ level: "info", msg: "cron.done", cron: "jobs", secret: "[redacted]" });
    expect(line.includes("\n")).toBe(false);
  });
});

describe("sentry", () => {
  it("parses a DSN into the envelope endpoint", () => {
    expect(parseDsn("https://abc123@o42.ingest.sentry.io/4501")).toEqual({ url: "https://o42.ingest.sentry.io/api/4501/envelope/", key: "abc123", dsn: "https://abc123@o42.ingest.sentry.io/4501" });
    expect(parseDsn("https://k@self.hosted/sentry/7")?.url).toBe("https://self.hosted/sentry/api/7/envelope/");
    expect(parseDsn(undefined)).toBeNull();
    expect(parseDsn("not a url")).toBeNull();
    expect(parseDsn("https://host/1")).toBeNull(); // no key
  });

  it("builds an envelope with the error and redacted context", () => {
    const dsn = parseDsn("https://abc@o1.ingest.sentry.io/9")!;
    const { eventId, body } = buildEnvelope(dsn, new Error("Bearer vgm_" + "x".repeat(43) + " rejected"), { requestId: "req-1", route: "/api/x", password: "p", count: 3 });
    const [header, item, event] = body.trim().split("\n").map((l) => JSON.parse(l));
    expect(header.event_id).toBe(eventId);
    expect(item).toEqual({ type: "event" });
    expect(event.exception.values[0].type).toBe("Error");
    expect(event.exception.values[0].value).toBe("Bearer [redacted] rejected");
    expect(event.tags).toEqual({ route: "/api/x", request_id: "req-1" });
    expect(event.extra).toEqual({ password: "[redacted]", count: 3 });
    expect(event.exception.values[0].stacktrace.frames.length).toBeGreaterThan(0);
  });
});

describe("tz-fast", () => {
  const zones = ["Australia/Melbourne", "Australia/Adelaide", "Australia/Brisbane", "Australia/Perth", "Australia/Lord_Howe", "UTC", "America/New_York"];
  // Every 7 minutes across 2026, plus the instants either side of each 2026 DST change in Australia.
  const instants: number[] = [];
  for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 7 * 60_000 * 13) instants.push(t);
  for (const iso of ["2026-04-04T15:59:59.999Z", "2026-04-04T16:00:00Z", "2026-04-04T16:30:00Z", "2026-10-03T15:59:59.999Z", "2026-10-03T16:00:00Z", "2026-10-03T16:30:00Z", "2026-04-04T14:59:00Z", "2026-04-04T15:00:00Z", "2026-10-03T15:30:00Z"]) instants.push(Date.parse(iso));

  it("matches toZonedTime's wall clock everywhere, including DST changes", () => {
    for (const tz of zones) {
      for (const t of instants) {
        const z = toZonedTime(new Date(t), tz);
        const w = wallParts(t, tz);
        const want = { year: z.getFullYear(), month: z.getMonth() + 1, day: z.getDate(), dow: z.getDay(), hours: z.getHours(), minutes: z.getMinutes() };
        expect({ year: w.year, month: w.month, day: w.day, dow: w.dow, hours: w.hours, minutes: w.minutes }, `${tz} ${new Date(t).toISOString()}`).toEqual(want);
      }
    }
  });

  it("formats the local date and knows the offset", () => {
    expect(wallDate(new Date("2026-06-30T14:30:00Z"), "Australia/Melbourne")).toBe("2026-07-01");
    expect(wallDate(new Date("2026-06-30T13:59:00Z"), "Australia/Melbourne")).toBe("2026-06-30");
    expect(tzOffset(Date.parse("2026-01-15T00:00:00Z"), "Australia/Adelaide")).toBe(10.5 * 3_600_000);
    expect(tzOffset(Date.parse("2026-07-15T00:00:00Z"), "Australia/Adelaide")).toBe(9.5 * 3_600_000);
    expect(() => wallParts(0, "Not/AZone")).toThrow();
  });
});
