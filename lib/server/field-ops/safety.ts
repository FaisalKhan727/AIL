// Lone worker safety: welfare check-ins, the escalation job and panic alerts.
// The timing rules are in lib/field-ops/welfare.ts and lib/field-ops/panic.ts.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { enqueueMany, type NewJob } from "@/lib/jobs";
import { audit } from "@/lib/server/audit";
import { moduleOn } from "@/lib/server/modules";
import { nextRef } from "@/lib/server/crud";
import { emitIncidentCreated } from "@/lib/server/platform-events";
import { fmtInTz } from "@/lib/date";
import { managerIds, settingsOf } from "@/lib/server/field-ops/common";
import {
  SAFETY_PHONES_KEY, WELFARE_DEFAULT_KEY, WELFARE_ESCALATE_KEY, WELFARE_REMIND_KEY,
  clampCheckTime, escalationText, nextDueAt, reminderText, resolveWelfareConfig, welfareStage, welfareStatus,
  type WelfareConfig, type WelfareStatus,
} from "@/lib/field-ops/welfare";
import { decidePanic, mapLink, nextPanicStatus, panicText, type PanicAction } from "@/lib/field-ops/panic";

const COMPANY_KEYS = [WELFARE_DEFAULT_KEY, WELFARE_REMIND_KEY, WELFARE_ESCALATE_KEY, SAFETY_PHONES_KEY, "attendance_alert_phones", "timezone"];

/** Welfare settings for these locations of one company. */
export async function welfareConfigs(companyId: string, siteIds: string[], company?: Record<string, string | undefined>): Promise<Map<string, WelfareConfig>> {
  const [cfg, sites] = await Promise.all([
    company ? Promise.resolve(company) : settingsOf(companyId, COMPANY_KEYS),
    prisma.siteFieldConfig.findMany({ where: { companyId, siteId: { in: siteIds } } }),
  ]);
  const bySite = new Map(sites.map((s) => [s.siteId, s.welfareIntervalMins]));
  return new Map(siteIds.map((id) => [id, resolveWelfareConfig(cfg, bySite.get(id))]));
}

export function safetyPhones(cfg: Record<string, string | undefined>): string[] {
  const raw = cfg[SAFETY_PHONES_KEY]?.trim() ? cfg[SAFETY_PHONES_KEY]! : cfg.attendance_alert_phones ?? "";
  return raw.split(",").map((p) => p.trim()).filter(Boolean).slice(0, 10);
}

/** Latest check-in time per shift. */
async function lastChecks(shiftIds: string[]): Promise<Map<string, Date>> {
  if (!shiftIds.length) return new Map();
  const rows = await prisma.welfareCheck.groupBy({ by: ["shiftId"], where: { shiftId: { in: shiftIds }, checkedAt: { not: null } }, _max: { checkedAt: true } });
  return new Map(rows.filter((r) => r._max.checkedAt).map((r) => [r.shiftId, r._max.checkedAt as Date]));
}

const activeShiftWhere = (now: Date) => ({ clockInAt: { not: null, gte: new Date(now.getTime() - 24 * 3_600_000) }, clockOutAt: null });

// ---------------------------------------------------------------------------
// Staff app
// ---------------------------------------------------------------------------

export interface GuardSafety {
  enabled: boolean;
  shift: { id: string; siteId: string; siteName: string } | null;
  welfare: WelfareStatus | null;
  panic: { id: string; status: string; triggeredAt: string; acknowledgedAt: string | null; acknowledgedBy: string | null } | null;
}

