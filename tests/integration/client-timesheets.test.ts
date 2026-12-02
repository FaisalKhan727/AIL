// Client portal: sections, guards on site, licences, timesheet approval and
// hours queries, checked on the route handlers. Every client endpoint is
// scoped to the signed-in client user's company and client; another client's
// or company's shifts and queries are not found.
import { beforeAll, describe, expect, it } from "vitest";
import { asAdmin, asClient, asNobody, call, seedCompany, type Seeded } from "./harness";
import { prisma } from "@/lib/prisma";

import * as me from "@/app/api/client/me/route";
import * as overview from "@/app/api/client/overview/route";
import * as roster from "@/app/api/client/roster/route";
import * as incidents from "@/app/api/client/incidents/route";
import * as documents from "@/app/api/client/documents/route";
import * as guards from "@/app/api/client/guards/route";
import * as licences from "@/app/api/client/licences/route";
import * as timesheets from "@/app/api/client/timesheets/route";
import * as approve from "@/app/api/client/timesheets/approve/route";
import * as queries from "@/app/api/client/timesheets/queries/route";
import * as queryId from "@/app/api/client/timesheets/queries/[id]/route";
import * as adminQueries from "@/app/api/client-queries/route";
import * as adminQuery from "@/app/api/client-queries/[id]/route";
import * as portalSections from "@/app/api/clients/[id]/portal-sections/route";
import * as settings from "@/app/api/settings/route";
import * as timesheetId from "@/app/api/timesheets/[id]/route";
import * as v1Timesheets from "@/app/api/v1/timesheets/route";
import { billableShifts } from "@/lib/server/invoices";
import { runClientTimesheetTasks } from "@/lib/server/client-timesheets";
import { requestsPendingCount } from "@/lib/server/self-service";
import { formatInTimeZone } from "date-fns-tz";

let A: Seeded;
let B: Seeded;
const H = 3_600_000;
const asA = () => asClient({ id: A.clientUser.id, companyId: A.companyId, clientId: A.client.id, name: A.clientUser.name });
const asOtherClient = (u: { id: string }) => asClient({ id: u.id, companyId: A.companyId, clientId: A.otherClient.id, name: "Other client user" });
const ownerA = () => asAdmin({ ...A.owner, companyId: A.companyId });
let n = 0;
async function worked(s: Seeded, siteId: string, startAgoH: number, extra: Record<string, unknown> = {}) {
  const start = new Date(Date.now() - startAgoH * H);
  const end = new Date(start.getTime() + 8 * H);
  return prisma.shift.create({
    data: {
      companyId: s.companyId, rosterId: s.roster.id, siteId, guardId: s.guard.id, startAt: start, endAt: end, breakMins: 30, confirmCode: `CT${Date.now().toString(36)}${n++}`.toUpperCase(),
      status: "CONFIRMED", clockInAt: start, clockOutAt: end, workedStart: start, workedEnd: end, ...extra,
    },
  });
}
const week = (d: Date) => formatInTimeZone(d, "Australia/Melbourne", "yyyy-MM-dd");

beforeAll(async () => {
  A = await seedCompany("Alpha");
  B = await seedCompany("Bravo");
  await prisma.licence.create({ data: { companyId: A.companyId, guardId: A.guard.id, type: "SECURITY_1A", number: "LIC-998877", state: "VIC", expiryDate: new Date(Date.now() + 400 * 86_400_000), verification: "VERIFIED", verifyMethod: "REGISTER", verifiedAt: new Date(), verifiedBy: "Secret Verifier", verifyNote: "private note" } });
});

