import { cronRoute } from "@/lib/cron";
import { prisma } from "@/lib/prisma";
import { trySms } from "@/lib/server/ops";
import { alertText, attendanceProblems, type AlertKind } from "@/lib/attendance-alerts";

export const dynamic = "force-dynamic";

const BATCH = 2000;

// Every few minutes: find late or missed clock-ins, missing clock-outs, early
// finishes and off-site clock-ins on published shifts, and text the company's
// attendance contacts (and the employee, for a missed clock-in). Each problem
// is recorded once per shift (AttendanceAlert is unique on shift + kind), so a
// problem is never texted twice and the Live page can show what was sent.
async function run() {
  const now = new Date();
  const settings = await prisma.setting.findMany({ where: { key: { in: ["attendance_alerts", "late_grace_mins", "attendance_alert_phones", "timezone"] } } });
  const byCo = new Map<string, Record<string, string>>();
  for (const s of settings) byCo.set(s.companyId, { ...byCo.get(s.companyId), [s.key]: s.value });

  // Every shift in the window, a batch at a time (it used to stop at the
  // first 5,000, so one large company could crowd out everyone else's).
  let sent = 0;
  let recorded = 0;
  let checked = 0;
  for (let cursor: string | undefined; ;) {
    const shifts = await prisma.shift.findMany({
      where: {
        guardId: { not: null },
        publishedAt: { not: null },
        status: { notIn: ["CANCELLED", "REJECTED", "NO_SHOW"] },
        startAt: { gte: new Date(now.getTime() - 36 * 3600_000), lte: now },
      },
      select: {
        id: true, companyId: true, startAt: true, endAt: true, clockInAt: true, clockOutAt: true, offSite: true,
        guard: { select: { id: true, firstName: true, lastName: true, phone: true } },
        site: { select: { name: true } },
        roster: { select: { companyId: true } },
      },
      orderBy: { id: "asc" },
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!shifts.length) break;
    cursor = shifts[shifts.length - 1].id;
    checked += shifts.length;
    const existing = new Set((await prisma.attendanceAlert.findMany({ where: { shiftId: { in: shifts.map((s) => s.id) } }, select: { shiftId: true, kind: true } })).map((a) => `${a.shiftId}:${a.kind}`));

    for (const s of shifts) {
      const companyId = s.companyId ?? s.roster.companyId;
      const cfg = byCo.get(companyId) ?? {};
      const on = (cfg.attendance_alerts ?? "true") === "true";
      const graceMins = Number(cfg.late_grace_mins ?? 10);
      const kinds = attendanceProblems(s, now, { graceMins: Number.isFinite(graceMins) ? graceMins : 10 }).filter((k) => !existing.has(`${s.id}:${k}`));
      for (const kind of kinds) {
        // LATE is moot if we already reported the missed clock-in for the same shift.
        if (kind === "LATE" && existing.has(`${s.id}:NO_CLOCK_IN`)) continue;
        const claimed = await prisma.attendanceAlert.create({ data: { companyId, shiftId: s.id, kind, sentTo: null } }).catch(() => null);
        if (!claimed) continue; // another run got there first
        recorded++;
        if (!on) { await prisma.attendanceAlert.update({ where: { id: claimed.id }, data: { sentTo: "alerts off" } }); continue; }
        const text = alertText(kind as AlertKind, { name: `${s.guard!.firstName} ${s.guard!.lastName}`, site: s.site.name, startAt: s.startAt, endAt: s.endAt, clockInAt: s.clockInAt, clockOutAt: s.clockOutAt, tz: cfg.timezone || "Australia/Melbourne" });
        const phones = (cfg.attendance_alert_phones ?? "").split(",").map((p) => p.trim()).filter(Boolean);
        const to: string[] = [];
        let ok = 0;
        for (const p of phones) if (await trySms(p, `Vigilo: ${text}`)) ok++;
        if (phones.length) to.push(`${ok} of ${phones.length} contact${phones.length === 1 ? "" : "s"}`);
        if (kind === "NO_CLOCK_IN" || kind === "NO_CLOCK_OUT") {
          const msg = kind === "NO_CLOCK_IN" ? `Hi ${s.guard!.firstName}, you're rostered at ${s.site.name} now but haven't clocked in. Open the Vigilo app to clock in, or call your manager.` : `Hi ${s.guard!.firstName}, your shift at ${s.site.name} has ended but you haven't clocked out. Open the Vigilo app to clock out.`;
          if (await trySms(s.guard!.phone, msg, s.guard!.id)) { ok++; to.push("employee"); }
        }
        sent += ok;
        await prisma.attendanceAlert.update({ where: { id: claimed.id }, data: { sentTo: to.join(", ") || "no contacts set" } });
      }
    }
    if (shifts.length < BATCH) break;
  }
  return { checked, recorded, sent };
}

export const GET = cronRoute("attendance", run);
