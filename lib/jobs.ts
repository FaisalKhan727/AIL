// Background job queue on Postgres (no Redis). Side effects that don't need
// to finish before the response (bulk SMS, push fan-out) are written to the
// Job table and run by a worker:
//   - /api/cron/jobs every minute (serverless hosting, vercel.json),
//   - `node scripts/worker.mjs` on a long-running host,
//   - and, on a long-running server, straight after enqueueing (kickJobs),
//     so a queued text normally goes out within a second.
// Workers claim jobs with SELECT … FOR UPDATE SKIP LOCKED, so any number can
// run at once without taking the same job. A failed job is retried with
// exponential backoff up to maxAttempts; a job whose worker died (lock older
// than STALE_MS) is put back in the queue. Handlers should be safe to run
// twice: a worker can die after the side effect but before marking it done.

import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { log } from "@/lib/log";

export type JobStatus = "QUEUED" | "RUNNING" | "DONE" | "FAILED";
export interface JobRow {
  id: string;
  companyId: string | null;
  kind: string;
  payload: unknown;
  runAt: Date;
  attempts: number;
  maxAttempts: number;
  status: JobStatus;
  lockedAt: Date | null;
  lockedBy: string | null;
  lastError: string | null;
  dedupeKey: string | null;
  createdAt: Date;
  doneAt: Date | null;
}
export type JobHandler = (payload: never, job: JobRow) => Promise<unknown>;
export type Handlers = Record<string, JobHandler>;

export const STALE_MS = 5 * 60_000;
const HANDLER_TIMEOUT_MS = 60_000;
/** Kept this long after finishing, for the health page and support. */
const KEEP_DONE_MS = 7 * 86_400_000;
const KEEP_FAILED_MS = 30 * 86_400_000;

/** Delay before retry number `attempt` (1-based): 30 s, 1 min, 2 min, … capped at an hour. */
export function backoffMs(attempt: number, baseMs = 30_000, maxMs = 3_600_000): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
}

const ts = (d: Date) => d.toISOString(); // cast to timestamp(3) in SQL: stored as UTC like Prisma does

export interface EnqueueOptions {
  companyId?: string | null;
  runAt?: Date;
  delayMs?: number;
  maxAttempts?: number;
  /** Skip if a job with this key is already queued or running. */
  dedupeKey?: string;
}

export interface NewJob extends EnqueueOptions { kind: string; payload: unknown }

/** Queue jobs; returns how many were added (duplicates by dedupeKey are skipped). */
export async function enqueueMany(jobs: NewJob[], opts: { kick?: boolean } = {}): Promise<number> {
  if (!jobs.length) return 0;
  const keys = jobs.map((j) => j.dedupeKey).filter((k): k is string => Boolean(k));
  const taken = keys.length
    ? new Set((await prisma.job.findMany({ where: { dedupeKey: { in: keys }, status: { in: ["QUEUED", "RUNNING"] } }, select: { dedupeKey: true } })).map((j) => j.dedupeKey))
    : new Set<string | null>();
  const seen = new Set<string>();
  const now = Date.now();
  const rows = jobs.filter((j) => !j.dedupeKey || (!taken.has(j.dedupeKey) && !seen.has(j.dedupeKey) && seen.add(j.dedupeKey))).map((j) => ({
    kind: j.kind,
    payload: (j.payload ?? {}) as Prisma.InputJsonValue,
    companyId: j.companyId ?? null,
    runAt: j.runAt ?? new Date(now + (j.delayMs ?? 0)),
    maxAttempts: j.maxAttempts ?? 5,
    dedupeKey: j.dedupeKey ?? null,
  }));
  for (let i = 0; i < rows.length; i += 1000) await prisma.job.createMany({ data: rows.slice(i, i + 1000) });
  if (rows.length && opts.kick !== false) kickJobs();
  return rows.length;
}

