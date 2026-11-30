import { describe, expect, it } from "vitest";
import { evaluateScan, pendingCheckpoints, scanTime, type PriorScan, type ScanCheckpoint, type ScanJob } from "@/lib/patrol/rules";
import { checkpointUrl, formatNfcUid, isCheckpointToken, newCheckpointToken, normaliseNfcUid, shortCode, tokenFromScan } from "@/lib/patrol/tokens";
import { hashSeed, jobRouteOrder, scheduleLabel, seededShuffle, tourWindows } from "@/lib/patrol/schedule";
import { isLateTour, patrolReport } from "@/lib/patrol/report";
import { syncSchema } from "@/lib/patrol/scan-schema";

const caller = { companyId: "co1", guardId: "g1" };
const T0 = new Date("2026-12-01T11:00:00Z");
const at = (mins: number) => new Date(T0.getTime() + mins * 60_000);
// Two points ~1.1 km apart in Melbourne's CBD.
const A = { lat: -37.8136, lng: 144.9631 };
const B = { lat: -37.8136, lng: 144.9757 };

const job = (o: Partial<ScanJob> = {}): ScanJob => ({
  id: "j1", companyId: "co1", guardId: "g1", status: "ACTIVE", routeOrder: ["c1", "c2", "c3"], enforceOrder: false, startedAt: T0, vehicle: false, ...o,
});
const cp = (o: Partial<ScanCheckpoint> = {}): ScanCheckpoint => ({
  id: "c2", companyId: "co1", siteId: "s1", name: "Loading dock", method: "QR", active: true, position: null, radiusM: null, requirePhoto: false, requireNote: false, ...o,
});
const prior = (o: Partial<PriorScan> = {}): PriorScan => ({ stopId: "c1", status: "SCANNED", at: T0, ...o });

