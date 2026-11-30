// Patrol set-up and checkpoint scanning across companies: an admin, guard or
// API key of company A never sees or scans company B's sites, sub-sites,
// checkpoints, patrols or jobs, and scans are only recorded on the guard's
// own job under way.
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { newCheckpointToken } from "@/lib/patrol/tokens";
import { asAdmin, asBearer, call, seedCompany, type Seeded } from "./harness";

import * as patrolSitesId from "@/app/api/patrol-sites/[id]/route";
import * as zones from "@/app/api/patrol-zones/route";
import * as zonesId from "@/app/api/patrol-zones/[id]/route";
import * as checkpoints from "@/app/api/checkpoints/route";
import * as checkpointsId from "@/app/api/checkpoints/[id]/route";
import * as labels from "@/app/api/checkpoints/labels/route";
import * as runs from "@/app/api/patrol-runs/route";
import * as runsId from "@/app/api/patrol-runs/[id]/route";
import * as jobsId from "@/app/api/patrol-jobs/[id]/route";
import * as mPatrol from "@/app/api/m/patrol/[id]/route";
import * as mScan from "@/app/api/m/patrol/scan/route";
import * as mSync from "@/app/api/m/patrol/sync/route";
import * as mTags from "@/app/api/m/patrol/tags/route";
import * as v1Jobs from "@/app/api/v1/patrol-jobs/route";
import * as v1JobsId from "@/app/api/v1/patrol-jobs/[id]/route";

function asGuard(g: { id: string; companyId: string }) {
  const x = globalThis as unknown as { __session: unknown; __headers: Headers };
  x.__session = { user: { id: g.id, companyId: g.companyId, role: "GUARD", name: "Guard" }, expires: new Date(Date.now() + 3_600_000).toISOString() };
  x.__headers = new Headers();
}

