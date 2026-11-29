// Training that ships with the platform, and automatic assignment of
// mandatory courses.
//
// Every company gets its own copy of each course in TRAINING_LIBRARY (so its
// staff's records hang off a company row), kept up to date when the library's
// version goes up. Courses the library marks mandatory stay mandatory; the
// optional ones can be made mandatory by the company. Companies add their own
// courses alongside.
//
// Mandatory means every active staff member is enrolled automatically: when
// the course appears, when someone joins, and again when a certificate
// expires.

import { prisma } from "@/lib/prisma";
import { TRAINING_LIBRARY } from "@/lib/training-library";

const DAY = 86_400_000;

/** Add any library courses the company doesn't have, and update outdated ones. */
export async function installLibrary(companyId: string): Promise<number> {
  const have = await prisma.course.findMany({ where: { companyId, libraryKey: { not: null } }, select: { id: true, libraryKey: true, libraryVersion: true } });
  const byKey = new Map(have.map((c) => [c.libraryKey!, c]));
  let changed = 0;
  for (const l of TRAINING_LIBRARY) {
    const material = { title: l.title, category: l.category, description: l.description, content: l.content, passMark: l.passMark, renewalMonths: l.renewalMonths, questions: l.questions as unknown as object[] };
    const cur = byKey.get(l.key);
    if (!cur) {
      await prisma.course
        .create({ data: { companyId, libraryKey: l.key, libraryVersion: l.version, mandatory: l.mandatory, active: true, ...material } })
        .catch(() => undefined); // another request installed it first
      changed++;
    } else if ((cur.libraryVersion ?? 0) < l.version) {
      await prisma.course.update({ where: { id: cur.id }, data: { libraryVersion: l.version, ...material, ...(l.mandatory ? { mandatory: true, active: true } : {}) } });
      changed++;
    }
  }
  return changed;
}

/** Library courses that can't be made optional, archived or deleted. */
export const LOCKED_KEYS = new Set(TRAINING_LIBRARY.filter((c) => c.mandatory).map((c) => c.key));
export const LIBRARY = new Map(TRAINING_LIBRARY.map((c) => [c.key, c]));

/**
 * Enrol active staff in every active mandatory course they don't have yet,
 * and reopen mandatory courses whose certificate has expired. Limit to some
 * staff or one course with the options. Returns how many were assigned.
 */
export async function enrolMandatory(companyId: string, opts: { guardIds?: string[]; courseId?: string } = {}): Promise<number> {
  if (opts.guardIds && opts.guardIds.length === 0) return 0;
  const [courses, guards] = await Promise.all([
    prisma.course.findMany({ where: { companyId, mandatory: true, active: true, ...(opts.courseId ? { id: opts.courseId } : {}) }, select: { id: true, dueDays: true } }),
    prisma.guard.findMany({ where: { companyId, active: true, ...(opts.guardIds ? { id: { in: opts.guardIds } } : {}) }, select: { id: true } }),
  ]);
  if (!courses.length || !guards.length) return 0;
  const now = Date.now();
  const existing = await prisma.enrollment.findMany({
    where: { companyId, courseId: { in: courses.map((c) => c.id) }, guardId: { in: guards.map((g) => g.id) } },
    select: { id: true, courseId: true, guardId: true, status: true, expiresAt: true },
  });
  const have = new Set(existing.map((e) => `${e.courseId}|${e.guardId}`));
  const fresh = courses.flatMap((c) =>
    guards.filter((g) => !have.has(`${c.id}|${g.id}`)).map((g) => ({ companyId, courseId: c.id, guardId: g.id, dueAt: new Date(now + c.dueDays * DAY) })),
  );
  if (fresh.length) await prisma.enrollment.createMany({ data: fresh, skipDuplicates: true });

  // Expired certificates: back to assigned, due again.
  const due = new Map(courses.map((c) => [c.id, c.dueDays]));
  const expired = existing.filter((e) => e.status === "PASSED" && e.expiresAt && e.expiresAt.getTime() < now);
  for (const e of expired) {
    await prisma.enrollment.update({ where: { id: e.id }, data: { status: "ASSIGNED", score: null, dueAt: new Date(now + (due.get(e.courseId) ?? 14) * DAY) } });
  }
  return fresh.length + expired.length;
}

/** Install the library and bring mandatory enrolments up to date. */
export async function syncTraining(companyId: string) {
  await installLibrary(companyId);
  return enrolMandatory(companyId);
}

const lastSync = new Map<string, number>();
/**
 * syncTraining for read paths (pages and the staff app), at most once every
 * 5 minutes per key on this server. Writes that need it at once (adding staff,
 * saving a course) call installLibrary / enrolMandatory directly.
 */
export async function syncTrainingSoon(key: string, run: () => Promise<unknown>) {
  const now = Date.now();
  if (now - (lastSync.get(key) ?? 0) < 5 * 60_000) return;
  lastSync.set(key, now);
  await run();
}