describe("scan validation", () => {
  it("accepts a QR scan on the guard's active job", () => {
    const v = evaluateScan(caller, job(), cp(), [], { method: "QR", at: at(5) });
    expect(v).toEqual({ ok: true, duplicate: false, flags: [], distanceM: null });
  });

  it("refuses another company's job or checkpoint with the same not-found answer", () => {
    const a = evaluateScan(caller, job({ companyId: "co2" }), cp(), [], { method: "QR", at: at(1) });
    const b = evaluateScan(caller, job(), cp({ companyId: "co2" }), [], { method: "QR", at: at(1) });
    expect(a).toMatchObject({ ok: false, status: 404, code: "not_found" });
    expect(b).toEqual(a);
  });

  it("refuses a job assigned to another guard", () => {
    expect(evaluateScan(caller, job({ guardId: "g2" }), cp(), [], { method: "QR", at: at(1) })).toMatchObject({ ok: false, code: "not_assigned" });
    expect(evaluateScan(caller, job({ guardId: null }), cp(), [], { method: "QR", at: at(1) })).toMatchObject({ ok: false, code: "not_assigned" });
  });

  it("refuses jobs not under way and checkpoints not on the route", () => {
    expect(evaluateScan(caller, job({ status: "SCHEDULED" }), cp(), [], { method: "QR", at: at(1) })).toMatchObject({ ok: false, status: 409, code: "job_not_active" });
    expect(evaluateScan(caller, job({ status: "COMPLETED" }), cp(), [], { method: "QR", at: at(1) })).toMatchObject({ ok: false, code: "job_not_active" });
    expect(evaluateScan(caller, job(), cp({ id: "c9" }), [], { method: "QR", at: at(1) })).toMatchObject({ ok: false, code: "not_on_route" });
  });

  it("treats a second scan of the same checkpoint as a harmless duplicate", () => {
    const v = evaluateScan(caller, job(), cp(), [prior({ stopId: "c2" })], { method: "QR", at: at(3) });
    expect(v).toMatchObject({ ok: true, duplicate: true });
  });

  it("lets a checkpoint marked missed be scanned after all", () => {
    expect(evaluateScan(caller, job(), cp(), [prior({ stopId: "c2", status: "MISSED" })], { method: "QR", at: at(3) })).toMatchObject({ ok: true, duplicate: false });
  });

  it("flags out-of-order scans only when the route enforces order", () => {
    expect(evaluateScan(caller, job({ enforceOrder: true }), cp(), [], { method: "QR", at: at(1) })).toMatchObject({ ok: true, flags: ["OUT_OF_ORDER"] });
    expect(evaluateScan(caller, job({ enforceOrder: true }), cp(), [prior()], { method: "QR", at: at(1) })).toMatchObject({ ok: true, flags: [] });
    expect(evaluateScan(caller, job({ enforceOrder: true }), cp(), [prior({ status: "MISSED" })], { method: "QR", at: at(1) })).toMatchObject({ flags: [] });
    expect(evaluateScan(caller, job({ enforceOrder: false }), cp(), [], { method: "QR", at: at(1) })).toMatchObject({ flags: [] });
  });

  it("flags impossible travel between checkpoints", () => {
    // 1.1 km on foot in 30 seconds.
    const fast = evaluateScan(caller, job(), cp({ position: B }), [prior({ position: A })], { method: "QR", at: new Date(T0.getTime() + 30_000) });
    expect(fast).toMatchObject({ ok: true, flags: ["TOO_FAST"] });
    // The same in 10 minutes is a walk.
    expect(evaluateScan(caller, job(), cp({ position: B }), [prior({ position: A })], { method: "QR", at: at(10) })).toMatchObject({ flags: [] });
    // In a vehicle, 1.1 km in 60 s (66 km/h) is fine.
    expect(evaluateScan(caller, job({ vehicle: true }), cp({ position: B }), [prior({ position: A })], { method: "QR", at: at(1) })).toMatchObject({ flags: [] });
    // Uses the phone's fixes when there are no checkpoint positions.
    expect(evaluateScan(caller, job(), cp(), [prior({ lat: A.lat, lng: A.lng })], { method: "QR", at: new Date(T0.getTime() + 20_000), lat: B.lat, lng: B.lng })).toMatchObject({ flags: ["TOO_FAST"] });
    // No coordinates: a different site within a minute.
    expect(evaluateScan(caller, job(), cp({ siteId: "s2" }), [prior({ siteId: "s1" })], { method: "QR", at: new Date(T0.getTime() + 20_000) })).toMatchObject({ flags: ["TOO_FAST"] });
  });

  it("flags leaving a checkpoint before its minimum stay", () => {
    expect(evaluateScan(caller, job(), cp(), [prior({ minDwellMins: 5 })], { method: "QR", at: at(2) })).toMatchObject({ flags: ["SHORT_DWELL"] });
    expect(evaluateScan(caller, job(), cp(), [prior({ minDwellMins: 5 })], { method: "QR", at: at(6) })).toMatchObject({ flags: [] });
  });

  it("checks GPS checkpoints against their radius", () => {
    const g = cp({ method: "GPS", position: A, radiusM: 50 });
    expect(evaluateScan(caller, job(), g, [], { method: "GPS", at: at(1), lat: A.lat + 0.0002, lng: A.lng })).toMatchObject({ ok: true }); // ~22 m
    const far = evaluateScan(caller, job(), g, [], { method: "GPS", at: at(1), lat: B.lat, lng: B.lng });
    expect(far).toMatchObject({ ok: false, code: "off_site" });
    expect(evaluateScan(caller, job(), g, [], { method: "GPS", at: at(1) })).toMatchObject({ ok: false, code: "needs_location" });
    expect(evaluateScan(caller, job(), cp({ method: "GPS" }), [], { method: "GPS", at: at(1), lat: A.lat, lng: A.lng })).toMatchObject({ ok: false, code: "needs_location" });
  });

  it("flags a tag scanned far from its checkpoint", () => {
    expect(evaluateScan(caller, job(), cp({ position: A }), [], { method: "NFC", at: at(1), lat: B.lat, lng: B.lng })).toMatchObject({ ok: true, flags: ["OFF_SITE"] });
  });

  it("needs a reason to override a tag checkpoint manually, and flags it", () => {
    expect(evaluateScan(caller, job(), cp(), [], { method: "MANUAL", at: at(1) })).toMatchObject({ ok: false, code: "needs_reason" });
    expect(evaluateScan(caller, job(), cp(), [], { method: "MANUAL", at: at(1), note: "Label torn off" })).toMatchObject({ ok: true, flags: ["MANUAL"] });
    // A checkpoint set up as manual needs nothing more.
    expect(evaluateScan(caller, job(), cp({ method: "MANUAL" }), [], { method: "MANUAL", at: at(1) })).toMatchObject({ ok: true, flags: [] });
  });

  it("asks for a required photo or note", () => {
    expect(evaluateScan(caller, job(), cp({ requirePhoto: true }), [], { method: "QR", at: at(1) })).toMatchObject({ ok: false, code: "needs_photo" });
    expect(evaluateScan(caller, job(), cp({ requirePhoto: true }), [], { method: "QR", at: at(1), hasPhoto: true })).toMatchObject({ ok: true });
    expect(evaluateScan(caller, job(), cp({ requireNote: true }), [], { method: "QR", at: at(1), note: " " })).toMatchObject({ ok: false, code: "needs_note" });
  });

  it("flags offline scans and refuses switched-off checkpoints", () => {
    expect(evaluateScan(caller, job(), cp(), [], { method: "QR", at: at(1), offline: true })).toMatchObject({ flags: ["OFFLINE"] });
    expect(evaluateScan(caller, job(), cp({ active: false }), [], { method: "QR", at: at(1) })).toMatchObject({ ok: false, code: "inactive" });
  });

  it("believes an offline scan's phone time only within limits", () => {
    const now = at(60);
    expect(scanTime(at(30), now, T0)).toEqual(at(30));
    expect(scanTime(at(90), now, T0)).toEqual(now); // future
    expect(scanTime(new Date(T0.getTime() - 60_000), now, T0)).toEqual(T0); // before the start
    expect(scanTime(new Date(now.getTime() - 25 * 3_600_000), now, null)).toEqual(now); // too old
    expect(scanTime(null, now, T0)).toEqual(now);
  });

  it("lists checkpoints with nothing recorded", () => {
    expect(pendingCheckpoints(["c1", "c2", "c3"], [{ stopId: "c2" }])).toEqual(["c1", "c3"]);
  });
});

