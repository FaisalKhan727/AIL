// Cross-company isolation, checked on the route handlers themselves: an admin,
// client portal user or API key of company A never sees or changes company
// B's records, whatever id it sends.
import { beforeAll, describe, expect, it } from "vitest";
import { asAdmin, asBearer, asClient, asGuard, asNobody, call, seedCompany, type Seeded } from "./harness";
import { prisma } from "@/lib/prisma";

import * as shiftsId from "@/app/api/shifts/[id]/route";
import * as guards from "@/app/api/guards/route";
import * as guardsId from "@/app/api/guards/[id]/route";
import * as sitesId from "@/app/api/sites/[id]/route";
import * as timesheetsId from "@/app/api/timesheets/[id]/route";
import * as invoicesId from "@/app/api/invoices/[id]/route";
import * as incidentsId from "@/app/api/incidents/[id]/route";
import * as conversationsId from "@/app/api/messaging/conversations/[id]/route";
import * as clientIncidents from "@/app/api/client/incidents/route";
import * as audit from "@/app/api/audit/route";
import * as v1Shifts from "@/app/api/v1/shifts/route";
import * as v1ShiftsId from "@/app/api/v1/shifts/[id]/route";
import * as v1Employees from "@/app/api/v1/employees/route";
import * as v1Invoices from "@/app/api/v1/invoices/[id]/route";
import * as v1Sites from "@/app/api/v1/sites/[id]/route";
import * as hrDocs from "@/app/api/guards/[id]/documents/route";
import * as hrNotes from "@/app/api/guards/[id]/notes/route";
import * as hrDocFile from "@/app/api/hr/documents/[id]/file/route";
import * as hrNoteId from "@/app/api/hr/notes/[id]/route";
import * as foPanic from "@/app/api/safety/panics/[id]/route";
import * as foWelfare from "@/app/api/safety/welfare/[id]/route";
import * as foBoard from "@/app/api/safety/board/route";
import * as foSettings from "@/app/api/field-ops/settings/route";
import * as foOrders from "@/app/api/post-orders/route";
import * as foOrder from "@/app/api/post-orders/[id]/route";
import * as foForms from "@/app/api/forms/route";
import * as foForm from "@/app/api/forms/[id]/route";
import * as foSubs from "@/app/api/form-submissions/route";
import * as foSub from "@/app/api/form-submissions/[id]/route";
import * as foFile from "@/app/api/form-submissions/[id]/files/[fileId]/route";
import * as foOccurrence from "@/app/api/occurrence/route";
import * as foEntry from "@/app/api/occurrence/[id]/route";
import * as foEntryPhoto from "@/app/api/occurrence/[id]/photo/route";
import * as foVisitors from "@/app/api/visitors/route";
import * as foVisitor from "@/app/api/visitors/[id]/route";
import * as foAssets from "@/app/api/assets/route";
import * as foAsset from "@/app/api/assets/[id]/route";
import * as mSafety from "@/app/api/m/safety/route";
import * as mPanic from "@/app/api/m/safety/panic/route";
import * as mLog from "@/app/api/m/site/log/route";
import * as mVisitors from "@/app/api/m/site/visitors/route";
import * as mVisitorOut from "@/app/api/m/site/visitors/[id]/route";
import * as mKey from "@/app/api/m/site/keys/[id]/route";
import * as mOrders from "@/app/api/m/post-orders/route";
import * as mOrderAck from "@/app/api/m/post-orders/[id]/route";
import * as mForms from "@/app/api/m/forms/route";
import * as clientActivity from "@/app/api/client/activity/route";
import * as clientEntryPhoto from "@/app/api/client/activity/[id]/photo/route";
import * as clientVisitors from "@/app/api/client/visitors/route";
import * as clientGuards from "@/app/api/client/guards/route";
import * as clientLicences from "@/app/api/client/licences/route";
import * as clientTimesheets from "@/app/api/client/timesheets/route";
import * as clientApprove from "@/app/api/client/timesheets/approve/route";
import * as clientQueries from "@/app/api/client/timesheets/queries/route";
import * as clientQueryId from "@/app/api/client/timesheets/queries/[id]/route";
import * as adminClientQueries from "@/app/api/client-queries/route";
import * as adminClientQuery from "@/app/api/client-queries/[id]/route";
import * as clientPortalSections from "@/app/api/clients/[id]/portal-sections/route";

