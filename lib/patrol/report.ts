// Patrol figures for a client and period: completion, missed checkpoints,
// late tours and the time between checkpoints. Pure.

export interface ReportScan { stopId: string; stopName: string; status: string; at: Date; flags: string[] }
export interface ReportJob {
  id: string;
  status: string;
  stopCount: number;
  windowStart: Date | null;
  startedAt: Date | null;
  scans: ReportScan[];
}

/** A tour started more than this after its window opened is late. */
export const LATE_START_GRACE_MINS = 15;

export function isLateTour(j: { status: string; windowStart: Date | null; startedAt: Date | null }, now: Date, graceMins = LATE_START_GRACE_MINS): boolean {
  if (!j.windowStart) return false;
  const due = j.windowStart.getTime() + graceMins * 60_000;
  if (j.startedAt) return j.startedAt.getTime() > due;
  return now.getTime() > due; // not started (yet, or ever)
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

export function patrolReport(jobs: ReportJob[], now: Date = new Date(), graceMins = LATE_START_GRACE_MINS) {
  const checkpoints = jobs.reduce((n, j) => n + j.stopCount, 0);
  let scanned = 0;
  let flagged = 0;
  const gaps: number[] = [];
  const missedBy = new Map<string, { name: string; count: number }>();
  for (const j of jobs) {
    const ok = j.scans.filter((s) => s.status === "SCANNED").sort((a, b) => a.at.getTime() - b.at.getTime());
    scanned += Math.min(ok.length, j.stopCount);
    flagged += j.scans.filter((s) => s.flags.some((f) => f !== "OFFLINE" && f !== "AUTO_MISSED")).length;
    for (let i = 1; i < ok.length; i++) gaps.push((ok[i].at.getTime() - ok[i - 1].at.getTime()) / 60_000);
    for (const s of j.scans) {
      if (s.status !== "MISSED") continue;
      const e = missedBy.get(s.stopId) ?? { name: s.stopName, count: 0 };
      e.count++;
      missedBy.set(s.stopId, e);
    }
  }
  const missed = Array.from(missedBy.values()).reduce((n, e) => n + e.count, 0);
  return {
    jobs: jobs.length,
    completed: jobs.filter((j) => j.status === "COMPLETED").length,
    checkpoints,
    scanned,
    missed,
    completionPct: pct(scanned, checkpoints),
    lateTours: jobs.filter((j) => isLateTour(j, now, graceMins)).length,
    flagged,
    avgGapMins: gaps.length ? Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10 : null,
    missedCheckpoints: Array.from(missedBy.entries()).map(([id, e]) => ({ id, name: e.name, count: e.count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}

export type PatrolReport = ReturnType<typeof patrolReport>;