describe("checkpoint tokens and tags", () => {
  it("makes unguessable url-safe QR tokens", () => {
    const seen = new Set(Array.from({ length: 200 }, newCheckpointToken));
    expect(seen.size).toBe(200);
    for (const t of seen) expect(isCheckpointToken(t)).toBe(true);
    expect(isCheckpointToken("short")).toBe(false);
    expect(isCheckpointToken("a".repeat(23) + "/")).toBe(false);
  });

  it("reads the token back from a scanned link", () => {
    const t = newCheckpointToken();
    expect(checkpointUrl("https://app.vigilo.au/", t)).toBe(`https://app.vigilo.au/c/${t}`);
    expect(tokenFromScan(`https://app.vigilo.au/c/${t}`)).toBe(t);
    expect(tokenFromScan(`http://other.example/c/${t}/`)).toBe(t);
    expect(tokenFromScan(t)).toBe(t);
    expect(tokenFromScan("https://app.vigilo.au/m/qr?s=1&c=2")).toBeNull();
    expect(tokenFromScan("hello")).toBeNull();
    expect(shortCode("abcDEF123")).toBe("ABCDEF");
  });

  it("normalises NFC UIDs however they're written", () => {
    expect(normaliseNfcUid("04:a2:3b:4c:5d:6e:80")).toBe("04A23B4C5D6E80");
    expect(normaliseNfcUid("04-A2-3B-4C")).toBe("04A23B4C");
    expect(normaliseNfcUid(" 04 a2 3b 4c 5d 6e 80 ")).toBe("04A23B4C5D6E80");
    expect(normaliseNfcUid("0x04a23b4c")).toBe("04A23B4C");
    expect(normaliseNfcUid("04A23")).toBeNull(); // odd length
    expect(normaliseNfcUid("04A2")).toBeNull(); // too short
    expect(normaliseNfcUid("zz:zz:zz:zz")).toBeNull();
    expect(normaliseNfcUid(null)).toBeNull();
    expect(formatNfcUid("04A23B4C")).toBe("04:A2:3B:4C");
  });
});