let A: Seeded;
let B: Seeded;

beforeAll(async () => {
  A = await seedCompany("Alpha");
  B = await seedCompany("Bravo");
});

describe("console admin of company A", () => {
  const admin = () => asAdmin({ ...A.owner, companyId: A.companyId });

  it("can't edit or delete company B's shift", async () => {
    admin();
    expect((await call(shiftsId.PATCH, { method: "PATCH", body: { notes: "x" }, params: { id: B.shift.id } })).status).toBe(404);
    expect((await call(shiftsId.DELETE, { method: "DELETE", params: { id: B.shift.id } })).status).toBe(404);
  });

  it("lists only its own employees and can't open B's", async () => {
    admin();
    const list = await call(guards.GET, { path: "/api/guards" });
    expect(list.status).toBe(200);
    const ids = (list.json as unknown as { id: string }[]).map((g) => g.id);
    expect(ids).toContain(A.guard.id);
    expect(ids).not.toContain(B.guard.id);
    expect((await call(guardsId.GET, { params: { id: B.guard.id } })).status).toBe(404);
    expect((await call(guardsId.PATCH, { method: "PATCH", body: { active: false }, params: { id: B.guard.id } })).status).toBe(404);
  });

  it("can't read B's location", async () => {
    admin();
    expect((await call(sitesId.GET, { params: { id: A.site.id } })).status).toBe(200);
    expect((await call(sitesId.GET, { params: { id: B.site.id } })).status).toBe(404);
  });

  it("can't act on B's timesheet", async () => {
    admin();
    expect((await call(timesheetsId.PATCH, { method: "PATCH", body: { action: "reopen" }, params: { id: B.shift.id } })).status).toBe(404);
  });

  it("can't read B's invoice", async () => {
    admin();
    expect((await call(invoicesId.GET, { params: { id: A.invoice.id } })).status).toBe(200);
    expect((await call(invoicesId.GET, { params: { id: B.invoice.id } })).status).toBe(404);
  });

  it("can't change B's incident", async () => {
    admin();
    expect((await call(incidentsId.PATCH, { method: "PATCH", body: { status: "RESOLVED" }, params: { id: B.incident.id } })).status).toBe(404);
  });

  it("can't open B's conversation", async () => {
    admin();
    expect((await call(conversationsId.GET, { params: { id: A.conversation.id } })).status).toBe(200);
    expect((await call(conversationsId.GET, { params: { id: B.conversation.id } })).status).toBe(404);
  });

  it("sees only its own audit events, and managers see none", async () => {
    admin();
    const r = await call(audit.GET, { path: "/api/audit" });
    expect(r.status).toBe(200);
    const events = (r.json.events as { companyId: string; summary: string }[]);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.companyId === A.companyId)).toBe(true);
    asAdmin({ ...A.manager, companyId: A.companyId });
    expect((await call(audit.GET, { path: "/api/audit" })).status).toBe(403);
  });

  it("can't read B's employee documents or HR notes (tests/integration/hr.test.ts covers the rest)", async () => {
    const doc = await prisma.employeeDocument.create({ data: { companyId: B.companyId, guardId: B.guard.id, category: "ID", title: "B id", fileName: "b.pdf", mime: "application/pdf", size: 9, uploadedBy: "seed", file: { create: { data: Buffer.from("%PDF-1.7\n") } } } });
    const note = await prisma.hrNote.create({ data: { companyId: B.companyId, guardId: B.guard.id, kind: "NOTE", date: new Date(), title: "B note", createdBy: "seed" } });
    admin();
    expect((await call(hrDocs.GET, { params: { id: B.guard.id } })).status).toBe(404);
    expect((await call(hrNotes.GET, { params: { id: B.guard.id } })).status).toBe(404);
    expect((await call(hrDocFile.GET, { params: { id: doc.id } })).status).toBe(404);
    expect((await call(hrNoteId.DELETE, { method: "DELETE", params: { id: note.id } })).status).toBe(404);
    expect(await prisma.hrNote.count({ where: { id: note.id } })).toBe(1);
  });

  it("is refused without a session", async () => {
    asNobody();
    expect((await call(guards.GET, { path: "/api/guards" })).status).toBe(401);
  });
});

