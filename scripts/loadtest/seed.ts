// Load-test data: one isolated company per size, with a realistic shape.
//
//   npx tsx scripts/loadtest/seed.ts 1000          # one size
//   npx tsx scripts/loadtest/seed.ts 100 1000 10000
//
// Each company is "Load test <size>" (id co_load_<size>) and is replaced if it
// already exists. Everything is deterministic for a given size and run week
// (seeded PRNG, ids derived from the size); dates are relative to the Monday
// of the current week so there is always past, current and future work.
//
// Per company (n employees):
//   clients n/50 (min 3), locations n/10 (min 5, with coordinates and bill rates),
//   one or two licences each, availability for ~30%, leave for ~4%,
//   8 weekly rosters (5 past, this week, 2 ahead) with 4-5 shifts per
//   employee per week: past shifts clocked and mostly approved, future shifts
//   published/confirmed with ~5% open (some released for cover, some
//   declined), incidents, invoices, SMS log, site and direct conversations,
//   a client portal user and a staff app bearer token.
//
// Credentials for the runner are written to scripts/loadtest/.credentials-<size>.json.
// Remove with scripts/loadtest/cleanup.ts.

import { PrismaClient, Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fromZonedTime, formatInTimeZone } from "date-fns-tz";
import { normaliseRules } from "../../lib/payroll";
import { AU_HOLIDAYS } from "../../lib/holidays-au";
import { cleanupCompany } from "./cleanup";

const prisma = new PrismaClient();
const TZ = "Australia/Melbourne";
const H = 3_600_000;
const DAY = 24 * H;
const BATCH = 5000;

export const companyIdFor = (size: number) => `co_load_${size}`;
export const passwordFor = (size: number) => `LoadTest!${size}`;
export const tokenFor = (size: number) => "vgm_" + createHash("sha256").update(`vigilo-load-${size}`).digest("base64url").slice(0, 43);

