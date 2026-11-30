// HR endpoints: company isolation (another company's employee documents,
// notes and checklist items are 404), the HR access restriction, the
// employee acknowledgement, and the emergency-contact data migration.
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { asAdmin, call, seedCompany, type Seeded } from "./harness";

import * as hr from "@/app/api/guards/[id]/hr/route";
import * as docs from "@/app/api/guards/[id]/documents/route";
import * as notes from "@/app/api/guards/[id]/notes/route";
import * as checklists from "@/app/api/guards/[id]/checklists/route";
import * as leaveBalances from "@/app/api/guards/[id]/leave-balances/route";
import * as contacts from "@/app/api/guards/[id]/emergency-contacts/route";
import * as docId from "@/app/api/hr/documents/[id]/route";
import * as docFile from "@/app/api/hr/documents/[id]/file/route";
import * as noteId from "@/app/api/hr/notes/[id]/route";
import * as itemId from "@/app/api/hr/checklist-items/[id]/route";
import * as settings from "@/app/api/hr/settings/route";
import * as employees from "@/app/api/hr/employees/route";
import * as mDocs from "@/app/api/m/documents/route";
import * as mFile from "@/app/api/m/documents/[id]/file/route";
import * as mAck from "@/app/api/m/documents/[id]/acknowledge/route";

type G = { __session: unknown; __headers: Headers };
function asGuard(g: { id: string; companyId: string }) {
  (globalThis as unknown as G).__session = { user: { id: g.id, companyId: g.companyId, role: "GUARD", name: "guard" }, expires: new Date(Date.now() + 3_600_000).toISOString() };
  (globalThis as unknown as G).__headers = new Headers();
}

async function seedHr(s: Seeded) {
  const doc = await prisma.employeeDocument.create({
    data: {
      companyId: s.companyId, guardId: s.guard.id, category: "CONTRACT", title: "Contract", fileName: "c.pdf", mime: "application/pdf", size: 9,
      visibleToEmployee: true, requiresAcknowledgement: true, uploadedBy: "seed", file: { create: { data: Buffer.from("%PDF-1.7\n") } },
    },
  });
  const note = await prisma.hrNote.create({ data: { companyId: s.companyId, guardId: s.guard.id, kind: "WARNING", level: "VERBAL", date: new Date(), title: "Late", createdBy: "seed" } });
  const item = await prisma.hrChecklistItem.create({ data: { companyId: s.companyId, guardId: s.guard.id, kind: "ONBOARDING", key: "UNIFORM_ISSUED", label: "Uniform issued" } });
  return { doc, note, item };
}

let A: Seeded, B: Seeded;
let a: Awaited<ReturnType<typeof seedHr>>, b: Awaited<ReturnType<typeof seedHr>>;

beforeAll(async () => {
  A = await seedCompany("Hrco");
  B = await seedCompany("Hrother");
  a = await seedHr(A);
  b = await seedHr(B);
});

const ownerA = () => asAdmin({ ...A.owner, companyId: A.companyId });
const managerA = () => asAdmin({ ...A.manager, companyId: A.companyId });