describe("client portal user of company A", () => {
  it("sees incidents at its own client's locations only", async () => {
    asClient({ id: A.clientUser.id, companyId: A.companyId, clientId: A.client.id, name: A.clientUser.name });
    const r = await call(clientIncidents.GET, { path: "/api/client/incidents" });
    expect(r.status).toBe(200);
    const ids = (r.json.incidents as { id: string }[]).map((i) => i.id);
    expect(ids).toContain(A.incident.id);
    expect(ids).not.toContain(A.otherIncident.id); // same company, other client
    expect(ids).not.toContain(B.incident.id);
  });

  it("can't use admin endpoints", async () => {
    asClient({ id: A.clientUser.id, companyId: A.companyId, clientId: A.client.id, name: A.clientUser.name });
    expect((await call(guards.GET, { path: "/api/guards" })).status).toBe(403);
  });

  it("can't pose as another company's client", async () => {
    // A forged session naming B's company is refused by the database re-check.
    asClient({ id: A.clientUser.id, companyId: B.companyId, clientId: B.client.id, name: "forged" });
    expect((await call(clientIncidents.GET, { path: "/api/client/incidents" })).status).toBe(401);
  });

  it("client timesheets, guards and licences only cover its own client's shifts (client-timesheets.test.ts covers the rest)", async () => {
    asClient({ id: A.clientUser.id, companyId: A.companyId, clientId: A.client.id, name: A.clientUser.name });
    for (const h of [clientGuards.GET, clientLicences.GET, clientTimesheets.GET, clientQueries.GET]) expect((await call(h, { path: "/api/client/x" })).status).toBe(200);
    expect((await call(clientApprove.POST, { method: "POST", body: { shiftIds: [B.shift.id], name: "Forged" } })).status).toBe(404);
    expect((await call(clientQueries.POST, { method: "POST", body: { shiftId: B.shift.id, breakMins: 0, reason: "Not right at all" } })).status).toBe(404);
    const bq = await prisma.clientHoursQuery.create({ data: { companyId: B.companyId, clientId: B.client.id, shiftId: B.shift.id, reason: "B's query", createdByClientUserId: B.clientUser.id, createdByName: "B" } });
    expect((await call(clientQueryId.POST, { method: "POST", params: { id: bq.id }, body: { action: "withdraw" } })).status).toBe(404);
    // Console endpoints for client queries and portal sections are company-scoped too.
    asAdmin({ ...A.owner, companyId: A.companyId });
    expect(JSON.stringify((await call(adminClientQueries.GET, { path: "/api/client-queries?status=all" })).json)).not.toContain(bq.id);
    expect((await call(adminClientQuery.POST, { method: "POST", params: { id: bq.id }, body: { action: "decline", note: "nope" } })).status).toBe(404);
    expect((await call(clientPortalSections.GET, { params: { id: B.client.id } })).status).toBe(404);
    expect((await call(clientPortalSections.PUT, { method: "PUT", params: { id: B.client.id }, body: { sections: [] } })).status).toBe(404);
    expect(await prisma.clientHoursQuery.count({ where: { id: bq.id, status: "OPEN" } })).toBe(1);
  });
});

