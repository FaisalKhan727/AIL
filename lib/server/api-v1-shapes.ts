// The stable v1 representations, shared by the public API and webhook
// payloads. Changing a field here is a breaking change for integrators: add
// fields, don't rename or remove them.
import { prisma } from "@/lib/prisma";
import { iso, num } from "@/lib/server/api-v1";
import { invoiceTotals } from "@/lib/ops";
import { docLabel } from "@/lib/billing";
import { effectiveApproval } from "@/lib/client-timesheets";

export const shiftSelect = {
  id: true, rosterId: true, siteId: true, guardId: true, startAt: true, endAt: true, role: true, notes: true, status: true,
  publishedAt: true, confirmedAt: true, clockInAt: true, clockOutAt: true, workedStart: true, workedEnd: true, breakMins: true,
  tsStatus: true, createdAt: true, updatedAt: true,
} as const;

type ShiftRow = {
  id: string; rosterId: string; siteId: string; guardId: string | null; startAt: Date; endAt: Date; role: string | null; notes: string | null; status: string;
  publishedAt: Date | null; confirmedAt: Date | null; clockInAt: Date | null; clockOutAt: Date | null; workedStart: Date | null; workedEnd: Date | null;
  breakMins: number; tsStatus: string; createdAt: Date; updatedAt: Date;
};

export function shiftOut(s: ShiftRow) {
  return {
    id: s.id, object: "shift", rosterId: s.rosterId, siteId: s.siteId, employeeId: s.guardId,
    startAt: iso(s.startAt), endAt: iso(s.endAt), role: s.role, notes: s.notes, status: s.status,
    published: Boolean(s.publishedAt), confirmedAt: iso(s.confirmedAt), clockInAt: iso(s.clockInAt), clockOutAt: iso(s.clockOutAt),
    timesheetStatus: s.tsStatus, createdAt: iso(s.createdAt), updatedAt: iso(s.updatedAt),
  };
}

/** Select for timesheetOut's client approval (a new field in v1, so not a breaking change). */
export const clientApprovalSelect = { clientApproval: { select: { status: true, approvedAt: true, approvedStart: true, approvedEnd: true, approvedBreakMins: true } } } as const;
type ApprovalCols = { status: string; approvedAt: Date | null; approvedStart: Date | null; approvedEnd: Date | null; approvedBreakMins: number | null } | null;

export function timesheetOut(s: ShiftRow & { tsApprovedAt: Date | null; tsApprovedBy: string | null; clientApproval?: ApprovalCols }) {
  const client = effectiveApproval(s.clientApproval ?? null, s);
  const start = s.workedStart ?? s.clockInAt ?? s.startAt;
  const end = s.workedEnd ?? s.clockOutAt ?? s.endAt;
  const mins = Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000) - s.breakMins);
  return {
    id: s.id, object: "timesheet", shiftId: s.id, employeeId: s.guardId, siteId: s.siteId,
    scheduledStart: iso(s.startAt), scheduledEnd: iso(s.endAt), workedStart: iso(start), workedEnd: iso(end),
    breakMinutes: s.breakMins, workedHours: Math.round((mins / 60) * 100) / 100,
    status: s.tsStatus, approvedAt: iso(s.tsApprovedAt), approvedBy: s.tsApprovedBy,
    // The client's own sign-off in the client portal, separate from the company's approval.
    clientApproval: { status: client, approvedAt: client === "APPROVED" || client === "APPROVED_AUTO" ? iso(s.clientApproval?.approvedAt ?? null) : null },
  };
}

export function invoiceOut(i: {
  id: string; number: number; prefix: string; clientId: string; status: string; periodStart: Date; periodEnd: Date; issuedAt: Date | null; dueAt: Date | null; paidAt: Date | null;
  gstRate: { toString(): string }; createdAt: Date; lines: { quantity: { toString(): string }; unitPrice: { toString(): string } }[];
}) {
  const t = invoiceTotals(i.lines.map((l) => ({ quantity: Number(l.quantity.toString()), unitPrice: Number(l.unitPrice.toString()) })), num(i.gstRate) ?? 0);
  return {
    id: i.id, object: "invoice", number: docLabel(i.prefix, i.number), clientId: i.clientId, status: i.status,
    periodStart: iso(i.periodStart), periodEnd: iso(i.periodEnd), issuedAt: iso(i.issuedAt), dueAt: iso(i.dueAt), paidAt: iso(i.paidAt),
    subtotal: t.subtotal, gst: t.gst, total: t.total, currency: "AUD", createdAt: iso(i.createdAt),
  };
}

export function incidentOut(i: { id: string; ref: number; siteId: string; guardId: string | null; type: string; severity: string; status: string; occurredAt: Date; createdAt: Date }) {
  return { id: i.id, object: "incident", ref: `INC-${i.ref}`, siteId: i.siteId, employeeId: i.guardId, type: i.type, severity: i.severity, status: i.status, occurredAt: iso(i.occurredAt), createdAt: iso(i.createdAt) };
}

export async function shiftsById(companyId: string, ids: string[]) {
  if (!ids.length) return [];
  return prisma.shift.findMany({ where: { id: { in: ids }, roster: { companyId } }, select: shiftSelect });
}
