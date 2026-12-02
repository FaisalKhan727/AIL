// Data access for clients approving timesheets and querying hours
// (lib/client-timesheets.ts has the rules). Used by the client portal routes,
// the console routes, invoicing and the scheduled task.

import type { Prisma } from "@prisma/client";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { enqueueMany } from "@/lib/jobs";
import { sendEmail } from "@/lib/email";
import { log } from "@/lib/log";
import { APP_TZ } from "@/lib/date";
import { audit, type Actor } from "@/lib/server/audit";
import { shiftActual, spanHours } from "@/lib/client-portal";
import {
  APPROVED_STATES, AUTO_APPROVE_KEY, INVOICE_REQUIRES_APPROVAL_KEY, approvable, approvalStale, autoApproveAt, autoApproveCutoff, effectiveApproval,
  type ClientApprovalStatus,
} from "@/lib/client-timesheets";

export const approvalSelect = {
  status: true, approvedAt: true, approvedByName: true, approvedByClientUserId: true, approvedStart: true, approvedEnd: true, approvedBreakMins: true,
} satisfies Prisma.ClientShiftApprovalSelect;

export const querySelect = {
  id: true, shiftId: true, clientId: true, proposedStart: true, proposedEnd: true, proposedBreakMins: true, reason: true, status: true, billingOnly: true,
  createdByName: true, createdByClientUserId: true, createdAt: true, decidedBy: true, decidedAt: true, decisionNote: true,
} satisfies Prisma.ClientHoursQuerySelect;

/** Fields the portal timesheet rows and the approval rules need. */
export const clientShiftSelect = {
  id: true, siteId: true, guardId: true, startAt: true, endAt: true, breakMins: true, status: true, tsStatus: true, role: true,
  clockInAt: true, clockOutAt: true, workedStart: true, workedEnd: true, payRunId: true, invoiceId: true,
  guard: { select: { firstName: true, lastName: true } },
  clientApproval: { select: approvalSelect },
  clientQueries: { select: querySelect, orderBy: { createdAt: "desc" as const } },
} satisfies Prisma.ShiftSelect;

export type ClientShift = Prisma.ShiftGetPayload<{ select: typeof clientShiftSelect }>;

/** A shift's current client status: an open query wins, then the (non-stale) approval. */
export function currentClientStatus(s: Pick<ClientShift, "clientApproval" | "clientQueries" | "workedStart" | "workedEnd" | "breakMins">): ClientApprovalStatus {
  if (s.clientQueries.some((q) => q.status === "OPEN")) return "QUERIED";
  const st = effectiveApproval(s.clientApproval, s);
  return st === "QUERIED" ? "PENDING" : st;
}

/** One row of the portal's Timesheets page. */
export function portalTimesheetRow(s: ClientShift, guard: string | null, siteName: string, opts: { now: Date; tz: string; autoDays: number }) {
  const a = shiftActual(s);
  const status = currentClientStatus(s);
  const can = approvable(s, opts.now);
  const appr = s.clientApproval;
  const approvedNow = APPROVED_STATES.includes(status);
  return {
    id: s.id,
    siteId: s.siteId,
    siteName,
    guard,
    role: s.role,
    rosteredStart: s.startAt,
    rosteredEnd: s.endAt,
    actualStart: a.start,
    actualEnd: a.end,
    source: a.source,
    breakMins: s.breakMins,
    hours: a.start && a.end ? spanHours(a.start, a.end, s.breakMins) : 0,
    status,
    approvedAt: approvedNow ? appr?.approvedAt ?? null : null,
    approvedBy: approvedNow ? appr?.approvedByName ?? null : null,
    canApprove: can && status === "PENDING",
    canQuery: can && status !== "QUERIED" && !s.invoiceId,
    autoApproveAt: status === "PENDING" && can ? autoApproveAt(s.startAt, opts.tz, opts.autoDays) : null,
    queries: s.clientQueries.map((q) => ({
      id: q.id, status: q.status, proposedStart: q.proposedStart, proposedEnd: q.proposedEnd, proposedBreakMins: q.proposedBreakMins,
      reason: q.reason, createdBy: q.createdByName, createdAt: q.createdAt, decidedAt: q.decidedAt, decisionNote: q.decisionNote, billingOnly: q.billingOnly,
    })),
  };
}