export async function guardSafety(companyId: string, guardId: string, now: Date = new Date()): Promise<GuardSafety> {
  if (!(await moduleOn(companyId, "security"))) return { enabled: false, shift: null, welfare: null, panic: null };
  const [shift, panic] = await Promise.all([
    prisma.shift.findFirst({ where: { guardId, companyId, ...activeShiftWhere(now) }, select: { id: true, siteId: true, clockInAt: true, clockOutAt: true, endAt: true, site: { select: { name: true } } }, orderBy: { clockInAt: "desc" } }),
    prisma.panicAlert.findFirst({ where: { companyId, guardId, status: { not: "RESOLVED" }, triggeredAt: { gte: new Date(now.getTime() - 12 * 3_600_000) } }, orderBy: { triggeredAt: "desc" } }),
  ]);
  let welfare: WelfareStatus | null = null;
  if (shift) {
    const cfg = (await welfareConfigs(companyId, [shift.siteId])).get(shift.siteId)!;
    const last = (await lastChecks([shift.id])).get(shift.id) ?? null;
    welfare = welfareStatus(shift, last, cfg, now);
  }
  return {
    enabled: true,
    shift: shift ? { id: shift.id, siteId: shift.siteId, siteName: shift.site.name } : null,
    welfare,
    panic: panic ? { id: panic.id, status: panic.status, triggeredAt: panic.triggeredAt.toISOString(), acknowledgedAt: panic.acknowledgedAt?.toISOString() ?? null, acknowledgedBy: panic.acknowledgedBy } : null,
  };
}

export type CheckInResult = { ok: true; duplicate: boolean; nextDueAt: string | null } | { ok: false; status: number; message: string };

/** "I'm OK": answers the check that's due (or the next one, if early). Safe to replay with the same op id. */
export async function welfareCheckIn(
  g: { companyId: string; guardId: string; name: string },
  input: { opId?: string | null; at?: Date | null; lat?: number | null; lng?: number | null; offline?: boolean },
  now: Date = new Date(),
): Promise<CheckInResult> {
  const { companyId, guardId } = g;
  if (input.opId) {
    const seen = await prisma.welfareCheck.findUnique({ where: { companyId_clientOpId: { companyId, clientOpId: input.opId } } });
    if (seen) return { ok: true, duplicate: true, nextDueAt: null };
  }
  const at0 = input.at && input.at < now ? input.at : now;
  // The shift the guard was clocked in to at that moment (an offline check-in may arrive after clock-out).
  const shift = await prisma.shift.findFirst({
    where: { guardId, companyId, clockInAt: { not: null, lte: at0 }, OR: [{ clockOutAt: null }, { clockOutAt: { gte: at0 } }], endAt: { gte: new Date(at0.getTime() - 12 * 3_600_000) } },
    select: { id: true, siteId: true, clockInAt: true, clockOutAt: true, endAt: true },
    orderBy: { clockInAt: "desc" },
  });
  if (!shift || !shift.clockInAt) return { ok: false, status: 409, message: "You're not clocked in, so there's no welfare check to answer." };
  const at = clampCheckTime(at0, now, shift.clockInAt);
  const cfg = (await welfareConfigs(companyId, [shift.siteId])).get(shift.siteId)!;
  const last = (await lastChecks([shift.id])).get(shift.id) ?? null;
  const interval = cfg.intervalMins || 60;
  // The check this answers: the one due now, or the next one when early.
  const dueAt = nextDueAt(shift.clockInAt, last && last <= at ? last : null, interval);
  const data = { status: "OK", checkedAt: at, lat: input.lat ?? null, lng: input.lng ?? null, recordedOffline: Boolean(input.offline), clientOpId: input.opId ?? null };
  try {
    const existing = await prisma.welfareCheck.findUnique({ where: { shiftId_dueAt: { shiftId: shift.id, dueAt } } });
    if (existing?.checkedAt) {
      // Already answered: record a new, later check so the next one moves on.
      await prisma.welfareCheck.create({ data: { companyId, shiftId: shift.id, guardId, siteId: shift.siteId, dueAt: new Date(at.getTime() + interval * 60_000), ...data, status: "OK" } }).catch(async (e) => {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
      });
    } else if (existing) {
      await prisma.welfareCheck.update({ where: { id: existing.id }, data: { ...data, status: existing.status === "MISSED" ? "MISSED" : "OK" } });
    } else {
      await prisma.welfareCheck.create({ data: { companyId, shiftId: shift.id, guardId, siteId: shift.siteId, dueAt, ...data } });
    }
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { ok: true, duplicate: true, nextDueAt: null };
    throw e;
  }
  const late = await prisma.welfareCheck.findUnique({ where: { shiftId_dueAt: { shiftId: shift.id, dueAt } }, select: { escalatedAt: true } });
  if (late?.escalatedAt) {
    await audit({ companyId, actorType: "GUARD", actorId: guardId, actorName: g.name, action: "safety.welfare_late_checkin", summary: `${g.name} checked in after a missed welfare check`, targetType: "shift", targetId: shift.id });
  }
  return { ok: true, duplicate: false, nextDueAt: new Date(at.getTime() + interval * 60_000).toISOString() };
}

