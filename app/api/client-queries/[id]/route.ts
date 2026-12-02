import { NextResponse } from "next/server";
import { z } from "zod";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { docLabel } from "@/lib/billing";
import { acceptanceMode, proposedTimes } from "@/lib/client-timesheets";
import { actorName } from "@/lib/server/crud";
import { auditAdmin } from "@/lib/server/audit";
import { logChanges } from "@/lib/server/shift-history";
import { getPaySettings } from "@/lib/server/payroll";
import { emitTimesheetsApproved } from "@/lib/server/platform-events";
import { emailQueryDecision } from "@/lib/server/client-timesheets";

const schema = z.object({
  action: z.enum(["accept", "accept_billing", "decline"]),
  note: z.string().trim().max(500).optional(),
});

const LOCKED = "LOCKED";

/**
 * Decide a client's hours query.
 *  accept          the proposed times go onto the timesheet (approved at
 *                  those times); refused once the shift is in a pay run or
 *                  invoiced.
 *  accept_billing  the timesheet (and the employee's pay) stays; the next
 *                  invoice bills the client's hours. For a shift already in
 *                  a pay run. Refused once invoiced.
 *  decline         needs a note, which the client sees.
 * The client's approval goes back to waiting either way, the client is told
 * (portal, and email when a provider is set up) and the decision is audited.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose accept or decline.", 400);
  const { action, note } = parsed.data;
  const companyId = auth.companyId;
  const q = await prisma.clientHoursQuery.findFirst({
    where: { id: params.id, companyId },
    include: { shift: { select: { id: true, rosterId: true, startAt: true, endAt: true, workedStart: true, workedEnd: true, breakMins: true, clockInAt: true, clockOutAt: true, tsStatus: true, payRunId: true, invoiceId: true, site: { select: { name: true } } } } },
  });
  if (!q) return jsonError("not found", 404);
  if (q.status !== "OPEN") return jsonError("This query has already been dealt with.", 409);
  if (action === "decline" && (!note || note.length < 3)) return jsonError("Say why you're declining. The client sees this.", 400);
  const s = q.shift;
  const mode = acceptanceMode(s);
  if (action !== "decline" && mode === "LOCKED") {
    const inv = await prisma.invoice.findFirst({ where: { id: s.invoiceId!, companyId }, select: { prefix: true, number: true, status: true } });
    const label = inv ? docLabel(inv.prefix, inv.number) : "an invoice";
    return jsonError(`This shift is already billed on ${label}, so the hours can't change here. ${inv?.status === "DRAFT" ? `Remove it from the draft ${label} first, or decline and adjust the invoice.` : `Decline with a note and issue a credit or adjustment on ${label}.`}`, 409);
  }
  if (action === "accept" && mode === "BILLING_ONLY") {
    return jsonError("This shift is in a pay run, so its timesheet can't change. Accept it for billing only: the timesheet and pay stay as they are and the client's invoice uses their hours.", 409);
  }

  const cur = { start: s.workedStart ?? s.clockInAt ?? s.startAt, end: s.workedEnd ?? s.clockOutAt ?? s.endAt, breakMins: s.breakMins };
  const next = proposedTimes(q, cur);
  if (action !== "decline" && next.end <= next.start) return jsonError("The proposed finish is before the start.", 400);
  const now = new Date();
  const who = actorName(auth);
  const status = action === "decline" ? "DECLINED" : "ACCEPTED";

  const r = await prisma.$transaction(async (tx) => {
    const u = await tx.clientHoursQuery.updateMany({
      where: { id: q.id, status: "OPEN" },
      data: { status, billingOnly: action === "accept_billing", decidedAt: now, decidedBy: who, decisionNote: note || null },
    });
    if (!u.count) return "TAKEN";
    if (action === "accept") {
      // Accepting is the manager agreeing to these hours: the timesheet is approved at them.
      const w = await tx.shift.updateMany({
        where: { id: s.id, payRunId: null, invoiceId: null },
        data: { workedStart: next.start, workedEnd: next.end, breakMins: next.breakMins, tsStatus: "APPROVED", tsApprovedAt: now, tsApprovedBy: who, status: "WORKED" },
      });
      if (!w.count) throw new Error(LOCKED);
    } else if (action === "accept_billing") {
      const w = await tx.shift.count({ where: { id: s.id, invoiceId: null } });
      if (!w) throw new Error(LOCKED);
    }
    // Back to waiting for the client: they approve the (new) hours again.
    await tx.clientShiftApproval.updateMany({
      where: { shiftId: s.id, companyId },
      data: { status: "PENDING", approvedAt: null, approvedByClientUserId: null, approvedByName: null, approvedStart: null, approvedEnd: null, approvedBreakMins: null },
    });
    return "OK";
  }).catch((e) => (e instanceof Error && e.message === LOCKED ? LOCKED : Promise.reject(e)));
  if (r === "TAKEN") return jsonError("This query has already been dealt with.", 409);
  if (r === LOCKED) return jsonError("This shift was paid or invoiced a moment ago, so its hours can't change. Reload and decide again.", 409);

  const { tz } = await getPaySettings(companyId);
  const hm = (d: Date) => formatInTimeZone(d, tz, "HH:mm");
  const day = formatInTimeZone(s.startAt, tz, "EEE d MMM");
  const times = `${hm(next.start)}–${hm(next.end)}, ${next.breakMins} min break`;
  if (action === "accept") {
    await logChanges(companyId, who, [{
      action: "timesheet.client_adjust", shiftId: s.id, rosterId: s.rosterId,
      summary: `Times changed at the client's request: ${times} (“${q.reason}”)`,
      before: { workedStart: s.workedStart, workedEnd: s.workedEnd, breakMins: s.breakMins, clockInAt: s.clockInAt, clockOutAt: s.clockOutAt, tsStatus: s.tsStatus },
      after: { workedStart: next.start, workedEnd: next.end, breakMins: next.breakMins, tsStatus: "APPROVED", queryId: q.id },
    }]);
    await emitTimesheetsApproved(companyId, [s.id]);
  }
  const summary = action === "decline"
    ? `Declined the client's hours query for ${s.site.name} on ${day}: ${note}`
    : action === "accept"
      ? `Accepted the client's hours query for ${s.site.name} on ${day}: timesheet now ${times}; client approval reset to waiting`
      : `Accepted the client's hours query for ${s.site.name} on ${day} for billing only (${times}); timesheet and pay unchanged`;
  await auditAdmin(auth, `client_timesheet.query_${action === "decline" ? "declined" : action === "accept" ? "accepted" : "accepted_billing"}`, {
    targetType: "SHIFT", targetId: s.id, summary,
    meta: { queryId: q.id, clientId: q.clientId, before: cur, proposed: { start: q.proposedStart, end: q.proposedEnd, breakMins: q.proposedBreakMins }, note: note || null },
  });
  await emailQueryDecision({ ...q, status, decisionNote: note || null, billingOnly: action === "accept_billing" }, { startAt: s.startAt, siteName: s.site.name });
  return NextResponse.json({ ok: true, status, billingOnly: action === "accept_billing" });
}
