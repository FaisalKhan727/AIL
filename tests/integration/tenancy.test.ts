// Cross-company isolation, checked on the route handlers themselves: an admin,
// client portal user or API key of company A never sees or changes company
// B's records, whatever id it sends.
import { beforeAll, describe, expect, it } from "vitest";
import { asAdmin, asBearer, asClient, asNobody, call, seedCompany, type Seeded } from "./harness";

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
import { prisma } from "@/lib/prisma";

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
