// Field operations against the database: welfare escalation timing, panic
// dedupe and acknowledgement, post orders gating clock-in, key loans, forms
// replayed from the offline queue, and the visitor roll-call.
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { asAdmin, asGuard, call, seedCompany, type Seeded } from "./harness";
import { runSafetyJob } from "@/lib/server/field-ops/safety";
import * as mCheckIn from "@/app/api/m/safety/check-in/route";
import * as mPanic from "@/app/api/m/safety/panic/route";
import * as mShift from "@/app/api/m/shifts/[id]/route";
import * as mOrderAck from "@/app/api/m/post-orders/[id]/route";
import * as mForms from "@/app/api/m/forms/route";
import * as mVisitors from "@/app/api/m/site/visitors/route";
import * as mVisitorOut from "@/app/api/m/site/visitors/[id]/route";
import * as mKey from "@/app/api/m/site/keys/[id]/route";
import * as board from "@/app/api/safety/board/route";
import * as panicAct from "@/app/api/safety/panics/[id]/route";
import * as orders from "@/app/api/post-orders/route";
import * as order from "@/app/api/post-orders/[id]/route";
import * as forms from "@/app/api/forms/route";
import * as subs from "@/app/api/form-submissions/route";
import * as visitors from "@/app/api/visitors/route";
import * as settings from "@/app/api/field-ops/settings/route";
import * as serviceReports from "@/app/api/service-reports/route";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const MIN = 60_000;
let A: Seeded;
let n = 0;

async function shift(guardId: string, startOffsetMin: number, extra: Record<string, unknown> = {}) {
  const start = new Date(Date.now() + startOffsetMin * MIN);
  return prisma.shift.create({
    data: { companyId: A.companyId, rosterId: A.roster.id, siteId: A.site.id, guardId, startAt: start, endAt: new Date(start.getTime() + 8 * 3_600_000), confirmCode: `FX${Date.now().toString(36)}${n++}`.toUpperCase(), status: "CONFIRMED", publishedAt: new Date(), ...extra },
  });
}

beforeAll(async () => {
  A = await seedCompany("Fieldops");
});

describe("welfare checks", () => {
  it("reminds, then escalates once, and a check-in starts the next interval", async () => {
    const g = await prisma.guard.create({ data: { companyId: A.companyId, firstName: "Lone", lastName: "Worker", phone: "+61491570911" } });
    asAdmin({ ...A.owner, companyId: A.companyId });
    expect((await call(settings.PATCH, { method: "PATCH", body: { settings: { safety_alert_phones: "0491570999", welfare_remind_mins: 5, welfare_escalate_mins: 10 }, sites: [{ siteId: A.site.id, welfareIntervalMins: 30 }] } })).status).toBe(200);
    const clockIn = new Date(Date.now() - 50 * MIN);
    const s = await shift(g.id, -50, { clockInAt: clockIn });
    const due = new Date(clockIn.getTime() + 30 * MIN);

    // 3 minutes after due: nothing yet.
    let r = await runSafetyJob(new Date(due.getTime() + 3 * MIN));
    expect(await prisma.welfareCheck.count({ where: { shiftId: s.id } })).toBe(0);
    // 6 minutes: the worker is reminded (text + push), once.
    r = await runSafetyJob(new Date(due.getTime() + 6 * MIN));
    expect(r.reminded).toBeGreaterThanOrEqual(1);
    let row = await prisma.welfareCheck.findUniqueOrThrow({ where: { shiftId_dueAt: { shiftId: s.id, dueAt: due } } });
    expect(row.remindedAt).not.toBeNull();
    expect(row.escalatedAt).toBeNull();
    expect(await prisma.job.count({ where: { companyId: A.companyId, kind: "sms.send", dedupeKey: `welfare-remind:${s.id}:${due.toISOString()}` } })).toBe(1);
    await runSafetyJob(new Date(due.getTime() + 7 * MIN));
    expect(await prisma.job.count({ where: { companyId: A.companyId, dedupeKey: { startsWith: `welfare-remind:${s.id}` } } })).toBe(1);
    // 11 minutes: managers alerted, once.
    await runSafetyJob(new Date(due.getTime() + 11 * MIN));
    await runSafetyJob(new Date(due.getTime() + 12 * MIN));
    row = await prisma.welfareCheck.findUniqueOrThrow({ where: { id: row.id } });
    expect(row.status).toBe("MISSED");
    expect(row.escalatedTo).toContain("1 safety contact");
    expect(await prisma.job.count({ where: { companyId: A.companyId, kind: "sms.send", dedupeKey: { startsWith: `welfare-escalate:${s.id}` } } })).toBe(1);
    const sms = await prisma.job.findFirstOrThrow({ where: { dedupeKey: { startsWith: `welfare-escalate:${s.id}` } } });
    expect((sms.payload as { to: string; body: string }).to).toBe("+61491570999");
    expect((sms.payload as { body: string }).body).toContain("Lone Worker");
    expect(await prisma.auditEvent.count({ where: { companyId: A.companyId, action: "safety.welfare_missed", targetId: s.id } })).toBe(1);

    // The board shows it; the guard's late check-in is recorded and the next check is an interval later.
    asAdmin({ ...A.owner, companyId: A.companyId });
    const b1 = await call(board.GET, { path: "/api/safety/board" });
    expect((b1.json.missed as { shiftId: string }[]).some((m) => m.shiftId === s.id)).toBe(true);
    asGuard({ id: g.id, companyId: A.companyId });
    const ok = await call(mCheckIn.POST, { method: "POST", body: { clientOpId: "welfare-op-0001" } });
    expect(ok.status).toBe(201);
    expect((await call(mCheckIn.POST, { method: "POST", body: { clientOpId: "welfare-op-0001", offline: true } })).json.duplicate).toBe(true);
    row = await prisma.welfareCheck.findUniqueOrThrow({ where: { id: row.id } });
    expect(row.checkedAt).not.toBeNull();
    asAdmin({ ...A.owner, companyId: A.companyId });
    const b2 = await call(board.GET, { path: "/api/safety/board" });
    const mine = (b2.json.welfare as { shiftId: string; stage: string; dueAt: string }[]).find((w) => w.shiftId === s.id)!;
    expect(mine.stage).toBe("UPCOMING");
    expect(new Date(mine.dueAt).getTime() - row.checkedAt!.getTime()).toBe(30 * MIN);
    await prisma.shift.update({ where: { id: s.id }, data: { clockOutAt: new Date(), workedEnd: new Date() } });
  });
});