describe("portal sections", () => {
  it("default shows everything including the new sections", async () => {
    asA();
    const r = await call(me.GET);
    expect(r.status).toBe(200);
    expect(r.json.sections).toEqual(expect.arrayContaining(["guards", "licences", "timesheets", "roster", "incidents", "invoices", "requests"]));
    expect((await call(roster.GET, { path: "/api/client/roster" })).status).toBe(200);
  });

  it("the owner's preset hides the other sections, whose APIs 404", async () => {
    ownerA();
    const p = await call(settings.PATCH, { method: "PATCH", body: { client_portal_sections: JSON.stringify(["guards", "licences", "timesheets"]) } });
    expect(p.status).toBe(200);
    asA();
    expect((await call(me.GET)).json.sections).toEqual(["guards", "timesheets", "licences"]);
    expect((await call(roster.GET, { path: "/api/client/roster" })).status).toBe(404);
    expect((await call(incidents.GET, { path: "/api/client/incidents" })).status).toBe(404);
    expect((await call(documents.GET, { path: "/api/client/documents" })).status).toBe(404);
    expect((await call(guards.GET, { path: "/api/client/guards" })).status).toBe(200);
    const ov = await call(overview.GET);
    expect(ov.status).toBe(200);
    expect(ov.json.alarms).toEqual([]);
    expect(ov.json.timesheets).not.toBeNull();
  });

  it("a manager can't change sections; bad values are refused", async () => {
    asAdmin({ ...A.manager, companyId: A.companyId });
    expect((await call(settings.PATCH, { method: "PATCH", body: { client_portal_sections: "[]" } })).status).toBe(403);
    ownerA();
    expect((await call(settings.PATCH, { method: "PATCH", body: { client_portal_sections: '["hax"]' } })).status).toBe(400);
  });

  it("a per-client override wins, and only for that client; B's client is not found", async () => {
    ownerA();
    expect((await call(portalSections.PUT, { method: "PUT", params: { id: A.client.id }, body: { sections: ["timesheets"] } })).status).toBe(200);
    asA();
    expect((await call(guards.GET, { path: "/api/client/guards" })).status).toBe(404);
    ownerA();
    expect((await call(portalSections.PUT, { method: "PUT", params: { id: A.client.id }, body: { sections: null } })).status).toBe(200);
    expect((await call(portalSections.GET, { params: { id: B.client.id } })).status).toBe(404);
    expect((await call(portalSections.PUT, { method: "PUT", params: { id: B.client.id }, body: { sections: [] } })).status).toBe(404);
    asA();
    expect((await call(guards.GET, { path: "/api/client/guards" })).status).toBe(200);
  });
});

describe("guards on site and licences", () => {
  it("counts guards clocked in now, never exposes phones", async () => {
    const now = Date.now();
    const on = await prisma.shift.create({ data: { companyId: A.companyId, rosterId: A.roster.id, siteId: A.site.id, guardId: A.guard.id, startAt: new Date(now - H), endAt: new Date(now + 3 * H), confirmCode: `ON${now.toString(36)}`.toUpperCase(), status: "CONFIRMED", clockInAt: new Date(now - H) } });
    asA();
    const r = await call(guards.GET, { path: "/api/client/guards" });
    const site = (r.json.locations as { id: string; onDuty: number; guards: { label: string; licence: string }[] }[]).find((l) => l.id === A.site.id)!;
    expect(site.onDuty).toBe(1);
    expect(site.guards[0]).toMatchObject({ label: "Guard 1", licence: "VERIFIED" });
    expect(r.text).not.toContain(A.guard.phone);
    expect(r.text).not.toContain(A.otherSite.id);
    await prisma.shift.delete({ where: { id: on.id } });
  });

  it("licence numbers are hidden until the owner turns them on; never documents or verifier", async () => {
    asA();
    let r = await call(licences.GET, { path: "/api/client/licences" });
    expect(r.status).toBe(200);
    expect(r.text).not.toContain("LIC-998877");
    expect(r.text).not.toMatch(/Secret Verifier|private note/);
    expect(r.text).toContain("Unarmed Guard");
    ownerA();
    await call(settings.PATCH, { method: "PATCH", body: { client_portal_show_licence_numbers: "true" } });
    asA();
    r = await call(licences.GET, { path: "/api/client/licences" });
    expect(r.text).toContain("LIC-998877");
    ownerA();
    await call(settings.PATCH, { method: "PATCH", body: { client_portal_show_licence_numbers: "false" } });
  });
});

