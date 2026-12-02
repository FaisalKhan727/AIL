// What /api/health reports: database latency, the job queue and when each
// scheduled task last ran. "degraded" means the app works but something
// needs a look (failed jobs, a backed-up queue, a task that stopped running
// or whose last run failed); see docs/OPERATIONS.md for what to do.

import { prisma } from "@/lib/prisma";
import { jobStats } from "@/lib/jobs";

/** How often each scheduled task should run (vercel.json), in minutes. */
export const CRON_EVERY_MINS: Record<string, number> = { jobs: 1, attendance: 5, "licence-alerts": 24 * 60, "hr-reminders": 24 * 60, "labour-hire": 7 * 24 * 60, "client-timesheets": 60 };

export async function dbLatency(timeoutMs = 2000): Promise<{ up: boolean; ms: number | null }> {
  const t = Date.now();
  try {
    await Promise.race([prisma.$queryRaw`SELECT 1`, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs))]);
    return { up: true, ms: Date.now() - t };
  } catch {
    return { up: false, ms: null };
  }
}

export async function healthReport(now = new Date(), opts: { detail?: boolean } = {}) {
  const db = await dbLatency();
  if (!db.up) return { status: "down" as const, ok: false, db: { up: false }, at: now.toISOString() };
  const [jobs, runs] = await Promise.all([
    jobStats(now).catch(() => null),
    prisma.cronRun.findMany({ orderBy: { name: "asc" } }).catch(() => []),
  ]);
  const problems: string[] = [];
  const crons = runs.map((r) => {
    const every = CRON_EVERY_MINS[r.name] ?? null;
    const ageMins = Math.round((now.getTime() - r.startedAt.getTime()) / 60_000);
    const late = every !== null && ageMins > every * 3 + 5;
    if (late) problems.push(`${r.name} last ran ${ageMins} min ago`);
    if (!r.ok) problems.push(`${r.name} failed on its last run`);
    return { name: r.name, lastRunAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null, ok: r.ok, ms: r.ms, late, ...(opts.detail ? { error: r.error, detail: r.detail } : {}) };
  });
  if (jobs?.failed24h) problems.push(`${jobs.failed24h} job${jobs.failed24h === 1 ? "" : "s"} failed in the last 24 hours`);
  if (jobs?.oldestQueuedSecs && jobs.oldestQueuedSecs > 600) problems.push(`the oldest queued job has waited ${Math.round(jobs.oldestQueuedSecs / 60)} min`);
  if (db.ms !== null && db.ms > 500) problems.push(`database answered in ${db.ms} ms`);
  return {
    status: problems.length ? ("degraded" as const) : ("ok" as const),
    ok: true,
    at: now.toISOString(),
    db: { up: true, ms: db.ms },
    jobs,
    crons,
    problems,
    version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? process.env.APP_VERSION ?? null,
  };
}