// ---------------------------------------------------------------------------
// The safety job: reminders and escalations (every minute)
// ---------------------------------------------------------------------------

export async function runSafetyJob(now: Date = new Date()): Promise<{ checked: number; reminded: number; escalated: number }> {
  // Companies with a default interval, and locations with their own.
  const [defaults, siteCfgs] = await Promise.all([
    prisma.setting.findMany({ where: { key: WELFARE_DEFAULT_KEY, NOT: { value: { in: ["", "0"] } } }, select: { companyId: true } }),
    prisma.siteFieldConfig.findMany({ where: { welfareIntervalMins: { gt: 0 } }, select: { siteId: true } }),
  ]);
  const companyIds = [...new Set(defaults.map((d) => d.companyId))];
  const siteIds = siteCfgs.map((s) => s.siteId);
  if (!companyIds.length && !siteIds.length) return { checked: 0, reminded: 0, escalated: 0 };

  const shifts = await prisma.shift.findMany({
    where: { ...activeShiftWhere(now), guardId: { not: null }, OR: [...(companyIds.length ? [{ companyId: { in: companyIds } }] : []), ...(siteIds.length ? [{ siteId: { in: siteIds } }] : [])] },
    select: { id: true, companyId: true, siteId: true, guardId: true, clockInAt: true, clockOutAt: true, endAt: true, site: { select: { name: true } }, guard: { select: { firstName: true, lastName: true, phone: true } } },
    take: 5000,
  });
  const byCompany = new Map<string, typeof shifts>();
  for (const s of shifts) if (s.companyId) byCompany.set(s.companyId, [...(byCompany.get(s.companyId) ?? []), s]);
  const last = await lastChecks(shifts.map((s) => s.id));
  let reminded = 0, escalated = 0;

  for (const [companyId, list] of byCompany) {
    if (!(await moduleOn(companyId, "security"))) continue;
    const cfg = await settingsOf(companyId, COMPANY_KEYS);
    const configs = await welfareConfigs(companyId, [...new Set(list.map((s) => s.siteId))], cfg);
    const tz = cfg.timezone || undefined;
    const jobs: NewJob[] = [];
    let admins: string[] | null = null;
    for (const s of list) {
      const c = configs.get(s.siteId)!;
      const st = welfareStatus(s, last.get(s.id) ?? null, c, now);
      if (!st || st.stage === "UPCOMING" || st.stage === "DUE") continue;
      const dueAt = new Date(st.dueAt);
      const guardName = `${s.guard!.firstName} ${s.guard!.lastName}`;
      await prisma.welfareCheck.createMany({ data: [{ companyId, shiftId: s.id, guardId: s.guardId!, siteId: s.siteId, dueAt }], skipDuplicates: true });
      // Reminder to the worker (once), whether or not we're also escalating.
      const r = await prisma.welfareCheck.updateMany({ where: { shiftId: s.id, dueAt, remindedAt: null, checkedAt: null }, data: { remindedAt: now } });
      if (r.count === 1) {
        reminded++;
        jobs.push({ kind: "sms.send", companyId, payload: { to: s.guard!.phone, body: reminderText(s.guard!.firstName, s.site.name), guardId: s.guardId }, dedupeKey: `welfare-remind:${s.id}:${dueAt.toISOString()}` });
        jobs.push({ kind: "push.send", companyId, payload: { companyId, recipients: [{ type: "GUARD", id: s.guardId }], message: { title: "Welfare check-in overdue", body: `Tap to confirm you're OK at ${s.site.name}.`, data: { type: "welfare", shiftId: s.id } } } });
      }
      if (welfareStage(dueAt, now, c) !== "ESCALATE") continue;
      const phones = safetyPhones(cfg);
      admins ??= await managerIds(companyId);
      const sentTo = [phones.length ? `${phones.length} safety contact${phones.length === 1 ? "" : "s"}` : null, admins.length ? `${admins.length} console user${admins.length === 1 ? "" : "s"} (push)` : null].filter(Boolean).join(", ") || "no contacts set";
      const e = await prisma.welfareCheck.updateMany({ where: { shiftId: s.id, dueAt, escalatedAt: null, checkedAt: null }, data: { escalatedAt: now, status: "MISSED", escalatedTo: sentTo } });
      if (e.count !== 1) continue;
      escalated++;
      const text = escalationText(guardName, s.site.name, st.minutesLate, s.guard!.phone);
      for (const p of phones) jobs.push({ kind: "sms.send", companyId, payload: { to: p, body: text }, dedupeKey: `welfare-escalate:${s.id}:${dueAt.toISOString()}:${p}` });
      if (admins.length) jobs.push({ kind: "push.send", companyId, payload: { companyId, recipients: admins.map((id) => ({ type: "ADMIN", id })), message: { title: "Missed welfare check", body: `${guardName} at ${s.site.name}, due ${fmtInTz(dueAt, "HH:mm", tz)}`, data: { type: "welfare_missed", shiftId: s.id } } } });
      await audit({ companyId, actorType: "SYSTEM", actorName: "Safety", action: "safety.welfare_missed", summary: `${guardName} missed a welfare check at ${s.site.name}; alerted ${sentTo}`, targetType: "shift", targetId: s.id, ip: null, userAgent: null });
    }
    if (jobs.length) await enqueueMany(jobs);
  }
  return { checked: shifts.length, reminded, escalated };
}