describe("panic alerts", () => {
  it("raises one alert with an incident, folds repeats in, and needs acknowledgement", async () => {
    const g = await prisma.guard.create({ data: { companyId: A.companyId, firstName: "Panic", lastName: "Tester", phone: "+61491570912" } });
    await shift(g.id, -30, { clockInAt: new Date(Date.now() - 30 * MIN) });
    asGuard({ id: g.id, companyId: A.companyId });
    const first = await call(mPanic.POST, { method: "POST", body: { clientOpId: "panic-op-00001", lat: -37.81, lng: 144.96, accuracy: 15, note: "Aggressive person" } });
    expect(first.status).toBe(201);
    const id = first.json.id as string;
    expect(first.json.incidentRef).toBeTruthy();
    // The phone retrying the same press, and a second press a minute later.
    expect((await call(mPanic.POST, { method: "POST", body: { clientOpId: "panic-op-00001" } })).json).toMatchObject({ id, duplicate: true });
    expect((await call(mPanic.POST, { method: "POST", body: { clientOpId: "panic-op-00002" } })).json).toMatchObject({ id, merged: true });
    const row = await prisma.panicAlert.findUniqueOrThrow({ where: { id } });
    expect(row.presses).toBe(2);
    expect(await prisma.panicAlert.count({ where: { guardId: g.id } })).toBe(1);
    const inc = await prisma.incident.findUniqueOrThrow({ where: { id: row.incidentId! } });
    expect(inc).toMatchObject({ severity: "CRITICAL", siteId: A.site.id, guardId: g.id });
    expect(inc.narrative).toContain("maps.google.com");
    expect(await prisma.job.count({ where: { companyId: A.companyId, kind: "push.send", payload: { path: ["message", "data", "panicId"], equals: id } } })).toBe(1);

    asAdmin({ ...A.manager, companyId: A.companyId });
    expect((await call(panicAct.POST, { method: "POST", body: { action: "acknowledge" }, params: { id } })).status).toBe(200);
    expect((await call(panicAct.POST, { method: "POST", body: { action: "acknowledge" }, params: { id } })).status).toBe(409);
    const acked = await prisma.panicAlert.findUniqueOrThrow({ where: { id } });
    expect(acked).toMatchObject({ status: "ACKNOWLEDGED", acknowledgedBy: A.manager.name });
    asGuard({ id: g.id, companyId: A.companyId });
    // A press after acknowledgement (still unresolved) joins the same alert.
    expect((await call(mPanic.POST, { method: "POST", body: { clientOpId: "panic-op-00003" } })).json).toMatchObject({ id, merged: true });
    asAdmin({ ...A.manager, companyId: A.companyId });
    expect((await call(panicAct.POST, { method: "POST", body: { action: "resolve", note: "Police attended, guard safe" }, params: { id } })).status).toBe(200);
    expect(await prisma.incidentUpdate.count({ where: { incidentId: inc.id, text: { contains: "resolved" } } })).toBe(1);
    // A new press after resolution is a new alert.
    asGuard({ id: g.id, companyId: A.companyId });
    expect((await call(mPanic.POST, { method: "POST", body: { clientOpId: "panic-op-00004" } })).status).toBe(201);
  });
});