describe("patrol schedules", () => {
  const TZ = "Australia/Melbourne";
  it("splits an overnight window between tours", () => {
    const w = tourWindows({ toursPerDay: 2, windowStart: "22:00", windowEnd: "06:00", days: [0, 1, 2, 3, 4, 5, 6] }, "2026-12-01", TZ);
    expect(w.map((x) => [x.tour, x.start.toISOString(), x.end.toISOString()])).toEqual([
      [1, "2026-12-01T11:00:00.000Z", "2026-12-01T15:00:00.000Z"], // 22:00–02:00 AEDT
      [2, "2026-12-01T15:00:00.000Z", "2026-12-01T19:00:00.000Z"], // 02:00–06:00
    ]);
  });

  it("skips days the run isn't patrolled and runs with no tours", () => {
    // 2026-12-05 is a Saturday.
    expect(tourWindows({ toursPerDay: 1, windowStart: "20:00", windowEnd: "23:00", days: [1, 2, 3, 4, 5] }, "2026-12-05", TZ)).toEqual([]);
    expect(tourWindows({ toursPerDay: 1, windowStart: "20:00", windowEnd: "23:00", days: [6] }, "2026-12-05", TZ)).toHaveLength(1);
    expect(tourWindows({ toursPerDay: 0, windowStart: null, windowEnd: null, days: [0, 1, 2, 3, 4, 5, 6] }, "2026-12-05", TZ)).toEqual([]);
  });

  it("uses the whole day without a window", () => {
    const w = tourWindows({ toursPerDay: 4, windowStart: null, windowEnd: null, days: [0, 1, 2, 3, 4, 5, 6] }, "2026-07-01", TZ);
    expect(w).toHaveLength(4);
    expect(w[0].start.toISOString()).toBe("2026-06-30T14:00:00.000Z"); // midnight AEST
    expect(w[3].end.toISOString()).toBe("2026-07-01T14:00:00.000Z");
  });

  it("randomises each job's order deterministically", () => {
    const route = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const seed = { runId: "r1", date: "2026-12-01", tour: 1 };
    const once = jobRouteOrder(route, true, seed);
    expect(jobRouteOrder(route, true, seed)).toEqual(once); // same job, same order
    expect([...once].sort()).toEqual(route); // a permutation
    const others = [2, 3, 4, 5].map((tour) => jobRouteOrder(route, true, { ...seed, tour }).join(""));
    expect(others.some((o) => o !== once.join(""))).toBe(true); // tours differ
    expect(jobRouteOrder(route, false, seed)).toEqual(route);
    expect(seededShuffle([], "x")).toEqual([]);
    expect(hashSeed("abc")).toBe(hashSeed("abc"));
  });

  it("describes a schedule", () => {
    expect(scheduleLabel({ toursPerDay: 3, windowStart: "22:00", windowEnd: "06:00", days: [0, 1, 2, 3, 4, 5, 6] })).toBe("3 tours 22:00–06:00, every day");
    expect(scheduleLabel({ toursPerDay: 0, windowStart: null, windowEnd: null, days: [] })).toBe("Scheduled by hand");
  });
});

describe("patrol report", () => {
  it("counts completion, misses, late tours and gaps", () => {
    const scans = (n: number, missed = 0) => [
      ...Array.from({ length: n }, (_, i) => ({ stopId: `c${i}`, stopName: `CP ${i}`, status: "SCANNED", at: at(i * 4), flags: i === 1 ? ["TOO_FAST"] : [] })),
      ...Array.from({ length: missed }, (_, i) => ({ stopId: `m${i}`, stopName: `Gate ${i}`, status: "MISSED", at: at(30), flags: ["AUTO_MISSED"] })),
    ];
    const r = patrolReport([
      { id: "1", status: "COMPLETED", stopCount: 3, windowStart: T0, startedAt: at(5), scans: scans(3) },
      { id: "2", status: "PARTIAL", stopCount: 3, windowStart: T0, startedAt: at(40), scans: scans(2, 1) },
    ], at(120));
    expect(r).toMatchObject({ jobs: 2, completed: 1, checkpoints: 6, scanned: 5, missed: 1, completionPct: 83.3, lateTours: 1, flagged: 2, avgGapMins: 4 });
    expect(r.missedCheckpoints).toEqual([{ id: "m0", name: "Gate 0", count: 1 }]);
  });

  it("counts a tour never started once its grace has passed", () => {
    expect(isLateTour({ status: "SCHEDULED", windowStart: T0, startedAt: null }, at(10))).toBe(false);
    expect(isLateTour({ status: "SCHEDULED", windowStart: T0, startedAt: null }, at(16))).toBe(true);
    expect(isLateTour({ status: "SCHEDULED", windowStart: null, startedAt: null }, at(600))).toBe(false);
  });
});

describe("offline scan batch", () => {
  it("needs an op id on every scan", () => {
    expect(syncSchema.safeParse([{ method: "QR", qrToken: "x" }]).success).toBe(false);
    expect(syncSchema.safeParse([{ method: "QR", qrToken: "x", opId: "abcdefgh12" }]).success).toBe(true);
    expect(syncSchema.safeParse({ scans: [{ method: "NFC", nfcUid: "04A23B4C", opId: "abcdefgh12", at: "2026-12-01T11:00:00+11:00" }] }).success).toBe(true);
  });
});