// ---------------------------------------------------------------------------
// Panic alerts
// ---------------------------------------------------------------------------

export interface PanicInput { opId?: string | null; at?: Date | null; lat?: number | null; lng?: number | null; accuracy?: number | null; note?: string | null }
export type PanicResult = { ok: true; id: string; status: string; duplicate: boolean; merged: boolean; incidentRef: number | null };

export async function raisePanic(g: { companyId: string; guardId: string; name: string; phone: string }, input: PanicInput, now: Date = new Date()): Promise<PanicResult> {
  const { companyId, guardId } = g;
  const at = input.at && input.at <= now && now.getTime() - input.at.getTime() < 24 * 3_600_000 ? input.at : now;
  const [seen, open] = await Promise.all([
    input.opId ? prisma.panicAlert.findUnique({ where: { companyId_clientOpId: { companyId, clientOpId: input.opId } } }) : null,
    prisma.panicAlert.findMany({ where: { companyId, guardId, status: { not: "RESOLVED" } }, orderBy: { lastSeenAt: "desc" }, take: 5 }),
  ]);
  const d = decidePanic(input.opId ?? null, seen, open, now);
  const loc = input.lat != null && input.lng != null ? { lat: input.lat, lng: input.lng, accuracyM: input.accuracy ?? null } : {};
  if (d.kind !== "new") {
    const row = await prisma.panicAlert.update({
      where: { id: d.id },
      data: { lastSeenAt: now, ...(d.kind === "merge" ? { presses: { increment: 1 } } : {}), ...loc, ...(input.note ? { note: input.note } : {}) },
    });
    return { ok: true, id: row.id, status: row.status, duplicate: d.kind === "duplicate", merged: d.kind === "merge", incidentRef: null };
  }

  // Where: the shift they're clocked in to, else one running now or in the last 12 hours.
  const shift = await prisma.shift.findFirst({
    where: { guardId, companyId, publishedAt: { not: null }, startAt: { lte: new Date(now.getTime() + 2 * 3_600_000) }, endAt: { gte: new Date(now.getTime() - 12 * 3_600_000) } },
    orderBy: [{ clockInAt: { sort: "desc", nulls: "last" } }, { startAt: "desc" }],
    select: { id: true, siteId: true, site: { select: { name: true } } },
  });
  let panic;
  try {
    panic = await prisma.panicAlert.create({
      data: { companyId, guardId, shiftId: shift?.id ?? null, siteId: shift?.siteId ?? null, triggeredAt: at, lastSeenAt: now, ...loc, note: input.note ?? null, clientOpId: input.opId ?? null },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && input.opId) {
      const row = await prisma.panicAlert.findUniqueOrThrow({ where: { companyId_clientOpId: { companyId, clientOpId: input.opId } } });
      return { ok: true, id: row.id, status: row.status, duplicate: true, merged: false, incidentRef: null };
    }
    throw e;
  }

  // Alert first; the incident record follows.
  const cfg = await settingsOf(companyId, COMPANY_KEYS);
  const phones = safetyPhones(cfg);
  const admins = await managerIds(companyId);
  const where = shift?.site.name ?? "";
  const map = mapLink(input.lat, input.lng);
  const text = panicText(g.name, where, map, g.phone);
  const jobs: NewJob[] = phones.map((p) => ({ kind: "sms.send", companyId, payload: { to: p, body: text }, dedupeKey: `panic:${panic.id}:${p}`, maxAttempts: 8 }));
  if (admins.length) jobs.push({ kind: "push.send", companyId, payload: { companyId, recipients: admins.map((id) => ({ type: "ADMIN", id })), message: { title: "PANIC alert", body: `${g.name}${where ? ` at ${where}` : ""}. Call ${g.phone}.`, data: { type: "panic", panicId: panic.id } } } });
  await enqueueMany(jobs);
  const notifiedTo = [phones.length ? `${phones.length} safety contact${phones.length === 1 ? "" : "s"}` : null, admins.length ? `${admins.length} console user${admins.length === 1 ? "" : "s"} (push)` : null].filter(Boolean).join(", ") || "no contacts set";

  let incidentRef: number | null = null;
  if (shift) {
    const ref = await nextRef("incident", companyId);
    const incident = await prisma.incident.create({
      data: {
        companyId, ref, siteId: shift.siteId, guardId, type: "Other", severity: "CRITICAL", status: "ESCALATED", occurredAt: at,
        narrative: `Panic button pressed in the staff app by ${g.name} at ${fmtInTz(at, "HH:mm d MMM", cfg.timezone || undefined)}.${map ? ` Location: ${map}` : " No location was shared."}${input.note ? ` Note: ${input.note}` : ""}`,
        updates: { create: { actor: g.name, text: `Panic alert raised from the staff app; alerted ${notifiedTo}` } },
      },
    }).catch(() => null); // a clash on the incident number must never stop the alert
    if (incident) {
      incidentRef = incident.ref;
      await prisma.panicAlert.update({ where: { id: panic.id }, data: { incidentId: incident.id } });
      await emitIncidentCreated(companyId, incident.id).catch(() => {});
    }
  }
  await prisma.panicAlert.update({ where: { id: panic.id }, data: { notifiedTo } });
  await audit({ companyId, actorType: "GUARD", actorId: guardId, actorName: g.name, action: "safety.panic_raised", summary: `${g.name} pressed the panic button${where ? ` at ${where}` : ""}; alerted ${notifiedTo}`, targetType: "panic", targetId: panic.id, meta: { lat: input.lat ?? null, lng: input.lng ?? null } });
  return { ok: true, id: panic.id, status: panic.status, duplicate: false, merged: false, incidentRef };
}

export async function actOnPanic(companyId: string, id: string, action: PanicAction, by: { userId: string; name: string }, note: string | null, now: Date = new Date()) {
  const row = await prisma.panicAlert.findFirst({ where: { id, companyId } });
  if (!row) return { ok: false as const, status: 404, message: "Alert not found" };
  const next = nextPanicStatus(row.status, action);
  if (!next.ok) return { ok: false as const, status: 409, message: next.message };
  const ack = row.acknowledgedAt ? {} : { acknowledgedAt: now, acknowledgedBy: by.name };
  const r = await prisma.panicAlert.updateMany({
    where: { id, companyId, status: row.status },
    data: next.status === "ACKNOWLEDGED" ? { status: "ACKNOWLEDGED", ...ack } : { status: "RESOLVED", ...ack, resolvedAt: now, resolvedBy: by.name, resolvedNote: note },
  });
  if (r.count !== 1) return { ok: false as const, status: 409, message: "Someone else just updated this alert. Refresh to see it." };
  if (row.incidentId) await prisma.incidentUpdate.create({ data: { incidentId: row.incidentId, actor: by.name, text: next.status === "ACKNOWLEDGED" ? "Panic alert acknowledged" : `Panic alert resolved${note ? `: ${note}` : ""}` } }).catch(() => {});
  if (!row.acknowledgedAt) {
    await enqueueMany([{ kind: "push.send", companyId, payload: { companyId, recipients: [{ type: "GUARD", id: row.guardId }], message: { title: "Help is on the way", body: `${by.name} has your panic alert.`, data: { type: "panic_ack", panicId: id } } } }]);
  }
  await audit({ companyId, actorType: "ADMIN", actorId: by.userId, actorName: by.name, action: next.status === "ACKNOWLEDGED" ? "safety.panic_acknowledged" : "safety.panic_resolved", summary: `${by.name} ${next.status === "ACKNOWLEDGED" ? "acknowledged" : "resolved"} a panic alert`, targetType: "panic", targetId: id, meta: note ? { note } : undefined });
  return { ok: true as const, status: next.status };
}

// ---------------------------------------------------------------------------
// Console safety board
// ---------------------------------------------------------------------------

export async function safetyBoard(companyId: string, now: Date = new Date()) {
  const [panics, shifts, missed] = await Promise.all([
    prisma.panicAlert.findMany({ where: { companyId, OR: [{ status: { not: "RESOLVED" } }, { resolvedAt: { gte: new Date(now.getTime() - 12 * 3_600_000) } }] }, orderBy: { triggeredAt: "desc" }, take: 50 }),
    prisma.shift.findMany({
      where: { companyId, guardId: { not: null }, ...activeShiftWhere(now) },
      select: { id: true, siteId: true, guardId: true, clockInAt: true, clockOutAt: true, endAt: true, site: { select: { name: true } }, guard: { select: { firstName: true, lastName: true, phone: true } } },
      take: 3000,
    }),
    prisma.welfareCheck.findMany({ where: { companyId, status: "MISSED", resolvedAt: null, dueAt: { gte: new Date(now.getTime() - 24 * 3_600_000) } }, orderBy: { dueAt: "desc" }, take: 50 }),
  ]);
  const configs = await welfareConfigs(companyId, [...new Set(shifts.map((s) => s.siteId))]);
  const last = await lastChecks(shifts.map((s) => s.id));
  const welfare = shifts
    .map((s) => {
      const st = welfareStatus(s, last.get(s.id) ?? null, configs.get(s.siteId)!, now);
      return st ? { shiftId: s.id, guardId: s.guardId!, guardName: `${s.guard!.firstName} ${s.guard!.lastName}`, phone: s.guard!.phone, siteId: s.siteId, siteName: s.site.name, ...st } : null;
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const people = new Map<string, { name: string; phone: string }>();
  const ids = [...new Set([...panics.map((p) => p.guardId), ...missed.map((m) => m.guardId)])];
  if (ids.length) for (const g of await prisma.guard.findMany({ where: { companyId, id: { in: ids } }, select: { id: true, firstName: true, lastName: true, phone: true } })) people.set(g.id, { name: `${g.firstName} ${g.lastName}`, phone: g.phone });
  const siteIds = [...new Set([...panics.map((p) => p.siteId), ...missed.map((m) => m.siteId)].filter((x): x is string => Boolean(x)))];
  const sites = new Map((siteIds.length ? await prisma.site.findMany({ where: { companyId, id: { in: siteIds } }, select: { id: true, name: true } }) : []).map((s) => [s.id, s.name]));
  const incidents = new Map((await prisma.incident.findMany({ where: { companyId, id: { in: panics.map((p) => p.incidentId).filter((x): x is string => Boolean(x)) } }, select: { id: true, ref: true } })).map((i) => [i.id, i.ref]));
  return {
    at: now.toISOString(),
    panics: panics.map((p) => ({
      id: p.id, status: p.status, guardName: people.get(p.guardId)?.name ?? "Former employee", phone: people.get(p.guardId)?.phone ?? null,
      siteName: p.siteId ? sites.get(p.siteId) ?? "" : null, triggeredAt: p.triggeredAt.toISOString(), lastSeenAt: p.lastSeenAt.toISOString(), presses: p.presses,
      lat: p.lat, lng: p.lng, accuracyM: p.accuracyM, note: p.note, map: mapLink(p.lat, p.lng),
      acknowledgedAt: p.acknowledgedAt?.toISOString() ?? null, acknowledgedBy: p.acknowledgedBy, resolvedAt: p.resolvedAt?.toISOString() ?? null, resolvedBy: p.resolvedBy,
      notifiedTo: p.notifiedTo, incidentId: p.incidentId, incidentRef: p.incidentId ? incidents.get(p.incidentId) ?? null : null,
    })),
    welfare,
    missed: missed.map((m) => ({ id: m.id, shiftId: m.shiftId, guardName: people.get(m.guardId)?.name ?? "Former employee", phone: people.get(m.guardId)?.phone ?? null, siteName: sites.get(m.siteId) ?? "", dueAt: m.dueAt.toISOString(), escalatedAt: m.escalatedAt?.toISOString() ?? null, escalatedTo: m.escalatedTo, checkedAt: m.checkedAt?.toISOString() ?? null })),
    counts: {
      activePanics: panics.filter((p) => p.status === "ACTIVE").length,
      openPanics: panics.filter((p) => p.status !== "RESOLVED").length,
      tracked: welfare.length,
      overdue: welfare.filter((w) => w.stage !== "UPCOMING").length,
      escalated: welfare.filter((w) => w.stage === "ESCALATE").length,
      missedUnresolved: missed.length,
    },
  };
}

export async function resolveMissed(companyId: string, id: string, by: { userId: string; name: string }, note: string | null, now: Date = new Date()) {
  const r = await prisma.welfareCheck.updateMany({ where: { id, companyId, status: "MISSED", resolvedAt: null }, data: { resolvedAt: now, resolvedBy: by.name, resolvedNote: note } });
  if (r.count !== 1) return false;
  await audit({ companyId, actorType: "ADMIN", actorId: by.userId, actorName: by.name, action: "safety.welfare_followed_up", summary: `${by.name} followed up a missed welfare check${note ? `: ${note}` : ""}`, targetType: "welfare_check", targetId: id });
  return true;
}
