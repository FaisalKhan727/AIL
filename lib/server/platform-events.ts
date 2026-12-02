// Webhook events fired from the existing console and staff-app code paths.
// Each loads the v1 representation and emits it; none of them throws, and
// each returns quickly when the company has no webhook endpoints.
import { prisma } from "@/lib/prisma";
import type { WebhookEvent } from "@/lib/platform/webhook-sign";
import { emit } from "@/lib/server/webhooks";
import { incidentOut, invoiceOut, shiftOut, shiftSelect, shiftsById, timesheetOut, clientApprovalSelect } from "@/lib/server/api-v1-shapes";

async function subscribed(companyId: string, event: WebhookEvent): Promise<boolean> {
  return (await prisma.webhookEndpoint.count({ where: { companyId, active: true, events: { has: event } } }).catch(() => 0)) > 0;
}

async function safely(label: string, fn: () => Promise<void>) {
  try { await fn(); } catch (e) { console.error(`[webhooks] ${label}`, e instanceof Error ? e.message : e); }
}

export function emitShifts(companyId: string, event: "shift.created" | "shift.updated", ids: string[]) {
  return safely(event, async () => {
    if (!ids.length || !(await subscribed(companyId, event))) return;
    for (const s of await shiftsById(companyId, ids)) await emit(companyId, event, shiftOut(s));
  });
}

/** After a delete the row is gone, so the caller passes what it had. */
export function emitShiftDeleted(companyId: string, shift: { id: string; rosterId: string; siteId: string; guardId: string | null; startAt: Date; endAt: Date }) {
  return safely("shift.deleted", async () => {
    if (!(await subscribed(companyId, "shift.deleted"))) return;
    await emit(companyId, "shift.deleted", { id: shift.id, object: "shift", rosterId: shift.rosterId, siteId: shift.siteId, employeeId: shift.guardId, startAt: shift.startAt.toISOString(), endAt: shift.endAt.toISOString(), deleted: true });
  });
}

export function emitTimesheetsApproved(companyId: string, shiftIds: string[]) {
  return safely("timesheet.approved", async () => {
    if (!shiftIds.length || !(await subscribed(companyId, "timesheet.approved"))) return;
    const rows = await prisma.shift.findMany({ where: { id: { in: shiftIds }, roster: { companyId }, tsStatus: "APPROVED" }, select: { ...shiftSelect, tsApprovedAt: true, tsApprovedBy: true, ...clientApprovalSelect } });
    for (const r of rows) await emit(companyId, "timesheet.approved", timesheetOut(r));
  });
}

export function emitInvoiceIssued(companyId: string, invoiceId: string) {
  return safely("invoice.issued", async () => {
    if (!(await subscribed(companyId, "invoice.issued"))) return;
    const inv = await prisma.invoice.findFirst({ where: { id: invoiceId, companyId }, include: { lines: { select: { quantity: true, unitPrice: true } } } });
    if (inv) await emit(companyId, "invoice.issued", invoiceOut(inv));
  });
}

export function emitIncidentCreated(companyId: string, incidentId: string) {
  return safely("incident.created", async () => {
    if (!(await subscribed(companyId, "incident.created"))) return;
    const i = await prisma.incident.findFirst({ where: { id: incidentId, companyId } });
    if (i) await emit(companyId, "incident.created", incidentOut(i));
  });
}