describe("company isolation", () => {
  it("another company's employee HR record, documents, notes, checklists and balances are 404", async () => {
    ownerA();
    const p = { params: { id: B.guard.id } };
    expect((await call(hr.GET, p)).status).toBe(404);
    expect((await call(hr.PATCH, { ...p, method: "PATCH", body: { positionTitle: "x" } })).status).toBe(404);
    expect((await call(docs.GET, p)).status).toBe(404);
    expect((await call(notes.GET, p)).status).toBe(404);
    expect((await call(notes.POST, { ...p, method: "POST", body: { kind: "NOTE", date: "2026-01-01", title: "x" } })).status).toBe(404);
    expect((await call(checklists.GET, p)).status).toBe(404);
    expect((await call(leaveBalances.GET, p)).status).toBe(404);
    expect((await call(contacts.GET, p)).status).toBe(404);
    expect((await call(contacts.PUT, { ...p, method: "PUT", body: { contacts: [] } })).status).toBe(404);
  });

  it("another company's document, note and checklist item ids are 404", async () => {
    ownerA();
    expect((await call(docId.GET, { params: { id: b.doc.id } })).status).toBe(404);
    expect((await call(docId.PATCH, { method: "PATCH", body: { title: "x" }, params: { id: b.doc.id } })).status).toBe(404);
    expect((await call(docId.DELETE, { method: "DELETE", params: { id: b.doc.id } })).status).toBe(404);
    expect((await call(docFile.GET, { params: { id: b.doc.id } })).status).toBe(404);
    expect((await call(noteId.PATCH, { method: "PATCH", body: { title: "x" }, params: { id: b.note.id } })).status).toBe(404);
    expect((await call(noteId.DELETE, { method: "DELETE", params: { id: b.note.id } })).status).toBe(404);
    expect((await call(itemId.PATCH, { method: "PATCH", body: { done: true }, params: { id: b.item.id } })).status).toBe(404);
    // Still there, unchanged.
    expect((await prisma.employeeDocument.findUnique({ where: { id: b.doc.id } }))?.title).toBe("Contract");
    expect((await prisma.hrChecklistItem.findUnique({ where: { id: b.item.id } }))?.completedAt).toBeNull();
    // Its own are fine.
    expect((await call(docFile.GET, { params: { id: a.doc.id } })).status).toBe(200);
  });

  it("an employee can't open or acknowledge another employee's document", async () => {
    asGuard(A.guard);
    expect((await call(mFile.GET, { params: { id: b.doc.id } })).status).toBe(404);
    expect((await call(mAck.POST, { method: "POST", body: { name: "Hrco Guard" }, params: { id: b.doc.id } })).status).toBe(404);
    const list = await call(mDocs.GET);
    expect((list.json.documents as { id: string }[]).map((d) => d.id)).toEqual([a.doc.id]);
  });

  it("the employee list shows only the company's own people", async () => {
    ownerA();
    const r = await call(employees.GET, { path: "/api/hr/employees?active=all" });
    const ids = (r.json.rows as { id: string }[]).map((x) => x.id);
    expect(ids).toContain(A.guard.id);
    expect(ids).not.toContain(B.guard.id);
  });
});

describe("HR access restriction", () => {
  it("managers have access by default; a restricted manager is refused but still sees emergency contacts", async () => {
    managerA();
    expect((await call(hr.GET, { params: { id: A.guard.id } })).status).toBe(200);
    ownerA();
    expect((await call(settings.PUT, { method: "PUT", body: { access: { restricted: true, adminIds: [] } } })).status).toBe(200);
    managerA();
    const refused = await call(notes.GET, { params: { id: A.guard.id } });
    expect(refused.status).toBe(403);
    expect((await call(docFile.GET, { params: { id: a.doc.id } })).status).toBe(403);
    expect((await call(docs.GET, { params: { id: A.guard.id } })).status).toBe(403);
    expect((await call(contacts.GET, { params: { id: A.guard.id } })).status).toBe(200);
    // Owners keep access, and B's ids stay 404 rather than 403.
    expect((await call(docFile.GET, { params: { id: b.doc.id } })).status).toBe(404);
    ownerA();
    expect((await call(notes.GET, { params: { id: A.guard.id } })).status).toBe(200);
    // A manager can't change the setting.
    managerA();
    expect((await call(settings.PUT, { method: "PUT", body: { access: { restricted: false, adminIds: [] } } })).status).toBe(403);
    // Selecting the manager gives access back.
    ownerA();
    expect((await call(settings.PUT, { method: "PUT", body: { access: { restricted: true, adminIds: [A.manager.id] } } })).status).toBe(200);
    managerA();
    expect((await call(notes.GET, { params: { id: A.guard.id } })).status).toBe(200);
    ownerA();
    expect((await call(settings.PUT, { method: "PUT", body: { access: { restricted: true, adminIds: [B.manager.id] } } })).status).toBe(400);
    await call(settings.PUT, { method: "PUT", body: { access: { restricted: false, adminIds: [] } } });
  });

  it("opening a document is audited", async () => {
    ownerA();
    await call(docFile.GET, { params: { id: a.doc.id } });
    const ev = await prisma.auditEvent.findFirst({ where: { companyId: A.companyId, action: "hr.document_viewed", targetId: A.guard.id } });
    expect(ev?.actorId).toBe(A.owner.id);
  });
});

describe("acknowledgement", () => {
  it("is recorded once, with the typed name", async () => {
    asGuard(A.guard);
    expect((await call(mAck.POST, { method: "POST", body: { name: "Someone Else" }, params: { id: a.doc.id } })).status).toBe(400);
    const ok = await call(mAck.POST, { method: "POST", body: { name: "hrco  guard" }, params: { id: a.doc.id } });
    expect(ok.status).toBe(200);
    const again = await call(mAck.POST, { method: "POST", body: { name: "Hrco Guard" }, params: { id: a.doc.id } });
    expect(again.status).toBe(409);
    const row = await prisma.employeeDocument.findUniqueOrThrow({ where: { id: a.doc.id } });
    expect(row.acknowledgedName).toBe("hrco guard");
    expect(row.acknowledgedAt).toBeInstanceOf(Date);
    expect(await prisma.auditEvent.count({ where: { companyId: A.companyId, action: "hr.document_acknowledged" } })).toBe(1);
  });
});