async function seedPatrol(s: Seeded) {
  const zone = await prisma.siteZone.create({ data: { companyId: s.companyId, siteId: s.site.id, name: "Building A", accessNotes: "Gate 1234" } });
  const qr = await prisma.checkpoint.create({ data: { companyId: s.companyId, siteId: s.site.id, zoneId: zone.id, name: "Front door", method: "QR", qrCode: newCheckpointToken() } });
  const uid = `04${Math.floor(Math.random() * 1e12).toString(16).padStart(12, "0").toUpperCase()}`;
  const nfc = await prisma.checkpoint.create({ data: { companyId: s.companyId, siteId: s.site.id, zoneId: zone.id, name: "Dock", method: "NFC", nfcUid: uid, qrCode: newCheckpointToken() } });
  const run = await prisma.patrolRun.create({
    data: { companyId: s.companyId, code: "P1", name: "Night", clientId: s.client.id, rate: 100, sites: { create: [{ siteId: s.site.id }] }, routeItems: { create: [{ checkpointId: qr.id, position: 0 }, { checkpointId: nfc.id, position: 1 }] } },
  });
  const job = await prisma.patrolJob.create({
    data: { companyId: s.companyId, runId: run.id, date: new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z"), guardId: s.guard.id, status: "ACTIVE", startedAt: new Date(), stopCount: 2, rate: 100, routeOrder: [qr.id, nfc.id] },
  });
  const other = await prisma.guard.create({ data: { companyId: s.companyId, firstName: "Other", lastName: "Guard", phone: `+614${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}` } });
  return { zone, qr, nfc, uid, run, job, other };
}

let A: Seeded;
let B: Seeded;
let PA: Awaited<ReturnType<typeof seedPatrol>>;
let PB: Awaited<ReturnType<typeof seedPatrol>>;

beforeAll(async () => {
  A = await seedCompany("Alpha");
  B = await seedCompany("Bravo");
  PA = await seedPatrol(A);
  PB = await seedPatrol(B);
  await prisma.setting.create({ data: { companyId: A.companyId, key: "attendance_alert_phones", value: "+61491570110" } });
});

describe("console admin of company A", () => {
  const admin = () => asAdmin({ ...A.owner, companyId: A.companyId });

  it("can't read or change B's site set-up", async () => {
    admin();
    expect((await call(patrolSitesId.GET, { params: { id: A.site.id } })).status).toBe(200);
    expect((await call(patrolSitesId.GET, { params: { id: B.site.id } })).status).toBe(404);
    expect((await call(zonesId.GET, { params: { id: PB.zone.id } })).status).toBe(404);
    expect((await call(zonesId.PATCH, { method: "PATCH", body: { name: "x" }, params: { id: PB.zone.id } })).status).toBe(404);
    expect((await call(zones.POST, { method: "POST", body: { siteId: B.site.id, name: "Sneaky" } })).status).toBe(404);
    expect((await call(checkpointsId.PATCH, { method: "PATCH", body: { name: "x" }, params: { id: PB.qr.id } })).status).toBe(404);
    expect((await call(checkpointsId.DELETE, { method: "DELETE", params: { id: PB.qr.id } })).status).toBe(404);
    expect((await call(checkpoints.POST, { method: "POST", body: { siteId: B.site.id, name: "x", method: "QR" } })).status).toBe(404);
  });

  it("masks gate codes in lists and shows them when editing", async () => {
    admin();
    const site = await call(patrolSitesId.GET, { params: { id: A.site.id } });
    const z = (site.json.zones as { accessNotes: string; hasAccessNotes: boolean }[])[0];
    expect(z.hasAccessNotes).toBe(true);
    expect(z.accessNotes).not.toContain("1234");
    expect((await call(zonesId.GET, { params: { id: PA.zone.id } })).json.accessNotes).toBe("Gate 1234");
  });

  it("can't print B's labels or register B's tag to its own checkpoint", async () => {
    admin();
    const l = await call(labels.GET, { path: `/api/checkpoints/labels?siteId=${B.site.id}` });
    expect(l.status).toBe(200);
    expect(l.json).toEqual([]);
    // A tag UID is unique per company, so the same UID in A is allowed (no cross-company leak).
    const c = await call(checkpoints.POST, { method: "POST", body: { siteId: A.site.id, name: "Same tag", method: "NFC", nfcUid: PB.uid } });
    expect(c.status).toBe(201);
  });

  it("can't build a patrol from B's sites or checkpoints, or open B's", async () => {
    admin();
    const base = { code: "X9", name: "x", rate: 0, active: true };
    expect((await call(runs.POST, { method: "POST", body: { ...base, siteIds: [B.site.id] } })).status).toBe(400);
    expect((await call(runs.POST, { method: "POST", body: { ...base, siteIds: [A.site.id], route: [{ checkpointId: PB.qr.id }] } })).status).toBe(400);
    expect((await call(runsId.GET, { params: { id: PB.run.id } })).status).toBe(404);
    expect((await call(runsId.PATCH, { method: "PATCH", body: { name: "x" }, params: { id: PB.run.id } })).status).toBe(404);
    expect((await call(jobsId.GET, { params: { id: PB.job.id } })).status).toBe(404);
  });
});

describe("guard of company A", () => {
  it("can't scan B's QR label or NFC tag", async () => {
    asGuard({ id: A.guard.id, companyId: A.companyId });
    const qr = await call(mScan.POST, { method: "POST", body: { method: "QR", qrToken: PB.qr.qrCode } });
    expect(qr.status).toBe(404);
    const viaJob = await call(mPatrol.POST, { method: "POST", body: { action: "scan", method: "QR", qrToken: PB.qr.qrCode }, params: { id: PA.job.id } });
    expect(viaJob.status).toBe(404);
    const otherJob = await call(mPatrol.POST, { method: "POST", body: { action: "scan", method: "QR", qrToken: PA.qr.qrCode }, params: { id: PB.job.id } });
    expect(otherJob.status).toBe(404);
    expect(await prisma.patrolScan.count({ where: { jobId: { in: [PA.job.id, PB.job.id] } } })).toBe(0);
  });

  it("records its own scan once, and a replay with the same op id as a duplicate", async () => {
    asGuard({ id: A.guard.id, companyId: A.companyId });
    const r = await call(mScan.POST, { method: "POST", body: { method: "QR", qrToken: PA.qr.qrCode, opId: "op-qr-000001" } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, duplicate: false, jobId: PA.job.id });
    const again = await call(mScan.POST, { method: "POST", body: { method: "QR", qrToken: PA.qr.qrCode, opId: "op-qr-000001" } });
    expect(again.json).toMatchObject({ ok: true, duplicate: true });
    const sync = await call(mSync.POST, { method: "POST", body: [{ method: "NFC", nfcUid: PA.uid.match(/../g)!.join(":").toLowerCase(), opId: "op-nfc-00001", at: new Date().toISOString() }, { method: "NFC", nfcUid: PA.uid, opId: "op-nfc-00001", at: new Date().toISOString() }] });
    expect((sync.json.results as { status: string }[]).map((x) => x.status)).toEqual(["applied", "duplicate"]);
    expect(await prisma.patrolScan.count({ where: { jobId: PA.job.id } })).toBe(2);
    const nfc = await prisma.patrolScan.findFirst({ where: { jobId: PA.job.id, stopId: PA.nfc.id } });
    expect(nfc).toMatchObject({ method: "NFC", flags: ["OFFLINE"], zoneName: "Building A" });
  });

  it("another guard can't scan onto the job", async () => {
    asGuard({ id: PA.other.id, companyId: A.companyId });
    expect((await call(mScan.POST, { method: "POST", body: { method: "QR", qrToken: PA.qr.qrCode } })).status).toBe(409); // not on a patrol of theirs
    expect((await call(mScan.POST, { method: "POST", body: { method: "QR", qrToken: PA.qr.qrCode, jobId: PA.job.id } })).status).toBe(403);
    expect((await call(mPatrol.GET, { params: { id: PA.job.id } })).status).toBe(404);
  });

  it("can't register tags unless a supervisor", async () => {
    asGuard({ id: A.guard.id, companyId: A.companyId });
    expect((await call(mTags.POST, { method: "POST", body: { checkpointId: PA.qr.id, uid: "04AABBCCDD" } })).status).toBe(403);
    await prisma.guard.update({ where: { id: A.guard.id }, data: { isSupervisor: true } });
    expect((await call(mTags.POST, { method: "POST", body: { checkpointId: PB.qr.id, uid: "04AABBCCDD" } })).status).toBe(404);
    expect((await call(mTags.POST, { method: "POST", body: { checkpointId: PA.qr.id, uid: "04:aa:bb:cc:dd" } })).status).toBe(200);
    expect((await prisma.checkpoint.findUnique({ where: { id: PA.qr.id } }))?.nfcUid).toBe("04AABBCCDD");
  });

  it("finishing with a checkpoint missed records it and alerts managers once", async () => {
    // A third checkpoint on the job that nobody scans.
    const extra = await prisma.checkpoint.create({ data: { companyId: A.companyId, siteId: A.site.id, name: "Car park", method: "GPS", latitude: -37.8, longitude: 144.9 } });
    await prisma.patrolJob.update({ where: { id: PA.job.id }, data: { routeOrder: [PA.qr.id, PA.nfc.id, extra.id], stopCount: 3 } });
    asGuard({ id: A.guard.id, companyId: A.companyId });
    const r = await call(mPatrol.POST, { method: "POST", body: { action: "complete" }, params: { id: PA.job.id } });
    expect(r.status).toBe(200);
    expect(r.json.status).toBe("PARTIAL");
    const missed = await prisma.patrolScan.findFirst({ where: { jobId: PA.job.id, stopId: extra.id } });
    expect(missed).toMatchObject({ status: "MISSED", flags: ["AUTO_MISSED"] });
    const alerts = await prisma.patrolAlert.findMany({ where: { jobId: PA.job.id } });
    expect(alerts.map((a) => a.key)).toEqual(["MISSED"]);
    expect(await prisma.job.count({ where: { companyId: A.companyId, kind: "sms.send", dedupeKey: { startsWith: `patrol:${PA.job.id}:MISSED` } } })).toBe(1);
    // Scanning after the job closed is refused.
    expect((await call(mScan.POST, { method: "POST", body: { method: "QR", qrToken: PA.qr.qrCode, jobId: PA.job.id } })).status).toBe(409);
  });
});

describe("API key of company A", () => {
  it("lists only company A's patrol jobs and gets 404 for B's", async () => {
    asBearer(A.key.key);
    const list = await call(v1Jobs.GET, { path: "/api/v1/patrol-jobs?limit=200" });
    expect(list.status).toBe(200);
    const ids = (list.json.data as { id: string }[]).map((j) => j.id);
    expect(ids).toContain(PA.job.id);
    expect(ids).not.toContain(PB.job.id);
    expect((await call(v1JobsId.GET, { path: `/api/v1/patrol-jobs/${PB.job.id}`, params: { id: PB.job.id } })).status).toBe(404);
    const one = await call(v1JobsId.GET, { path: `/api/v1/patrol-jobs/${PA.job.id}`, params: { id: PA.job.id } });
    expect(JSON.stringify(one.json)).not.toContain(PA.qr.qrCode!);
  });
});

describe("scheduled tours", () => {
  it("generates each run's tours once, with a shuffled order fixed per job, and alerts a late start once", async () => {
    const { generateScheduledJobs } = await import("@/lib/server/patrol");
    const { patrolTimingAlerts } = await import("@/lib/server/patrol-scan");
    const cps = await Promise.all(["a", "b", "c", "d", "e"].map((n) => prisma.checkpoint.create({ data: { companyId: A.companyId, siteId: A.site.id, name: `S-${n}`, method: "QR", qrCode: newCheckpointToken() } })));
    const run = await prisma.patrolRun.create({
      data: { companyId: A.companyId, code: "S1", name: "Scheduled", rate: 50, toursPerDay: 3, windowStart: "00:00", windowEnd: "23:59", randomise: true, defaultGuardId: A.guard.id, routeItems: { create: cps.map((c, i) => ({ checkpointId: c.id, position: i })) } },
    });
    const n1 = await generateScheduledJobs(A.companyId, { days: 3, runId: run.id });
    const n2 = await generateScheduledJobs(A.companyId, { days: 3, runId: run.id });
    expect(n1).toBeGreaterThanOrEqual(7); // today's remaining tours and two full days
    expect(n2).toBe(0);
    const jobs = await prisma.patrolJob.findMany({ where: { runId: run.id } });
    for (const j of jobs) {
      expect([...j.routeOrder].sort()).toEqual(cps.map((c) => c.id).sort());
      expect(j.guardId).toBe(A.guard.id);
      expect(j.stopCount).toBe(5);
    }
    // A tour whose window opened an hour ago and hasn't started: one alert, however often the check runs.
    const late = jobs[0];
    await prisma.patrolJob.update({ where: { id: late.id }, data: { windowStart: new Date(Date.now() - 3_600_000), windowEnd: new Date(Date.now() + 3_600_000) } });
    await patrolTimingAlerts();
    await patrolTimingAlerts();
    expect(await prisma.patrolAlert.count({ where: { jobId: late.id, key: "LATE_START" } })).toBe(1);
  });
});