describe("API key of company A", () => {
  it("lists only company A's shifts and employees", async () => {
    asBearer(A.key.key);
    const shifts = await call(v1Shifts.GET, { path: "/api/v1/shifts?limit=200" });
    expect(shifts.status).toBe(200);
    const ids = (shifts.json.data as { id: string }[]).map((s) => s.id);
    expect(ids).toContain(A.shift.id);
    expect(ids).not.toContain(B.shift.id);
    const emps = await call(v1Employees.GET, { path: "/api/v1/employees" });
    expect((emps.json.data as { id: string }[]).map((e) => e.id)).not.toContain(B.guard.id);
  });

  it("gets 404 for company B's ids", async () => {
    asBearer(A.key.key);
    expect((await call(v1ShiftsId.GET, { path: `/api/v1/shifts/${B.shift.id}`, params: { id: B.shift.id } })).status).toBe(404);
    expect((await call(v1ShiftsId.PATCH, { method: "PATCH", path: `/api/v1/shifts/${B.shift.id}`, body: { notes: "x" }, params: { id: B.shift.id } })).status).toBe(404);
    expect((await call(v1Invoices.GET, { path: `/api/v1/invoices/${B.invoice.id}`, params: { id: B.invoice.id } })).status).toBe(404);
    expect((await call(v1Sites.GET, { path: `/api/v1/sites/${B.site.id}`, params: { id: B.site.id } })).status).toBe(404);
  });

  it("can't create a shift at company B's location or for B's employee", async () => {
    asBearer(A.key.key);
    const start = new Date(Date.now() + 86_400_000);
    const body = { siteId: B.site.id, startAt: start.toISOString(), endAt: new Date(start.getTime() + 4 * 3_600_000).toISOString() };
    expect((await call(v1Shifts.POST, { method: "POST", path: "/api/v1/shifts", body })).status).toBe(404);
    expect((await call(v1Shifts.POST, { method: "POST", path: "/api/v1/shifts", body: { ...body, siteId: A.site.id, employeeId: B.guard.id } })).status).toBe(404);
  });
});