export async function enqueue(kind: string, payload: unknown, opts: EnqueueOptions & { kick?: boolean } = {}): Promise<boolean> {
  return (await enqueueMany([{ kind, payload, ...opts }], { kick: opts.kick })) === 1;
}

/** Claim up to `limit` due jobs of these kinds for this worker. Concurrent callers never get the same job. */
export async function claimJobs(workerId: string, kinds: string[], limit = 20, now = new Date()): Promise<JobRow[]> {
  if (!kinds.length || limit <= 0) return [];
  return prisma.$queryRaw<JobRow[]>`
    UPDATE "Job" j SET status = 'RUNNING', "lockedAt" = ${ts(now)}::timestamp(3), "lockedBy" = ${workerId}, attempts = j.attempts + 1
    FROM (
      SELECT id FROM "Job"
      WHERE status = 'QUEUED' AND "runAt" <= ${ts(now)}::timestamp(3) AND kind = ANY(${kinds}::text[])
      ORDER BY "runAt", id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    ) c
    WHERE j.id = c.id
    RETURNING j.*`;
}

/** Put back jobs whose worker stopped (lock older than staleMs); ones out of attempts fail. */
export async function recoverStaleJobs(staleMs = STALE_MS, now = new Date(), kinds?: string[]): Promise<number> {
  const only = kinds ? Prisma.sql`AND kind = ANY(${kinds}::text[])` : Prisma.empty;
  return prisma.$executeRaw`
    UPDATE "Job" SET
      status = CASE WHEN attempts >= "maxAttempts" THEN 'FAILED' ELSE 'QUEUED' END,
      "doneAt" = CASE WHEN attempts >= "maxAttempts" THEN ${ts(now)}::timestamp(3) ELSE NULL END,
      "runAt" = ${ts(now)}::timestamp(3), "lockedAt" = NULL, "lockedBy" = NULL,
      "lastError" = 'The worker stopped before finishing (lock expired).'
    WHERE status = 'RUNNING' AND "lockedAt" < ${ts(new Date(now.getTime() - staleMs))}::timestamp(3) ${only}`;
}

/** Mark done. Ignored if the job was meanwhile recovered and taken by another worker. */
export async function completeJob(job: Pick<JobRow, "id" | "lockedBy">, now = new Date()): Promise<boolean> {
  const r = await prisma.job.updateMany({ where: { id: job.id, status: "RUNNING", lockedBy: job.lockedBy }, data: { status: "DONE", doneAt: now, lockedAt: null, lastError: null } });
  return r.count === 1;
}

/** Retry later with backoff, or fail for good once out of attempts. */
export async function failJob(job: Pick<JobRow, "id" | "lockedBy" | "attempts" | "maxAttempts">, err: unknown, now = new Date()): Promise<"retry" | "failed" | "lost"> {
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 2000);
  const final = job.attempts >= job.maxAttempts;
  const r = await prisma.job.updateMany({
    where: { id: job.id, status: "RUNNING", lockedBy: job.lockedBy },
    data: final
      ? { status: "FAILED", doneAt: now, lockedAt: null, lockedBy: null, lastError: message }
      : { status: "QUEUED", runAt: new Date(now.getTime() + backoffMs(job.attempts)), lockedAt: null, lockedBy: null, lastError: message },
  });
  return r.count === 0 ? "lost" : final ? "failed" : "retry";
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms`)), ms); })]).finally(() => clearTimeout(timer));
}

export const workerId = () => `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

export interface RunResult { claimed: number; done: number; retried: number; failed: number; recovered: number; ms: number }

/**
 * Run due jobs until none are left or the time budget is used up. Each batch
 * is claimed, then run `concurrency` at a time.
 */