describe("timesheet approval and hours queries", () => {
  it("lists only this client's worked shifts; another client's or company's shift is not found", async () => {
    const mine = await worked(A, A.site.id, 30);
    const other = await worked(A, A.otherSite.id, 30);
    const bShift = await worked(B, B.site.id, 30);
    asA();
    const r = await call(timesheets.GET, { path: `/api/client/timesheets?week=${week(mine.startAt)}` });
    expect(r.status).toBe(200);
    const ids = (r.json.rows as { id: string }[]).map((x) => x.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(other.id);
    for (const id of [other.id, bShift.id]) {
      expect((await call(approve.POST, { method: "POST", body: { shiftIds: [id], name: "Pat Client" } })).status).toBe(404);
      expect((await call(queries.POST, { method: "POST", body: { shiftId: id, breakMins: 0, reason: "Not right at all" } })).status).toBe(404);
    }
    // A user of the other client can't approve this client's shift either.
    const otherUser = await prisma.clientUser.create({ data: { companyId: A.companyId, clientId: A.otherClient.id, email: `oc-${Date.now()}@alpha.test`, name: "Other", passwordHash: "x" } });
    asOtherClient(otherUser);
    expect((await call(approve.POST, { method: "POST", body: { shiftIds: [mine.id], name: "Other" } })).status).toBe(404);
    asNobody();
    expect((await call(timesheets.GET, { path: "/api/client/timesheets" })).status).toBe(401);
  });

  it("approves one shift, then approve-all for the week; changing worked times resets it", async () => {
    const s1 = await worked(A, A.site.id, 50);
    const s2 = await worked(A, A.site.id, 26);
    asA();
    expect((await call(approve.POST, { method: "POST", body: { shiftIds: [s1.id], name: "x" } })).status).toBe(400); // name too short
    expect((await call(approve.POST, { method: "POST", body: { shiftIds: [s1.id], name: "Pat Client" } })).json.approved).toBe(1);
    expect((await call(approve.POST, { method: "POST", body: { shiftIds: [s1.id], name: "Pat Client" } })).status).toBe(409);
    const all = await call(approve.POST, { method: "POST", body: { week: week(s2.startAt), name: "Pat Client" } });
    expect(all.json.approved).toBeGreaterThanOrEqual(1);
    const row = await prisma.clientShiftApproval.findUnique({ where: { shiftId: s2.id } });
    expect(row).toMatchObject({ status: "APPROVED", approvedByName: "Pat Client", approvedByClientUserId: A.clientUser.id });
    // The office edits the worked times: back to PENDING, audited.
    ownerA();
    const edit = await call(timesheetId.PATCH, { method: "PATCH", params: { id: s1.id }, body: { action: "edit", end: new Date(s1.endAt.getTime() - H).toISOString() } });
    expect(edit.status).toBe(200);
    expect((await prisma.clientShiftApproval.findUnique({ where: { shiftId: s1.id } }))!.status).toBe("PENDING");
    expect(await prisma.auditEvent.count({ where: { companyId: A.companyId, action: "client_timesheet.approval_reset", targetId: s1.id } })).toBe(1);
    // A change from anywhere else is caught by the scheduled task.
    await prisma.shift.update({ where: { id: s2.id }, data: { breakMins: 0 } });
    await runClientTimesheetTasks();
    expect((await prisma.clientShiftApproval.findUnique({ where: { shiftId: s2.id } }))!.status).toBe("PENDING");
  });

  it("client raises a query → managers texted → admin accepts → times applied, approval reset; another company can't see it", async () => {
    await prisma.setting.upsert({ where: { companyId_key: { companyId: A.companyId, key: "attendance_alert_phones" } }, update: { value: "+61491570110" }, create: { companyId: A.companyId, key: "attendance_alert_phones", value: "+61491570110" } });
    const s = await worked(A, A.site.id, 40);
    asA();
    const endLocal = formatInTimeZone(new Date(s.endAt.getTime() - H), "Australia/Melbourne", "yyyy-MM-dd'T'HH:mm");
    const startLocal = formatInTimeZone(s.startAt, "Australia/Melbourne", "yyyy-MM-dd'T'HH:mm");
    const q = await call(queries.POST, { method: "POST", body: { shiftId: s.id, start: startLocal, end: endLocal, breakMins: 30, reason: "Guard left an hour early" } });
    expect(q.status).toBe(201);
    const qid = q.json.id as string;
    expect((await call(queries.POST, { method: "POST", body: { shiftId: s.id, breakMins: 0, reason: "Second one" } })).status).toBe(409);
    expect((await call(approve.POST, { method: "POST", body: { shiftIds: [s.id], name: "Pat Client" } })).status).toBe(409);
    expect(await prisma.job.count({ where: { companyId: A.companyId, kind: "sms.send", dedupeKey: { startsWith: `client-query:${qid}` } } })).toBe(1);
    expect(await requestsPendingCount(A.companyId)).toBeGreaterThanOrEqual(1);

    // Company B's admin can neither list nor decide it; A's admin sees it.
    asAdmin({ ...B.owner, companyId: B.companyId });
    expect(JSON.stringify((await call(adminQueries.GET, { path: "/api/client-queries" })).json)).not.toContain(qid);
    expect((await call(adminQuery.POST, { method: "POST", params: { id: qid }, body: { action: "accept" } })).status).toBe(404);
    ownerA();
    expect(JSON.stringify((await call(adminQueries.GET, { path: "/api/client-queries" })).json)).toContain(qid);
    expect((await call(adminQuery.POST, { method: "POST", params: { id: qid }, body: { action: "decline" } })).status).toBe(400); // note required
    const acc = await call(adminQuery.POST, { method: "POST", params: { id: qid }, body: { action: "accept" } });
    expect(acc.status).toBe(200);
    const fresh = await prisma.shift.findUniqueOrThrow({ where: { id: s.id } });
    expect(fresh.workedEnd!.getTime()).toBe(Math.floor((s.endAt.getTime() - H) / 60_000) * 60_000); // to the minute
    expect(fresh.tsStatus).toBe("APPROVED");
    expect((await prisma.clientShiftApproval.findUnique({ where: { shiftId: s.id } }))!.status).toBe("PENDING");
    expect(await prisma.emailLog.count({ where: { companyId: A.companyId, toEmail: A.clientUser.email } })).toBeGreaterThanOrEqual(1);
    expect(await prisma.auditEvent.count({ where: { companyId: A.companyId, action: "client_timesheet.query_accepted", targetId: s.id } })).toBe(1);
    // The client sees it accepted and approves the new hours.
    asA();
    const list = await call(queries.GET, { path: "/api/client/timesheets/queries" });
    expect((list.json.queries as { id: string; status: string }[]).find((x) => x.id === qid)!.status).toBe("ACCEPTED");
    expect((await call(approve.POST, { method: "POST", body: { shiftIds: [s.id], name: "Pat Client" } })).status).toBe(200);
    // The public API shows the client's approval.
    const v1 = await call(v1Timesheets.GET, { path: `/api/v1/timesheets?limit=200`, headers: { authorization: `Bearer ${A.key.key}` } });
    expect((v1.json.data as { id: string; clientApproval: { status: string } }[]).find((x) => x.id === s.id)!.clientApproval.status).toBe("APPROVED");
  });

  it("a query on an invoiced shift can't be accepted; paid-only shifts can be accepted for billing", async () => {
    const inv = await worked(A, A.site.id, 60, { invoiceId: A.invoice.id, tsStatus: "APPROVED" });
    const paid = await worked(A, A.site.id, 70, { tsStatus: "APPROVED" });
    const pr = await prisma.payRun.create({ data: { companyId: A.companyId, number: 1, periodStart: new Date(Date.now() - 10 * 86_400_000), periodEnd: new Date(), payDate: new Date(), superRate: 11.5, createdBy: "test" } });
    asA();
    // The client is told to contact the office about an invoiced shift.
    expect((await call(queries.POST, { method: "POST", body: { shiftId: inv.id, breakMins: 0, reason: "No break was taken" } })).status).toBe(409);
    // Raised before invoicing, then invoiced: acceptance is refused with an explanation.
    await prisma.shift.update({ where: { id: inv.id }, data: { invoiceId: null } });
    const q = await call(queries.POST, { method: "POST", body: { shiftId: inv.id, breakMins: 0, reason: "No break was taken" } });
    expect(q.status).toBe(201);
    await prisma.shift.update({ where: { id: inv.id }, data: { invoiceId: A.invoice.id } });
    ownerA();
    const r1 = await call(adminQuery.POST, { method: "POST", params: { id: q.json.id as string }, body: { action: "accept" } });
    expect(r1.status).toBe(409);
    expect(r1.json.error).toMatch(/already billed/);
    expect((await call(adminQuery.POST, { method: "POST", params: { id: q.json.id as string }, body: { action: "accept_billing" } })).status).toBe(409);
    expect((await call(adminQuery.POST, { method: "POST", params: { id: q.json.id as string }, body: { action: "decline", note: "Credit issued on the invoice" } })).status).toBe(200);

    {
      await prisma.shift.update({ where: { id: paid.id }, data: { payRunId: pr.id } });
      asA();
      const q2 = await call(queries.POST, { method: "POST", body: { shiftId: paid.id, breakMins: 0, reason: "No break was taken" } });
      ownerA();
      expect((await call(adminQuery.POST, { method: "POST", params: { id: q2.json.id as string }, body: { action: "accept" } })).status).toBe(409);
      expect((await call(adminQuery.POST, { method: "POST", params: { id: q2.json.id as string }, body: { action: "accept_billing" } })).status).toBe(200);
      const day = formatInTimeZone(paid.startAt, "Australia/Melbourne", "yyyy-MM-dd");
      await prisma.site.update({ where: { id: A.site.id }, data: { billRate: 50 } });
      const b = await billableShifts(A.companyId, A.client.id, day, day);
      const row = b.shifts.find((x) => x.id === paid.id)!;
      expect(row.hours).toBe(8); // billed at the client's hours (no break), pay unchanged
      expect((await prisma.shift.findUniqueOrThrow({ where: { id: paid.id } })).breakMins).toBe(30);
    }
  });

  it("invoice_requires_client_approval leaves out shifts the client hasn't approved; open queries always", async () => {
    const ok = await worked(A, A.site.id, 90, { tsStatus: "APPROVED" });
    const waiting = await worked(A, A.site.id, 92, { tsStatus: "APPROVED" });
    const queried = await worked(A, A.site.id, 94, { tsStatus: "APPROVED" });
    await prisma.site.update({ where: { id: A.site.id }, data: { billRate: 50 } });
    asA();
    await call(approve.POST, { method: "POST", body: { shiftIds: [ok.id], name: "Pat Client" } });
    await call(queries.POST, { method: "POST", body: { shiftId: queried.id, breakMins: 0, reason: "No break was taken" } });
    const from = formatInTimeZone(new Date(Date.now() - 5 * 86_400_000), "Australia/Melbourne", "yyyy-MM-dd");
    const to = formatInTimeZone(new Date(), "Australia/Melbourne", "yyyy-MM-dd");
    let b = await billableShifts(A.companyId, A.client.id, from, to);
    let ids = b.shifts.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining([ok.id, waiting.id]));
    expect(ids).not.toContain(queried.id);
    ownerA();
    await call(settings.PATCH, { method: "PATCH", body: { invoice_requires_client_approval: "true" } });
    b = await billableShifts(A.companyId, A.client.id, from, to);
    ids = b.shifts.map((s) => s.id);
    expect(ids).toContain(ok.id);
    expect(ids).not.toContain(waiting.id);
    expect(ids).not.toContain(queried.id);
    expect(b.clientHold.awaitingClient).toBeGreaterThanOrEqual(1);
    expect(b.clientHold.queried).toBeGreaterThanOrEqual(1);
    await call(settings.PATCH, { method: "PATCH", body: { invoice_requires_client_approval: "false" } });
  });

  it("auto-approves shifts left alone N days after the week ends", async () => {
    const old = await worked(A, A.site.id, 24 * 20);
    const recent = await worked(A, A.site.id, 26);
    const asked = await worked(A, A.site.id, 24 * 21);
    asA();
    await call(queries.POST, { method: "POST", body: { shiftId: asked.id, breakMins: 0, reason: "No break was taken" } });
    ownerA();
    await call(settings.PATCH, { method: "PATCH", body: { client_timesheet_auto_approve_days: "3" } });
    const r = await runClientTimesheetTasks();
    expect(r.autoApproved).toBeGreaterThanOrEqual(1);
    expect((await prisma.clientShiftApproval.findUnique({ where: { shiftId: old.id } }))!.status).toBe("APPROVED_AUTO");
    expect(await prisma.clientShiftApproval.findUnique({ where: { shiftId: recent.id } })).toBeNull();
    expect((await prisma.clientShiftApproval.findUnique({ where: { shiftId: asked.id } }))!.status).toBe("QUERIED");
    // B (auto-approval off) is untouched.
    expect(await prisma.clientShiftApproval.count({ where: { companyId: B.companyId, status: "APPROVED_AUTO" } })).toBe(0);
  });

  it("the client can withdraw their own query, not another client's", async () => {
    const s = await worked(A, A.site.id, 45);
    asA();
    const q = await call(queries.POST, { method: "POST", body: { shiftId: s.id, breakMins: 0, reason: "No break was taken" } });
    const otherUser = await prisma.clientUser.create({ data: { companyId: A.companyId, clientId: A.otherClient.id, email: `oc2-${Date.now()}@alpha.test`, name: "Other", passwordHash: "x" } });
    asOtherClient(otherUser);
    expect((await call(queryId.POST, { method: "POST", params: { id: q.json.id as string }, body: { action: "withdraw" } })).status).toBe(404);
    expect(JSON.stringify((await call(queries.GET, { path: "/api/client/timesheets/queries" })).json)).not.toContain(q.json.id as string);
    asA();
    expect((await call(queryId.POST, { method: "POST", params: { id: q.json.id as string }, body: { action: "withdraw" } })).status).toBe(200);
    expect((await prisma.clientShiftApproval.findUnique({ where: { shiftId: s.id } }))!.status).toBe("PENDING");
  });
});