// ---- Field operations: safety, occurrence book, visitors, keys, post orders, forms
describe("field operations across companies", () => {
  let b: Record<string, string>;
  let aEntries: Record<string, string>;

  beforeAll(async () => {
    const now = Date.now();
    // A's guard is on shift now at A's location (needed for the staff app's location check).
    await prisma.shift.create({ data: { companyId: A.companyId, rosterId: A.roster.id, siteId: A.site.id, guardId: A.guard.id, startAt: new Date(now - 3_600_000), endAt: new Date(now + 4 * 3_600_000), confirmCode: `FO${now.toString(36)}`.slice(0, 10).toUpperCase(), status: "CONFIRMED", publishedAt: new Date(), clockInAt: new Date(now - 3_600_000) } });
    const panic = await prisma.panicAlert.create({ data: { companyId: B.companyId, guardId: B.guard.id, siteId: B.site.id, triggeredAt: new Date() } });
    const missed = await prisma.welfareCheck.create({ data: { companyId: B.companyId, shiftId: B.shift.id, guardId: B.guard.id, siteId: B.site.id, dueAt: new Date(now - 600_000), status: "MISSED", escalatedAt: new Date() } });
    const order = await prisma.postOrder.create({ data: { companyId: B.companyId, siteId: B.site.id, title: "B orders", currentVersion: 1, versions: { create: { companyId: B.companyId, version: 1, body: "B only instructions", publishedBy: "B" } } } });
    const form = await prisma.formTemplate.create({ data: { companyId: B.companyId, name: "B form", fields: [{ id: "q", type: "text", label: "Q", required: false }] } });
    const sub = await prisma.formSubmission.create({ data: { companyId: B.companyId, templateId: form.id, templateName: "B form", version: 1, submittedBy: "B guard", submittedAt: new Date(), searchText: "bravo secret", files: { create: { fieldId: "q", kind: "PHOTO", mime: "image/png", size: 10, data: Buffer.from("x") } } }, include: { files: true } });
    const entry = await prisma.occurrenceEntry.create({ data: { companyId: B.companyId, siteId: B.site.id, authorName: "B guard", category: "OBSERVATION", text: "Bravo entry", occurredAt: new Date(), photo: { create: { mime: "image/png", size: 1, data: Buffer.from("x") } } } });
    const visitor = await prisma.visitorLog.create({ data: { companyId: B.companyId, siteId: B.site.id, name: "Bravo Visitor", signedInAt: new Date(), signedInBy: "B" } });
    const asset = await prisma.siteAsset.create({ data: { companyId: B.companyId, siteId: B.site.id, kind: "KEY", label: "B key" } });
    b = { panic: panic.id, missed: missed.id, order: order.id, form: form.id, sub: sub.id, file: sub.files[0].id, entry: entry.id, visitor: visitor.id, asset: asset.id };
    const mine = await prisma.occurrenceEntry.create({ data: { companyId: A.companyId, siteId: A.site.id, authorName: "Alpha Guard", guardId: A.guard.id, category: "PATROL", text: "Alpha own client entry", occurredAt: new Date() } });
    const hidden = await prisma.occurrenceEntry.create({ data: { companyId: A.companyId, siteId: A.site.id, authorName: "Alpha Guard", guardId: A.guard.id, category: "OTHER", text: "Internal note", occurredAt: new Date(), clientVisible: false } });
    const other = await prisma.occurrenceEntry.create({ data: { companyId: A.companyId, siteId: A.otherSite.id, authorName: "Alpha Guard", category: "PATROL", text: "Other client entry", occurredAt: new Date() } });
    await prisma.visitorLog.create({ data: { companyId: A.companyId, siteId: A.site.id, name: "Alpha Visitor", signedInAt: new Date(), signedInBy: "A", phone: "+61400000000" } });
    aEntries = { mine: mine.id, hidden: hidden.id, other: other.id };
  });

  it("console admin of A gets 404 for B's records", async () => {
    asAdmin({ ...A.owner, companyId: A.companyId });
    const p = (id: string) => ({ params: { id } });
    expect((await call(foPanic.POST, { method: "POST", body: { action: "acknowledge" }, ...p(b.panic) })).status).toBe(404);
    expect((await call(foWelfare.POST, { method: "POST", body: { note: "called" }, ...p(b.missed) })).status).toBe(404);
    expect((await call(foOrder.GET, p(b.order))).status).toBe(404);
    expect((await call(foOrder.PATCH, { method: "PATCH", body: { body: "Changed by A, long enough" }, ...p(b.order) })).status).toBe(404);
    expect((await call(foForm.PATCH, { method: "PATCH", body: { name: "Mine now" }, ...p(b.form) })).status).toBe(404);
    expect((await call(foForm.DELETE, { method: "DELETE", ...p(b.form) })).status).toBe(404);
    expect((await call(foSub.GET, p(b.sub))).status).toBe(404);
    expect((await call(foFile.GET, { params: { id: b.sub, fileId: b.file } })).status).toBe(404);
    expect((await call(foEntry.PATCH, { method: "PATCH", body: { reviewed: true }, ...p(b.entry) })).status).toBe(404);
    expect((await call(foEntryPhoto.GET, p(b.entry))).status).toBe(404);
    expect((await call(foVisitor.PATCH, { method: "PATCH", body: { action: "sign-out" }, ...p(b.visitor) })).status).toBe(404);
    expect((await call(foAsset.PATCH, { method: "PATCH", body: { action: "issue", issuedTo: "Someone" }, ...p(b.asset) })).status).toBe(404);
    // Creating records at B's location is refused.
    expect((await call(foOccurrence.POST, { method: "POST", body: { siteId: B.site.id, category: "OBSERVATION", text: "x at B" } })).status).toBe(404);
    expect((await call(foVisitors.POST, { method: "POST", body: { siteId: B.site.id, name: "Spy" } })).status).toBe(404);
    expect((await call(foAssets.POST, { method: "POST", body: { siteId: B.site.id, kind: "KEY", label: "Spy key" } })).status).toBe(404);
    expect((await call(foOrders.POST, { method: "POST", body: { siteId: B.site.id, title: "Spy", body: "Spy instructions here" } })).status).toBe(404);
    expect((await call(foSettings.PATCH, { method: "PATCH", body: { sites: [{ siteId: B.site.id, welfareIntervalMins: 30 }] } })).status).toBe(404);
  });

  it("console lists show only A's records", async () => {
    asAdmin({ ...A.owner, companyId: A.companyId });
    const occ = await call(foOccurrence.GET, { path: "/api/occurrence" });
    expect(JSON.stringify(occ.json)).not.toContain("Bravo entry");
    expect(JSON.stringify(occ.json)).toContain("Alpha own client entry");
    expect(JSON.stringify((await call(foVisitors.GET, { path: "/api/visitors" })).json)).not.toContain("Bravo Visitor");
    expect(JSON.stringify((await call(foOrders.GET, { path: "/api/post-orders" })).json)).not.toContain("B orders");
    expect(JSON.stringify((await call(foForms.GET, { path: "/api/forms" })).json)).not.toContain("B form");
    expect(JSON.stringify((await call(foSubs.GET, { path: "/api/form-submissions?q=bravo" })).json)).not.toContain(b.sub);
    const board = await call(foBoard.GET, { path: "/api/safety/board" });
    expect(board.status).toBe(200);
    expect(JSON.stringify(board.json)).not.toContain(b.panic);
  });

  it("A's guard can't use B's locations or records", async () => {
    asGuard({ id: A.guard.id, companyId: A.companyId });
    expect((await call(mLog.GET, { path: `/api/m/site/log?siteId=${A.site.id}` })).status).toBe(200);
    expect((await call(mLog.GET, { path: `/api/m/site/log?siteId=${B.site.id}` })).status).toBe(404);
    expect((await call(mLog.POST, { method: "POST", body: { siteId: B.site.id, category: "OBSERVATION", text: "at B" } })).status).toBe(404);
    expect((await call(mVisitors.POST, { method: "POST", body: { siteId: B.site.id, name: "Spy" } })).status).toBe(404);
    expect((await call(mVisitorOut.POST, { method: "POST", body: {}, params: { id: b.visitor } })).status).toBe(404);
    expect((await call(mKey.POST, { method: "POST", body: { action: "return" }, params: { id: b.asset } })).status).toBe(404);
    expect((await call(mOrderAck.POST, { method: "POST", body: { version: 1 }, params: { id: b.order } })).status).toBe(404);
    expect((await call(mForms.POST, { method: "POST", body: { templateId: b.form, answers: { q: "x" } } })).status).toBe(404);
    expect(JSON.stringify((await call(mOrders.GET, { path: "/api/m/post-orders" })).json)).not.toContain("B only instructions");
    // A guard session can't reach console endpoints.
    expect((await call(foBoard.GET, { path: "/api/safety/board" })).status).toBe(403);
  });

  it("A's client sees its own locations' activity, never internal notes or B's", async () => {
    asClient({ id: A.clientUser.id, companyId: A.companyId, clientId: A.client.id, name: A.clientUser.name });
    const r = await call(clientActivity.GET, { path: "/api/client/activity" });
    expect(r.status).toBe(200);
    const ids = (r.json.entries as { id: string }[]).map((e) => e.id);
    expect(ids).toContain(aEntries.mine);
    expect(ids).not.toContain(aEntries.hidden);
    expect(ids).not.toContain(aEntries.other);
    expect(ids).not.toContain(b.entry);
    // Guard names follow client_portal_show_names (off by default).
    expect((r.json.entries as { author: string }[]).every((e) => e.author === "Guard" || e.author === "Office")).toBe(true);
    expect((await call(clientEntryPhoto.GET, { params: { id: b.entry } })).status).toBe(404);
    // The visitor log is shared only when the company turns it on.
    expect((await call(clientVisitors.GET, { path: "/api/client/visitors" })).status).toBe(404);
    await prisma.setting.create({ data: { companyId: A.companyId, key: "client_portal_show_visitors", value: "true" } });
    const v = await call(clientVisitors.GET, { path: "/api/client/visitors" });
    expect(v.status).toBe(200);
    expect(JSON.stringify(v.json)).toContain("Alpha Visitor");
    expect(JSON.stringify(v.json)).not.toContain("Bravo Visitor");
    expect(JSON.stringify(v.json)).not.toContain("+61400000000"); // phone numbers aren't shared
  });

  it("refuses field operations endpoints without a session", async () => {
    asNobody();
    expect((await call(foBoard.GET, { path: "/api/safety/board" })).status).toBe(401);
    expect((await call(mSafety.GET, { path: "/api/m/safety" })).status).toBe(401);
    expect((await call(mPanic.POST, { method: "POST", body: {} })).status).toBe(401);
  });
});