export async function runJobs(opts: { handlers?: Handlers; worker?: string; batch?: number; concurrency?: number; budgetMs?: number; staleMs?: number; kinds?: string[] } = {}): Promise<RunResult> {
  const started = Date.now();
  const handlers = opts.handlers ?? (await import("@/lib/job-handlers")).jobHandlers;
  const kinds = opts.kinds ?? Object.keys(handlers);
  const worker = opts.worker ?? workerId();
  const budget = opts.budgetMs ?? 45_000;
  const concurrency = Math.max(1, opts.concurrency ?? 5);
  const out: RunResult = { claimed: 0, done: 0, retried: 0, failed: 0, recovered: 0, ms: 0 };
  out.recovered = await recoverStaleJobs(opts.staleMs, new Date(), kinds);
  while (Date.now() - started < budget) {
    const jobs = await claimJobs(worker, kinds, opts.batch ?? 20);
    if (!jobs.length) break;
    out.claimed += jobs.length;
    let next = 0;
    const lane = async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        const t = Date.now();
        try {
          const handler = handlers[job.kind];
          if (!handler) throw new Error(`No handler for ${job.kind}`);
          await withTimeout(handler(job.payload as never, job), HANDLER_TIMEOUT_MS);
          if (await completeJob(job)) out.done++;
        } catch (err) {
          const r = await failJob(job, err);
          if (r === "retry") out.retried++;
          if (r === "failed") out.failed++;
          log[r === "failed" ? "error" : "warn"]("job.failed", { jobId: job.id, kind: job.kind, attempt: job.attempts, of: job.maxAttempts, outcome: r, err, ms: Date.now() - t });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, lane));
  }
  out.ms = Date.now() - started;
  return out;
}

/** Remove finished jobs past their keep time (a few thousand per call). */
export async function pruneJobs(now = new Date()): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "Job" WHERE id IN (
      SELECT id FROM "Job"
      WHERE (status = 'DONE' AND "doneAt" < ${ts(new Date(now.getTime() - KEEP_DONE_MS))}::timestamp(3))
         OR (status = 'FAILED' AND "doneAt" < ${ts(new Date(now.getTime() - KEEP_FAILED_MS))}::timestamp(3))
      LIMIT 5000)`;
}

/** Queue depth for /api/health. */
export async function jobStats(now = new Date()) {
  const rows = await prisma.$queryRaw<{ status: string; n: number; oldest: Date | null }[]>`
    SELECT status, COUNT(*)::int AS n, MIN("runAt") AS oldest FROM "Job"
    WHERE status IN ('QUEUED', 'RUNNING') OR (status = 'FAILED' AND "doneAt" > ${ts(new Date(now.getTime() - 86_400_000))}::timestamp(3))
    GROUP BY status`;
  const by = Object.fromEntries(rows.map((r) => [r.status, r]));
  const oldestQueued = by.QUEUED?.oldest ?? null;
  return {
    queued: by.QUEUED?.n ?? 0,
    running: by.RUNNING?.n ?? 0,
    failed24h: by.FAILED?.n ?? 0,
    oldestQueuedSecs: oldestQueued ? Math.max(0, Math.round((now.getTime() - oldestQueued.getTime()) / 1000)) : null,
  };
}

// ---- in-process drain on long-running servers
let draining = false;
let again = false;

/** Whether queued jobs are run in this process right after they're queued. */
export function inlineDrainEnabled(): boolean {
  const v = process.env.JOBS_INLINE;
  if (v === "0" || v === "false") return false;
  if (v === "1" || v === "true") return true;
  // Serverless functions can be frozen once the response is sent: leave it to the cron there.
  return !process.env.VERCEL && process.env.NODE_ENV !== "test";
}

/** Run the queue soon, in this process (no-op where inline draining is off). */
export function kickJobs(): void {
  if (!inlineDrainEnabled()) return;
  if (draining) { again = true; return; }
  draining = true;
  setTimeout(async () => {
    try {
      do { again = false; await runJobs({ budgetMs: 30_000 }); } while (again);
    } catch (err) {
      log.error("job.drain_failed", { err });
    } finally {
      draining = false;
    }
  }, 0);
}
