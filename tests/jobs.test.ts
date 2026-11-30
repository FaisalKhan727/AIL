// The Postgres job queue (lib/jobs.ts) against the real database: claims
// are exclusive under concurrency, failures back off and finally fail,
// abandoned locks are recovered. Skipped when no database is reachable.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { backoffMs, claimJobs, completeJob, enqueue, enqueueMany, failJob, recoverStaleJobs, runJobs, type Handlers } from "@/lib/jobs";

const RUN = randomUUID().slice(0, 8);
const kind = (k: string) => `test.${RUN}.${k}`;
let dbUp = false;

beforeAll(async () => {
  process.env.JOBS_INLINE = "0"; // never drain in-process during tests
  dbUp = await prisma.$queryRaw`SELECT 1 FROM "Job" LIMIT 1`.then(() => true, () => false);
});
afterAll(async () => {
  if (dbUp) await prisma.job.deleteMany({ where: { kind: { startsWith: `test.${RUN}.` } } });
  await prisma.$disconnect();
});

describe("backoff", () => {
  it("doubles from 30 seconds and caps at an hour", () => {
    expect([1, 2, 3, 4].map((a) => backoffMs(a))).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(backoffMs(20)).toBe(3_600_000);
    expect(backoffMs(0)).toBe(30_000);
    expect(backoffMs(3, 1000, 2500)).toBe(2500);
  });
});

describe("job queue (database)", () => {
  it("gives each job to exactly one of many concurrent workers", async () => {
    if (!dbUp) return;
    const k = kind("claim");
    await enqueueMany(Array.from({ length: 60 }, (_, i) => ({ kind: k, payload: { i } })), { kick: false });
    const workers = Array.from({ length: 8 }, (_, w) => `w${w}-${RUN}`);
    const claimed = (await Promise.all(workers.map((w) => claimJobs(w, [k], 15)))).flat();
    // A second round picks up whatever the first left.
    const rest = (await Promise.all(workers.map((w) => claimJobs(w, [k], 15)))).flat();
    const ids = [...claimed, ...rest].map((j) => j.id);
    expect(ids.length).toBe(60);
    expect(new Set(ids).size).toBe(60);
    expect([...claimed, ...rest].every((j) => j.status === "RUNNING" && j.attempts === 1 && j.lockedBy)).toBe(true);
    expect(await claimJobs("late", [k], 10)).toEqual([]);
  });

  it("only claims due jobs of the kinds asked for", async () => {
    if (!dbUp) return;
    const k = kind("due");
    await enqueue(k, {}, { delayMs: 60_000, kick: false });
    await enqueue(kind("other"), {}, { kick: false });
    expect(await claimJobs("w", [k], 10)).toEqual([]);
    expect(await claimJobs("w", [k], 10, new Date(Date.now() + 61_000))).toHaveLength(1);
  });

  it("retries with exponential backoff, then fails for good", async () => {
    if (!dbUp) return;
    const k = kind("retry");
    await enqueue(k, {}, { maxAttempts: 3, kick: false });
    let now = new Date();
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const [job] = await claimJobs("w", [k], 1, now);
      expect(job.attempts).toBe(attempt);
      const r = await failJob(job, new Error(`boom ${attempt}`), now);
      const row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
      if (attempt < 3) {
        expect(r).toBe("retry");
        expect(row.status).toBe("QUEUED");
        delays.push(row.runAt.getTime() - now.getTime());
        expect(await claimJobs("w", [k], 1, new Date(row.runAt.getTime() - 1000))).toEqual([]); // not before its time
        now = new Date(row.runAt.getTime() + 1);
      } else {
        expect(r).toBe("failed");
        expect(row.status).toBe("FAILED");
        expect(row.lastError).toBe("boom 3");
        expect(row.doneAt).not.toBeNull();
      }
    }
    expect(delays).toEqual([backoffMs(1), backoffMs(2)]);
  });

  it("recovers jobs whose worker died, and ignores that worker if it comes back", async () => {
    if (!dbUp) return;
    const k = kind("stale");
    await enqueue(k, {}, { maxAttempts: 2, kick: false });
    const t0 = new Date();
    const [job] = await claimJobs("dead-worker", [k], 1, t0);
    expect(await recoverStaleJobs(5 * 60_000, new Date(t0.getTime() + 60_000), [k])).toBe(0); // still fresh
    expect(await recoverStaleJobs(5 * 60_000, new Date(t0.getTime() + 6 * 60_000), [k])).toBe(1);
    let row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("QUEUED");
    expect(row.lockedBy).toBeNull();
    const [again] = await claimJobs("new-worker", [k], 1, new Date(t0.getTime() + 6 * 60_000));
    expect(again.id).toBe(job.id);
    expect(again.attempts).toBe(2);
    // The dead worker finishing late doesn't touch the new claim.
    expect(await completeJob(job)).toBe(false);
    expect(await completeJob(again)).toBe(true);
    row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("DONE");
    // Out of attempts while locked: recovery fails it instead of requeueing.
    await enqueue(k, {}, { maxAttempts: 1, kick: false });
    const t1 = new Date();
    const [last] = await claimJobs("dead", [k], 1, t1);
    await recoverStaleJobs(1000, new Date(t1.getTime() + 60_000), [k]);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: last.id } })).status).toBe("FAILED");
  });

  it("skips duplicates by dedupe key while one is waiting", async () => {
    if (!dbUp) return;
    const k = kind("dedupe");
    expect(await enqueueMany([{ kind: k, payload: {}, dedupeKey: `${k}:a` }, { kind: k, payload: {}, dedupeKey: `${k}:a` }, { kind: k, payload: {}, dedupeKey: `${k}:b` }], { kick: false })).toBe(2);
    expect(await enqueue(k, {}, { dedupeKey: `${k}:a`, kick: false })).toBe(false);
  });

  it("runs handlers, retrying failures and finishing the rest", async () => {
    if (!dbUp) return;
    const ok = kind("ok"), bad = kind("bad");
    const seen: number[] = [];
    const handlers: Handlers = {
      [ok]: async (p: never) => { seen.push((p as { n: number }).n); },
      [bad]: async () => { throw new Error("nope"); },
    };
    await enqueueMany([...Array.from({ length: 12 }, (_, n) => ({ kind: ok, payload: { n } })), { kind: bad, payload: {}, maxAttempts: 2 }], { kick: false });
    const r = await runJobs({ handlers, batch: 5, concurrency: 3, budgetMs: 10_000 });
    expect(r.done).toBe(12);
    expect(r.retried).toBe(1);
    expect(seen.sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, n) => n));
    const failed = await prisma.job.findFirstOrThrow({ where: { kind: bad } });
    expect(failed.status).toBe("QUEUED");
    expect(failed.lastError).toBe("nope");
    expect(failed.runAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
  });
});