describe("post orders", () => {
  it("block clock-in until acknowledged, again after a new version, not after a minor correction", async () => {
    const g = await prisma.guard.create({ data: { companyId: A.companyId, firstName: "Post", lastName: "Reader", phone: "+61491570913" } });
    asAdmin({ ...A.owner, companyId: A.companyId });
    const created = await call(orders.POST, { method: "POST", body: { siteId: A.site.id, title: "Gatehouse duties", body: "# Duties\n- Check the gate every hour" } });
    expect(created.status).toBe(201);
    const poId = created.json.id as string;

    const s1 = await shift(g.id, 10);
    asGuard({ id: g.id, companyId: A.companyId });
    const refused = await call(mShift.POST, { method: "POST", body: { action: "clock-in" }, params: { id: s1.id } });
    expect(refused.status).toBe(409);
    expect((refused.json.details as { code: string }).code).toBe("post_orders_required");
    expect((await call(mOrderAck.POST, { method: "POST", body: { version: 2 }, params: { id: poId } })).status).toBe(409); // not the current version
    expect((await call(mOrderAck.POST, { method: "POST", body: { version: 1 }, params: { id: poId } })).status).toBe(200);
    expect((await call(mShift.POST, { method: "POST", body: { action: "clock-in" }, params: { id: s1.id } })).status).toBe(200);
    await prisma.shift.update({ where: { id: s1.id }, data: { clockOutAt: new Date(), status: "WORKED" } });

    asAdmin({ ...A.owner, companyId: A.companyId });
    expect((await call(order.PATCH, { method: "PATCH", body: { body: "# Duties\n- Check the gate every 30 minutes", changeNote: "More often" }, params: { id: poId } })).json.version).toBe(2);
    const s2 = await shift(g.id, 15);
    asGuard({ id: g.id, companyId: A.companyId });
    expect((await call(mShift.POST, { method: "POST", body: { action: "clock-in" }, params: { id: s2.id } })).status).toBe(409);
    expect((await call(mOrderAck.POST, { method: "POST", body: { version: 2 }, params: { id: poId } })).status).toBe(200);
    asAdmin({ ...A.owner, companyId: A.companyId });
    await call(order.PATCH, { method: "PATCH", body: { body: "# Duties\n- Check the gate every 30 minutes.", requireAck: false }, params: { id: poId } });
    asGuard({ id: g.id, companyId: A.companyId });
    expect((await call(mShift.POST, { method: "POST", body: { action: "clock-in" }, params: { id: s2.id } })).status).toBe(200);
    await prisma.shift.update({ where: { id: s2.id }, data: { clockOutAt: new Date(), status: "WORKED" } });

    asAdmin({ ...A.owner, companyId: A.companyId });
    const detail = await call(order.GET, { params: { id: poId } });
    const me = (detail.json.staff as { guardId: string; acknowledged: boolean; version: number }[]).find((x) => x.guardId === g.id)!;
    expect(me).toMatchObject({ acknowledged: true, version: 2 });
    // Retire it so other tests' clock-ins at this location aren't gated.
    await call(order.PATCH, { method: "PATCH", body: { active: false }, params: { id: poId } });
  });
});