/** For the portal overview: worked shifts (last 60 days) waiting on the client, open queries, and answers in the last 14 days. */
export async function timesheetsWaiting(companyId: string, siteIds: string[], now = new Date()) {
  const shifts = await prisma.shift.findMany({
    where: { companyId, siteId: { in: siteIds }, guardId: { not: null }, status: { notIn: ["CANCELLED", "REJECTED", "NO_SHOW"] }, startAt: { gte: new Date(now.getTime() - 60 * 86_400_000) }, endAt: { lte: now } },
    select: { guardId: true, status: true, endAt: true, clockInAt: true, clockOutAt: true, tsStatus: true, workedStart: true, workedEnd: true, breakMins: true, clientApproval: { select: approvalSelect }, clientQueries: { select: { status: true, decidedAt: true } } },
  });
  let pending = 0, queried = 0, answered = 0;
  const since = now.getTime() - 14 * 86_400_000;
  for (const s of shifts) {
    if (s.clientQueries.some((q) => q.status === "OPEN")) queried++;
    else if (approvable(s, now) && effectiveApproval(s.clientApproval, s) === "PENDING") pending++;
    answered += s.clientQueries.filter((q) => (q.status === "ACCEPTED" || q.status === "DECLINED") && q.decidedAt && q.decidedAt.getTime() >= since).length;
  }
  return { pending, queried, answered };
}

async function settingValues(companyId: string, keys: string[]) {
  const rows = await prisma.setting.findMany({ where: { companyId, key: { in: keys } }, select: { key: true, value: true } });
  return Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, string | undefined>;
}

export async function clientTimesheetSettings(companyId: string): Promise<{ autoDays: number; requireApproval: boolean }> {
  const v = await settingValues(companyId, [AUTO_APPROVE_KEY, INVOICE_REQUIRES_APPROVAL_KEY]);
  const n = Number(v[AUTO_APPROVE_KEY] ?? 0);
  return { autoDays: Number.isFinite(n) && n > 0 ? n : 0, requireApproval: v[INVOICE_REQUIRES_APPROVAL_KEY] === "true" };
}

export async function invoiceRequiresClientApproval(companyId: string): Promise<boolean> {
  return (await settingValues(companyId, [INVOICE_REQUIRES_APPROVAL_KEY]))[INVOICE_REQUIRES_APPROVAL_KEY] === "true";
}

export const SYSTEM: Actor = { actorType: "SYSTEM", actorId: null, actorName: "Vigilo" };

/**
 * A shift's worked times changed after the client approved it: put the
 * client's approval back to PENDING and record why. Returns how many were reset.
 */
export async function resetClientApproval(companyId: string, shiftIds: string[], actor: Actor, reason: string): Promise<number> {
  if (!shiftIds.length) return 0;
  const rows = await prisma.clientShiftApproval.findMany({ where: { companyId, shiftId: { in: shiftIds }, status: { in: APPROVED_STATES } }, select: { id: true, shiftId: true, status: true, approvedByName: true } });
  if (!rows.length) return 0;
  const r = await prisma.clientShiftApproval.updateMany({
    where: { id: { in: rows.map((x) => x.id) }, status: { in: APPROVED_STATES } },
    data: { status: "PENDING", approvedAt: null, approvedByClientUserId: null, approvedByName: null, approvedStart: null, approvedEnd: null, approvedBreakMins: null },
  });
  for (const x of rows) {
    await audit({ companyId, ...actor, action: "client_timesheet.approval_reset", targetType: "SHIFT", targetId: x.shiftId, summary: `Client approval reset: ${reason}`, meta: { was: x.status, approvedBy: x.approvedByName }, ip: null, userAgent: null });
  }
  return r.count;
}

/** Text the company's on-call contacts (attendance alert phones) through the job queue. */
export async function textManagers(companyId: string, body: string, dedupe: string): Promise<number> {
  const raw = (await settingValues(companyId, ["attendance_alert_phones"])).attendance_alert_phones ?? "";
  const phones = raw.split(",").map((p) => p.trim()).filter(Boolean).slice(0, 10);
  if (!phones.length) return 0;
  return enqueueMany(phones.map((to) => ({ kind: "sms.send", companyId, payload: { to, body }, dedupeKey: `${dedupe}:${to}` })), { kick: true });
}

/** Tell the client user who raised a query what was decided (email, or EmailLog when no provider). */
export async function emailQueryDecision(q: { companyId: string; clientId: string; createdByClientUserId: string; status: string; decisionNote: string | null; billingOnly: boolean }, shift: { startAt: Date; siteName: string }) {
  try {
    const [user, v] = await Promise.all([
      prisma.clientUser.findFirst({ where: { id: q.createdByClientUserId, companyId: q.companyId, clientId: q.clientId, disabledAt: null }, select: { email: true, name: true } }),
      settingValues(q.companyId, ["timezone", "company_name"]),
    ]);
    if (!user) return;
    const tz = v.timezone || APP_TZ;
    const day = formatInTimeZone(shift.startAt, tz, "EEE d MMM yyyy");
    const what = q.status === "ACCEPTED"
      ? q.billingOnly ? "accepted. The hours you proposed will be used on your invoice." : "accepted. The timesheet now shows the hours you proposed; please approve it again."
      : "declined.";
    const base = (process.env.PUBLIC_BASE_URL || process.env.NEXTAUTH_URL || "").replace(/\/+$/, "");
    await sendEmail({
      companyId: q.companyId,
      to: user.email,
      subject: `Your hours query for ${shift.siteName} on ${day}`,
      text: `Hi ${user.name},\n\nYour request to adjust the hours for ${shift.siteName} on ${day} was ${what}${q.decisionNote ? `\n\n${v.company_name || "Our team"} said: ${q.decisionNote}` : ""}\n\nSee it in the client portal:`,
      link: base ? `${base}/client/timesheets` : undefined,
    });
  } catch (e) {
    log.warn("client-timesheets.email_failed", { err: e });
  }
}