/** mulberry32: small, fast, seeded. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)],
    chance: (p: number) => next() < p,
  };
}

const FIRST = ["James", "Olivia", "Jack", "Amelia", "Noah", "Charlotte", "William", "Isla", "Thomas", "Mia", "Liam", "Ava", "Henry", "Grace", "Oliver", "Chloe", "Lucas", "Zoe", "Ethan", "Ruby", "Mohammed", "Priya", "Wei", "Aisha", "Nguyen", "Sofia", "Ali", "Hannah", "Daniel", "Emily", "Samuel", "Lily", "Joshua", "Ella", "Ryan", "Sarah", "Arjun", "Fatima", "Leo", "Maya"];
const LAST = ["Smith", "Jones", "Williams", "Brown", "Wilson", "Taylor", "Johnson", "White", "Martin", "Anderson", "Thompson", "Nguyen", "Thomas", "Walker", "Harris", "Lee", "Ryan", "Robinson", "Kelly", "King", "Singh", "Patel", "Chen", "Wang", "Khan", "Ali", "Murphy", "Campbell", "Clarke", "Mitchell", "Young", "Hall", "Allen", "Wright", "Scott", "Green", "Baker", "Adams", "Nelson", "Hill"];
const CITIES = [
  { state: "VIC", lat: -37.8136, lng: 144.9631, suburbs: ["Melbourne", "Richmond", "Carlton", "Docklands", "Southbank", "Footscray", "Dandenong", "Box Hill"] },
  { state: "NSW", lat: -33.8688, lng: 151.2093, suburbs: ["Sydney", "Parramatta", "Chatswood", "Bondi", "Penrith", "Liverpool"] },
  { state: "QLD", lat: -27.4698, lng: 153.0251, suburbs: ["Brisbane", "Fortitude Valley", "South Brisbane", "Chermside"] },
] as const;
const SITE_KINDS = ["Shopping Centre", "Warehouse", "Hospital", "Office Tower", "Construction Site", "Car Park", "Distribution Centre", "Retail Store", "University Campus", "Event Venue"];
const CLIENT_KINDS = ["Property Group", "Logistics", "Health", "Retail", "Developments", "Holdings", "Facilities", "Events"];
const INCIDENT_TYPES = ["Trespass", "Theft", "Property damage", "Medical", "Antisocial behaviour", "Alarm activation", "Fire safety"];
const SEVERITIES = ["LOW", "LOW", "MEDIUM", "MEDIUM", "HIGH", "CRITICAL"];

// Shift shapes (local times): day, evening, night (crosses midnight).
const SHAPES = [
  { start: 6, len: 8 },
  { start: 14, len: 8 },
  { start: 22, len: 8 },
  { start: 7, len: 10 },
] as const;

function mondayOf(now: Date) {
  const local = formatInTimeZone(now, TZ, "yyyy-MM-dd");
  const d = new Date(`${local}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday 0
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}
const addDays = (ymd: string, n: number) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (ymd: string, hour: number) => fromZonedTime(`${ymd}T${String(hour).padStart(2, "0")}:00:00`, TZ);

async function batched<T>(label: string, rows: T[], insert: (chunk: T[]) => Promise<unknown>) {
  const t = Date.now();
  for (let i = 0; i < rows.length; i += BATCH) await insert(rows.slice(i, i + BATCH));
  console.log(`  ${label.padEnd(22)} ${String(rows.length).padStart(8)}  ${((Date.now() - t) / 1000).toFixed(1)}s`);
}

export async function seedSize(size: number) {
  const started = Date.now();
  const companyId = companyIdFor(size);
  const R = rng(size * 7919 + 17);
  const p = `lt${size}`; // id prefix
  console.log(`\nLoad test ${size}: removing any previous copy…`);
  await cleanupCompany(prisma, companyId);
  console.log(`Seeding "Load test ${size}" (${companyId})`);

  const now = new Date();
  const monday = mondayOf(now);
  const WEEKS = [-5, -4, -3, -2, -1, 0, 1, 2];

  // ---- Company, admin, settings, pay rules
  const password = passwordFor(size);
  const hash = await bcrypt.hash(password, 10);
  const adminEmail = `admin@load${size}.vigilo.test`;
  const clientEmail = `client@load${size}.vigilo.test`;
  await prisma.company.create({ data: { id: companyId, name: `Load test ${size}`, slug: `load-test-${size}` } });
  const adminId = `${p}_admin`;
  await prisma.adminUser.create({ data: { id: adminId, email: adminEmail, passwordHash: hash, name: `Load Admin ${size}`, role: "OWNER", companyId } });
  await prisma.setting.createMany({
    data: [
      { companyId, key: "company_name", value: `Load test ${size}` },
      { companyId, key: "timezone", value: TZ },
      { companyId, key: "default_pay_rate", value: "38.50" },
      { companyId, key: "pay_frequency", value: "WEEKLY" },
    ],
  });
  await prisma.payRuleSet.create({
    data: { companyId, name: "Load test rules", effectiveFrom: new Date("2000-01-01T00:00:00Z"), rules: normaliseRules({}) as unknown as Prisma.InputJsonValue, status: "APPROVED", createdBy: "Load test", approvedBy: "Load test", approvedAt: now },
  });

  // Public holidays for the states the locations are in, around the rostered weeks.
  const lo = addDays(monday, -42), hi = addDays(monday, 28);
  await prisma.publicHoliday.createMany({
    data: CITIES.flatMap((c) => AU_HOLIDAYS[c.state].filter((h) => h.date >= lo && h.date <= hi).map((h) => ({ companyId, date: new Date(`${h.date}T00:00:00Z`), name: h.name, state: c.state, fromTime: h.from ?? null }))),
    skipDuplicates: true,
  });

  // ---- Clients and locations
  const nClients = Math.max(3, Math.round(size / 50));
  const nSites = Math.max(5, Math.round(size / 10));
  const clients = Array.from({ length: nClients }, (_, i) => ({
    id: `${p}_c${i}`, companyId, name: `${R.pick(LAST)} ${R.pick(CLIENT_KINDS)} ${i + 1}`,
    contactEmail: `accounts${i}@client.load${size}.vigilo.test`, billingEmail: `accounts${i}@client.load${size}.vigilo.test`, paymentTermsDays: R.pick([7, 14, 30]),
  }));
  await batched("clients", clients, (c) => prisma.client.createMany({ data: c }));
  const sites = Array.from({ length: nSites }, (_, i) => {
    const city = CITIES[i % 10 < 6 ? 0 : i % 10 < 9 ? 1 : 2];
    const sub = R.pick(city.suburbs);
    const bill = R.int(48, 62);
    return {
      id: `${p}_s${i}`, companyId, name: `${sub} ${R.pick(SITE_KINDS)} ${i + 1}`, address: `${R.int(1, 400)} ${R.pick(LAST)} St, ${sub} ${city.state}`,
      state: city.state, latitude: city.lat + (R.next() - 0.5) * 0.4, longitude: city.lng + (R.next() - 0.5) * 0.4, geofenceM: 200,
      clientId: clients[i % nClients].id, billRate: new Prisma.Decimal(bill), billRateSat: new Prisma.Decimal(bill + 10), billRateSun: new Prisma.Decimal(bill + 18),
      defaultHeadcount: 1, requiredLicences: [] as string[],
    };
  });
  await batched("locations", sites, (c) => prisma.site.createMany({ data: c }));

  // ---- Employees, licences, availability, leave
  const phoneBase = { 100: 970, 1000: 971, 10000: 972 }[size] ?? 973 + (size % 20);
  const guards = Array.from({ length: size }, (_, i) => ({
    id: `${p}_g${i}`, companyId, firstName: R.pick(FIRST), lastName: R.pick(LAST),
    phone: `+614${phoneBase}${String(i).padStart(5, "0")}`, email: `staff${i}@load${size}.vigilo.test`,
    payRate: new Prisma.Decimal(R.int(3000, 4500) / 100), employmentType: R.pick(["CASUAL", "CASUAL", "PART_TIME", "FULL_TIME"]),
    maxWeeklyHours: R.chance(0.3) ? R.pick([38, 40, 45]) : null, active: i < size * 0.97 || i === 0,
    payrollRef: `E${String(i).padStart(5, "0")}`, homeSuburb: R.pick(CITIES[0].suburbs),
    licenceNumber: `${R.int(100000, 999999)}`,
  }));
  await batched("employees", guards, (c) => prisma.guard.createMany({ data: c }));
  const licences: Prisma.LicenceCreateManyInput[] = [];
  for (const [i, g] of guards.entries()) {
    const r = R.next();
    const expiry = r < 0.03 ? new Date(now.getTime() - R.int(1, 60) * DAY) : r < 0.08 ? new Date(now.getTime() + R.int(1, 30) * DAY) : new Date(now.getTime() + R.int(60, 1000) * DAY);
    licences.push({ id: `${p}_l${i}`, companyId, guardId: g.id, type: "SECURITY_1A", number: g.licenceNumber, state: "VIC", expiryDate: expiry, verification: R.chance(0.9) ? "VERIFIED" : "UNVERIFIED", verifiedAt: now, verifiedBy: "Load test" });
    if (R.chance(0.4)) licences.push({ id: `${p}_lf${i}`, companyId, guardId: g.id, type: "FIRST_AID", number: `FA${i}`, state: "VIC", expiryDate: new Date(now.getTime() + R.int(-30, 700) * DAY), verification: "VERIFIED" });
  }
  await batched("licences", licences, (c) => prisma.licence.createMany({ data: c }));

  // Each employee works mostly one shape at one home location.
  const plan = guards.map((g, i) => ({
    g, i,
    shape: SHAPES[R.int(0, SHAPES.length - 1)],
    home: sites[Math.floor(i / 10) % nSites],
    alt: sites[R.int(0, nSites - 1)],
    perWeek: R.chance(0.5) ? 4 : 5,
    offDay: R.int(0, 6),
  }));
  const availability: Prisma.AvailabilityCreateManyInput[] = [];
  for (const pl of plan) {
    if (!R.chance(0.3)) continue;
    availability.push({ id: `${p}_a${pl.i}`, companyId, guardId: pl.g.id, kind: "UNAVAILABLE", dayOfWeek: (pl.offDay + 1) % 7, note: "Study" });
    if (R.chance(0.3)) availability.push({ id: `${p}_ap${pl.i}`, companyId, guardId: pl.g.id, kind: "PREFERRED", dayOfWeek: (pl.offDay + 3) % 7, startTime: "06:00", endTime: "18:00" });
  }
  await batched("availability", availability, (c) => prisma.availability.createMany({ data: c }));
  const leave: Prisma.LeaveRequestCreateManyInput[] = [];
  const onLeave = new Map<string, { from: string; to: string }>();
  for (const pl of plan) {
    if (!R.chance(0.04)) continue;
    const start = addDays(monday, R.int(-20, 18));
    const end = addDays(start, R.int(0, 6));
    const status = R.pick(["APPROVED", "APPROVED", "PENDING", "DECLINED"]);
    leave.push({ id: `${p}_lv${pl.i}`, companyId, guardId: pl.g.id, type: R.pick(["ANNUAL", "PERSONAL", "UNPAID"]), startDate: new Date(`${start}T00:00:00Z`), endDate: new Date(`${end}T00:00:00Z`), status, decidedAt: status === "PENDING" ? null : now, decidedBy: status === "PENDING" ? null : "Load Admin" });
    if (status === "APPROVED") onLeave.set(pl.g.id, { from: start, to: end });
  }
  await batched("leave", leave, (c) => prisma.leaveRequest.createMany({ data: c }));

  // ---- Rosters and shifts
  const rosters = WEEKS.map((w) => {
    const start = addDays(monday, w * 7);
    return {
      id: `${p}_r${w + 5}`, companyId, name: `Week of ${start}`, startDate: at(start, 0), endDate: new Date(at(addDays(start, 7), 0).getTime() - 1),
      status: w <= 1 ? "PUBLISHED" : "DRAFT", publishedAt: w <= 1 ? new Date(at(start, 0).getTime() - 5 * DAY) : null,
    };
  });
  await prisma.roster.createMany({ data: rosters });

  const shifts: Prisma.ShiftCreateManyInput[] = [];
  const t = now.getTime();
  let n = 0;
  for (const [wi, w] of WEEKS.entries()) {
    const weekStart = addDays(monday, w * 7);
    const roster = rosters[wi];
    for (const pl of plan) {
      if (!pl.g.active) continue;
      // Pick the working days: skip the day off, then trim to perWeek.
      const days = [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== pl.offDay);
      while (days.length > pl.perWeek) days.splice(R.int(0, days.length - 1), 1);
      for (const d of days) {
        const ymd = addDays(weekStart, d);
        const lv = onLeave.get(pl.g.id);
        if (lv && ymd >= lv.from && ymd <= lv.to) continue;
        const startAt = at(ymd, pl.shape.start);
        const endAt = new Date(startAt.getTime() + pl.shape.len * H);
        const site = R.chance(0.85) ? pl.home : pl.alt;
        const id = `${p}_sh${n}`;
        const confirmCode = `L${size}X${n.toString(36).toUpperCase()}`;
        n++;
        const base = { id, rosterId: roster.id, companyId, siteId: site.id, startAt, endAt, breakMins: 30, confirmCode, publishedAt: roster.publishedAt, createdAt: roster.publishedAt ?? now, updatedAt: roster.publishedAt ?? now };
        if (endAt.getTime() <= t) {
          // Worked: clocked in and out, mostly approved apart from last week.
          const r = R.next();
          if (r < 0.01) { shifts.push({ ...base, guardId: pl.g.id, status: "NO_SHOW" }); continue; }
          const inAt = new Date(startAt.getTime() + R.int(-8, 6) * 60_000);
          const outAt = new Date(endAt.getTime() + R.int(-5, 12) * 60_000);
          const approved = w <= -2 ? R.chance(0.97) : w === -1 ? R.chance(0.5) : R.chance(0.2);
          shifts.push({
            ...base, guardId: pl.g.id, status: "WORKED", confirmedAt: base.createdAt,
            clockInAt: inAt, clockOutAt: outAt, workedStart: inAt < startAt ? startAt : inAt, workedEnd: outAt,
            clockInMethod: "GPS", clockOutMethod: "GPS", clockInLat: site.latitude, clockInLng: site.longitude, clockInDistanceM: R.int(5, 120), clockOutDistanceM: R.int(5, 120),
            tsStatus: approved ? "APPROVED" : R.chance(0.03) ? "DISPUTED" : "PENDING", tsApprovedAt: approved ? new Date(endAt.getTime() + DAY) : null, tsApprovedBy: approved ? "Load Admin" : null,
          });
        } else if (startAt.getTime() <= t) {
          // Under way now.
          const clocked = R.chance(0.9);
          shifts.push({ ...base, guardId: pl.g.id, status: "CONFIRMED", confirmedAt: base.createdAt, ...(clocked ? { clockInAt: new Date(startAt.getTime() + R.int(-5, 8) * 60_000), clockInMethod: "GPS", clockInLat: site.latitude, clockInLng: site.longitude, clockInDistanceM: R.int(5, 150) } : {}) });
        } else {
          // Ahead: ~5% open, a few released for cover or declined.
          const r = R.next();
          if (r < 0.04) shifts.push({ ...base, guardId: null, status: "PENDING" });
          else if (r < 0.05) shifts.push({ ...base, guardId: null, status: "PENDING", coverRequestedAt: now, coverReason: "Called in sick", replacedGuardId: pl.g.id });
          else if (r < 0.053) shifts.push({ ...base, guardId: pl.g.id, status: "REJECTED", rejectedAt: now, rejectionReason: "Can't make it" });
          else shifts.push({ ...base, guardId: pl.g.id, status: R.chance(0.7) ? "CONFIRMED" : "PENDING", confirmedAt: R.chance(0.7) ? base.createdAt : null });
        }
      }
    }
  }
  await batched("shifts", shifts, (c) => prisma.shift.createMany({ data: c }));

  // ---- Incidents
  const incidents: Prisma.IncidentCreateManyInput[] = [];
  const pastShifts = shifts.filter((s) => s.status === "WORKED");
  for (let i = 0; i < Math.max(10, Math.round(size / 5)); i++) {
    const s = pastShifts[R.int(0, pastShifts.length - 1)];
    const when = new Date((s.startAt as Date).getTime() + R.int(1, 7) * H);
    incidents.push({
      id: `${p}_i${i}`, companyId, ref: i + 1, siteId: s.siteId, guardId: s.guardId, type: R.pick(INCIDENT_TYPES), severity: R.pick(SEVERITIES),
      status: R.pick(["OPEN", "UNDER_REVIEW", "RESOLVED", "RESOLVED", "ARCHIVED"]), narrative: "Patrolling the loading dock, noticed a person without a pass. Asked them to leave; they left without incident.",
      occurredAt: when, createdAt: when,
    });
  }
  await batched("incidents", incidents, (c) => prisma.incident.createMany({ data: c }));
  await batched("incident updates", incidents.filter((_, i) => i % 3 === 0).map((x) => ({ incidentId: x.id!, actor: "Load Admin", text: "Reviewed CCTV; no further action.", at: new Date((x.occurredAt as Date).getTime() + 3 * H) })), (c) => prisma.incidentUpdate.createMany({ data: c }));

  // ---- Invoices: one per client per past four-week block, a summary line per site.
  const invoices: Prisma.InvoiceCreateManyInput[] = [];
  const lines: Prisma.InvoiceLineCreateManyInput[] = [];
  let num = 1001;
  for (const [ci, c] of clients.entries()) {
    for (const [bi, block] of [[-5, -2]].entries()) {
      const ps = addDays(monday, block[0] * 7), pe = addDays(monday, block[1] * 7 + 6);
      const id = `${p}_inv${ci}_${bi}`;
      const status = R.pick(["SENT", "PAID", "PAID", "DRAFT"]);
      invoices.push({ id, companyId, number: num++, clientId: c.id, periodStart: new Date(`${ps}T00:00:00Z`), periodEnd: new Date(`${pe}T00:00:00Z`), status, issuedAt: status === "DRAFT" ? null : new Date(`${pe}T00:00:00Z`), dueAt: new Date(new Date(`${pe}T00:00:00Z`).getTime() + c.paymentTermsDays * DAY), paidAt: status === "PAID" ? now : null });
      sites.filter((s) => s.clientId === c.id).forEach((s, li) => lines.push({ invoiceId: id, description: `Static guarding, ${s.name}`, quantity: new Prisma.Decimal(R.int(200, 1200)), unitPrice: s.billRate, siteName: s.name, position: li }));
    }
  }
  await batched("invoices", invoices, (c) => prisma.invoice.createMany({ data: c }));
  await batched("invoice lines", lines, (c) => prisma.invoiceLine.createMany({ data: c }));

  // ---- SMS log: roster notifications for the last two weeks.
  const sms: Prisma.SmsLogCreateManyInput[] = [];
  for (const g of guards) for (const w of [-1, 0]) sms.push({ guardId: g.id, direction: "OUTBOUND", fromNumber: "+61400000000", toNumber: g.phone, body: `Hi ${g.firstName}, your shifts for week of ${addDays(monday, w * 7)} are ready.`, status: "mock", receivedAt: new Date(at(addDays(monday, w * 7), 0).getTime() - 5 * DAY) });
  await batched("sms log", sms, (c) => prisma.smsLog.createMany({ data: c }));

  // ---- Messaging: a channel for the first 50 locations, direct threads with ~5% of staff.
  const convs: Prisma.ConversationCreateManyInput[] = [];
  const members: Prisma.ConversationMemberCreateManyInput[] = [];
  const messages: Prisma.MessageCreateManyInput[] = [];
  let mi = 0;
  for (const s of sites.slice(0, 50)) {
    const id = `${p}_cv_s_${s.id}`;
    convs.push({ id, companyId, kind: "SITE", siteId: s.id, createdByType: "ADMIN", createdBy: adminId, lastMessageAt: now });
    for (let k = 0; k < 5; k++) messages.push({ id: `${p}_m${mi}`, conversationId: id, companyId, senderType: "ADMIN", senderAdminId: adminId, senderKey: `a:${adminId}`, body: `Reminder ${k + 1}: sign the site register on arrival.`, clientId: `${p}_m${mi++}`, createdAt: new Date(t - (5 - k) * H) });
  }
  for (const pl of plan.filter((x) => x.i % 20 === 0)) {
    const id = `${p}_cv_d_${pl.g.id}`;
    const key = [`a:${adminId}`, `g:${pl.g.id}`].sort().join("|");
    convs.push({ id, companyId, kind: "DIRECT", directKey: key, createdByType: "ADMIN", createdBy: adminId, lastMessageAt: now });
    members.push({ conversationId: id, companyId, memberType: "ADMIN", adminUserId: adminId, lastReadSeq: 0 }, { conversationId: id, companyId, memberType: "GUARD", guardId: pl.g.id, lastReadSeq: 0 });
    messages.push({ id: `${p}_m${mi}`, conversationId: id, companyId, senderType: "ADMIN", senderAdminId: adminId, senderKey: `a:${adminId}`, body: "Can you cover Saturday?", clientId: `${p}_m${mi++}`, createdAt: new Date(t - 3 * H) });
    messages.push({ id: `${p}_m${mi}`, conversationId: id, companyId, senderType: "GUARD", senderGuardId: pl.g.id, senderKey: `g:${pl.g.id}`, body: "Yes, I can do it.", clientId: `${p}_m${mi++}`, createdAt: new Date(t - 2 * H) });
  }
  await batched("conversations", convs, (c) => prisma.conversation.createMany({ data: c }));
  await batched("members", members, (c) => prisma.conversationMember.createMany({ data: c }));
  await batched("messages", messages, (c) => prisma.message.createMany({ data: c }));

  // ---- Client portal user, staff app token
  await prisma.clientUser.create({ data: { companyId, clientId: clients[0].id, email: clientEmail, name: "Load Client", passwordHash: hash } });
  const token = tokenFor(size);
  await prisma.mobileSession.create({ data: { companyId, guardId: guards[0].id, tokenHash: createHash("sha256").update(token).digest("hex"), platform: "OTHER", deviceName: "Load test", expiresAt: new Date(t + 30 * DAY) } });

  const creds = {
    size, companyId, adminEmail, clientEmail, password, token,
    rosters: Object.fromEntries(WEEKS.map((w, i) => [String(w), rosters[i].id])),
    weeks: Object.fromEntries(WEEKS.map((w) => [String(w), { start: addDays(monday, w * 7), end: addDays(monday, w * 7 + 6) }])),
    counts: { clients: clients.length, sites: sites.length, guards: guards.length, licences: licences.length, shifts: shifts.length, open: shifts.filter((s) => !s.guardId).length, incidents: incidents.length, messages: messages.length },
    seededAt: now.toISOString(),
  };
  fs.writeFileSync(path.join(__dirname, `.credentials-${size}.json`), JSON.stringify(creds, null, 2));
  console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s:`, creds.counts);
  return creds;
}

async function main() {
  const sizes = process.argv.slice(2).map(Number).filter((x) => Number.isInteger(x) && x > 0);
  if (!sizes.length) throw new Error("Usage: tsx scripts/loadtest/seed.ts <size> [size…]  e.g. 100 1000 10000");
  for (const s of sizes) await seedSize(s);
  const [{ size }] = await prisma.$queryRaw<{ size: string }[]>`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`;
  console.log(`\nDatabase size now ${size}`);
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
}