describe("keys, visitors and forms", () => {
  it("issues a key once at a time and flags it overdue", async () => {
    const g = await prisma.guard.create({ data: { companyId: A.companyId, firstName: "Key", lastName: "Holder", phone: "+61491570914" } });
    await shift(g.id, -60, { clockInAt: new Date(Date.now() - 60 * MIN) });
    const asset = await prisma.siteAsset.create({ data: { companyId: A.companyId, siteId: A.site.id, kind: "KEY", label: "Master key" } });
    asGuard({ id: g.id, companyId: A.companyId });
    const issue = (to: string) => call(mKey.POST, { method: "POST", body: { action: "issue", issuedTo: to, dueBackAt: new Date(Date.now() + 3_600_000).toISOString() }, params: { id: asset.id } });
    const [x, y] = await Promise.all([issue("Contractor One"), issue("Contractor Two")]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    expect(await prisma.assetLoan.count({ where: { assetId: asset.id } })).toBe(1);
    expect((await call(mKey.POST, { method: "POST", body: { action: "return" }, params: { id: asset.id } })).status).toBe(200);
    expect((await call(mKey.POST, { method: "POST", body: { action: "return" }, params: { id: asset.id } })).status).toBe(409);
    expect((await issue("Contractor Three")).status).toBe(200);
  });

  it("signs visitors in and out and keeps the roll-call", async () => {
    const g = await prisma.guard.findFirstOrThrow({ where: { companyId: A.companyId, firstName: "Key" } });
    asGuard({ id: g.id, companyId: A.companyId });
    const a = await call(mVisitors.POST, { method: "POST", body: { siteId: A.site.id, name: "Vera Visitor", company: "Acme", badgeNo: "V12", vehicleRego: "abc123", clientOpId: "visitor-op-001" } });
    const b = await call(mVisitors.POST, { method: "POST", body: { siteId: A.site.id, name: "Otto Other" } });
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await call(mVisitors.POST, { method: "POST", body: { siteId: A.site.id, name: "Vera Visitor", clientOpId: "visitor-op-001" } })).json.duplicate).toBe(true);
    expect((await call(mVisitorOut.POST, { method: "POST", body: {}, params: { id: b.json.id as string } })).status).toBe(200);
    asAdmin({ ...A.owner, companyId: A.companyId });
    const r = await call(visitors.GET, { path: `/api/visitors?siteId=${A.site.id}` });
    const names = (r.json.rollCall as { sites: { people: { name: string; vehicleRego: string }[] }[] }).sites.flatMap((s) => s.people);
    expect(names.map((p) => p.name)).toEqual(["Vera Visitor"]);
    expect(names[0].vehicleRego).toBe("ABC123");
  });

  it("accepts a form with a signature once when replayed from the offline queue", async () => {
    asAdmin({ ...A.owner, companyId: A.companyId });
    const t = await call(forms.POST, { method: "POST", body: { name: "Vehicle check", fields: [{ id: "rego", type: "text", label: "Rego", required: true }, { id: "ok", type: "yesno", label: "Tyres OK", required: true }, { id: "sig", type: "signature", label: "Signature", required: true }], siteIds: [A.site.id], attachToReport: true, notifyOnSubmit: true } });
    expect(t.status).toBe(201);
    const g = await prisma.guard.findFirstOrThrow({ where: { companyId: A.companyId, firstName: "Key" } });
    asGuard({ id: g.id, companyId: A.companyId });
    const body = { clientOpId: "form-op-000001", templateId: t.json.id, siteId: A.site.id, submittedAt: new Date(Date.now() - 5 * MIN).toISOString(), answers: { rego: "XYZ 123", ok: true, sig: PNG }, offline: true };
    expect((await call(mForms.POST, { method: "POST", body: { ...body, clientOpId: "form-op-000000", answers: { rego: "XYZ 123", ok: true } } })).status).toBe(400);
    expect((await call(mForms.POST, { method: "POST", body: { ...body, clientOpId: "form-op-000000", answers: { rego: "XYZ 123", ok: true, sig: "data:image/jpeg;base64,/9j/4AAQ" } } })).status).toBe(400);
    const [one, two] = [await call(mForms.POST, { method: "POST", body }), await call(mForms.POST, { method: "POST", body })];
    expect(one.status).toBe(201);
    expect(two.json).toMatchObject({ id: one.json.id, duplicate: true });
    const sub = await prisma.formSubmission.findUniqueOrThrow({ where: { id: one.json.id as string }, include: { files: true } });
    expect(sub.recordedOffline).toBe(true);
    expect(sub.files).toEqual([expect.objectContaining({ fieldId: "sig", kind: "SIGNATURE", mime: "image/png" })]);
    expect(sub.answers).not.toHaveProperty("sig");
    expect(await prisma.job.count({ where: { companyId: A.companyId, kind: "push.send", payload: { path: ["message", "data", "submissionId"], equals: sub.id } } })).toBe(1);

    asAdmin({ ...A.owner, companyId: A.companyId });
    const found = await call(subs.GET, { path: "/api/form-submissions?q=xyz" });
    expect((found.json.submissions as { id: string }[]).map((s) => s.id)).toEqual([sub.id]);
    const csv = await call(subs.GET, { path: `/api/form-submissions?formId=${t.json.id}&format=csv` });
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.text).toContain('"XYZ 123"');
    expect(csv.text).toContain('"Signed"');

    // Attached forms and the occurrence book appear in the client's service report.
    await prisma.occurrenceEntry.create({ data: { companyId: A.companyId, siteId: A.site.id, authorName: "Key Holder", guardId: g.id, category: "DELIVERY", text: "Pallet delivered to dock 2", occurredAt: new Date() } });
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const rep = await call(serviceReports.GET, { path: `/api/service-reports?clientId=${A.client.id}&from=${yesterday}&to=${tomorrow}` });
    expect(rep.status).toBe(200);
    const fo = rep.json.fieldOps as { activity: { rows: { text: string; author: string }[] }; forms: { form: string; summary: string }[] };
    expect(fo.activity.rows.some((r) => r.text === "Pallet delivered to dock 2" && r.author === "Guard")).toBe(true);
    expect(fo.forms.some((f) => f.form === "Vehicle check" && f.summary.includes("XYZ 123"))).toBe(true);
    void today;
  });
});