describe("uploads", () => {
  function form(bytes: ArrayLike<number>, extra: Record<string, string> = {}) {
    const fd = new FormData();
    fd.set("file", new File([new Uint8Array(bytes)], "doc.pdf", { type: "application/pdf" }));
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    return fd;
  }
  async function post(fd: FormData) {
    const req = new Request("http://localhost/api", { method: "POST", body: fd });
    const res = await docs.POST(req, { params: { id: A.guard.id } });
    return { status: res.status, json: await res.json() };
  }

  it("stores a real PDF with the sniffed type, and refuses a disguised file", async () => {
    ownerA();
    const ok = await post(form(new TextEncoder().encode("%PDF-1.4\nhello"), { title: "Policy", category: "POLICY", visibleToEmployee: "true" }));
    expect(ok.status).toBe(201);
    expect(ok.json.mime).toBe("application/pdf");
    const bad = await post(form(new TextEncoder().encode("<html><script>x</script>"), { title: "Evil", category: "POLICY" }));
    expect(bad.status).toBe(400);
    const ackHidden = await post(form(new TextEncoder().encode("%PDF-1.4\n"), { category: "CONTRACT", requiresAcknowledgement: "true" }));
    expect(ackHidden.status).toBe(400);
  });
});

describe("emergency contact migration", () => {
  it("the migration's data step copies each single contact into the list, once, losing nothing", async () => {
    const sql = readFileSync(path.join(process.cwd(), "prisma/migrations/20261205100000_hr/migration.sql"), "utf8");
    const insert = sql.slice(sql.indexOf('INSERT INTO "EmergencyContact"'));
    const phone = () => `+614${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
    const full = await prisma.guard.create({ data: { companyId: A.companyId, firstName: "Mig", lastName: "Full", phone: phone(), emergencyName: "Pat Doe", emergencyPhone: "0400 123 456", emergencyRelation: "Mother" } });
    const phoneOnly = await prisma.guard.create({ data: { companyId: A.companyId, firstName: "Mig", lastName: "Phone", phone: phone(), emergencyPhone: "0400 999 000" } });
    const none = await prisma.guard.create({ data: { companyId: A.companyId, firstName: "Mig", lastName: "None", phone: phone(), emergencyRelation: "Friend" } });
    const already = await prisma.guard.create({ data: { companyId: A.companyId, firstName: "Mig", lastName: "Already", phone: phone(), emergencyName: "Old" } });
    await prisma.emergencyContact.create({ data: { companyId: A.companyId, guardId: already.id, name: "New", phone: "1" } });

    await prisma.$executeRawUnsafe(insert);
    await prisma.$executeRawUnsafe(insert); // re-running adds nothing

    const of = (id: string) => prisma.emergencyContact.findMany({ where: { guardId: id } });
    expect((await of(full.id)).map((c) => [c.name, c.phone, c.relationship, c.companyId])).toEqual([["Pat Doe", "0400 123 456", "Mother", A.companyId]]);
    expect((await of(phoneOnly.id)).map((c) => [c.name, c.phone])).toEqual([["Emergency contact", "0400 999 000"]]);
    expect(await of(none.id)).toEqual([]);
    expect((await of(already.id)).map((c) => c.name)).toEqual(["New"]);
    // The legacy columns are left as they were.
    expect((await prisma.guard.findUniqueOrThrow({ where: { id: full.id } })).emergencyName).toBe("Pat Doe");
  });

  it("a record with only the legacy contact is moved across on first read", async () => {
    ownerA();
    const g = await prisma.guard.create({ data: { companyId: A.companyId, firstName: "Late", lastName: "Legacy", phone: `+614${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`, emergencyName: "Kim", emergencyPhone: "0411 000 111" } });
    const r = await call(contacts.GET, { params: { id: g.id } });
    expect((r.json.contacts as { name: string }[]).map((c) => c.name)).toEqual(["Kim"]);
    // Replacing the list clears the legacy columns so a deleted contact can't come back.
    await call(contacts.PUT, { method: "PUT", body: { contacts: [] }, params: { id: g.id } });
    expect((await call(contacts.GET, { params: { id: g.id } })).json.contacts).toEqual([]);
  });
});