/**
 * Scheduled task: (1) approvals whose worked times changed since are reset
 * to PENDING (with an audit entry), wherever the change came from; (2) with
 * client_timesheet_auto_approve_days set, shifts nobody at the client
 * actioned within that many days of their week ending (in the company's
 * timezone) are marked APPROVED_AUTO.
 */
export async function runClientTimesheetTasks(now = new Date()) {
  // (1) Stale approvals.
  let reset = 0;
  const approved = await prisma.clientShiftApproval.findMany({
    where: { status: { in: APPROVED_STATES }, approvedAt: { gte: new Date(now.getTime() - 400 * 86_400_000) } },
    select: { shiftId: true, companyId: true, approvedStart: true, approvedEnd: true, approvedBreakMins: true, status: true, shift: { select: { workedStart: true, workedEnd: true, breakMins: true } } },
    take: 20_000,
  });
  const staleByCo = new Map<string, string[]>();
  for (const a of approved) if (approvalStale(a, a.shift)) staleByCo.set(a.companyId, [...(staleByCo.get(a.companyId) ?? []), a.shiftId]);
  for (const [companyId, ids] of Array.from(staleByCo)) reset += await resetClientApproval(companyId, ids, SYSTEM, "the worked times changed after the client approved them");

  // (2) Auto-approval.
  const settings = await prisma.setting.findMany({ where: { key: { in: [AUTO_APPROVE_KEY, "timezone"] } }, select: { companyId: true, key: true, value: true } });
  const byCo = new Map<string, Record<string, string>>();
  for (const s of settings) byCo.set(s.companyId, { ...byCo.get(s.companyId), [s.key]: s.value });
  let autoApproved = 0;
  for (const [companyId, cfg] of Array.from(byCo)) {
    const days = Number(cfg[AUTO_APPROVE_KEY] ?? 0);
    const tz = cfg.timezone || APP_TZ;
    const cutoff = autoApproveCutoff(tz, days, now);
    if (!cutoff) continue;
    const shifts = await prisma.shift.findMany({
      where: {
        companyId,
        guardId: { not: null },
        status: { notIn: ["CANCELLED", "REJECTED", "NO_SHOW"] },
        startAt: { lt: cutoff, gte: new Date(cutoff.getTime() - 120 * 86_400_000) },
        endAt: { lte: now },
        site: { clientId: { not: null } },
        // Never actioned, or back to waiting (times changed, a query answered)
        // for at least as long again: the client always gets the full period.
        OR: [{ clientApproval: null }, { clientApproval: { status: "PENDING", updatedAt: { lte: new Date(now.getTime() - days * 86_400_000) } } }],
        clientQueries: { none: { status: "OPEN" } },
      },
      select: { id: true, guardId: true, status: true, endAt: true, clockInAt: true, clockOutAt: true, tsStatus: true, workedStart: true, workedEnd: true, breakMins: true, site: { select: { clientId: true } } },
      take: 5000,
    });
    const due = shifts.filter((s) => approvable(s, now));
    for (const s of due) {
      const snap = { approvedStart: s.workedStart, approvedEnd: s.workedEnd, approvedBreakMins: s.breakMins, approvedAt: now, approvedByName: null, approvedByClientUserId: null };
      await prisma.clientShiftApproval.upsert({
        where: { shiftId: s.id },
        create: { companyId, clientId: s.site.clientId!, shiftId: s.id, status: "APPROVED_AUTO", ...snap },
        update: { status: "APPROVED_AUTO", ...snap },
      });
    }
    if (due.length) {
      autoApproved += due.length;
      await audit({ companyId, ...SYSTEM, action: "client_timesheet.auto_approved", targetType: "SHIFT", summary: `${due.length} shift${due.length === 1 ? "" : "s"} approved automatically for clients after ${days} day${days === 1 ? "" : "s"}`, meta: { shiftIds: due.map((s) => s.id).slice(0, 100), days }, ip: null, userAgent: null });
    }
  }
  return { reset, autoApproved };
}
