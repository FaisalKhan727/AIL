// Replacement (cover) flow. When the rostered person can't work a shift (they
// declined it, or a manager records that they called in), the shift is
// released: it becomes open, remembers who it was released from and why, and
// the recommendation engine ranks who could cover it. Depending on the
// company's "cover_mode", the best few are texted an offer straight away, or
// a manager picks from the ranked list in Requests → Cover needed.
import { prisma } from "@/lib/prisma";
import { conflictGate } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";
import { offerShift } from "@/lib/server/offers";
import { trySms } from "@/lib/server/ops";
import { getPaySettings } from "@/lib/server/payroll";
import { suggestForShifts } from "@/lib/server/recommend";
import { shiftLabel } from "@/lib/scheduling/self-service";
import { log } from "@/lib/log";

export type CoverMode = "manual" | "offer";

export async function coverSettings(companyId: string) {
  const rows = await prisma.setting.findMany({ where: { companyId, key: { in: ["cover_mode", "cover_offer_count", "attendance_alert_phones"] } } });
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const n = Number(v.cover_offer_count ?? 3);
  return {
    mode: (v.cover_mode === "offer" ? "offer" : "manual") as CoverMode,
    offerCount: Number.isInteger(n) && n >= 1 && n <= 10 ? n : 3,
    managerPhones: (v.attendance_alert_phones ?? "").split(",").map((p: string) => p.trim()).filter(Boolean) as string[],
  };
}

const shiftSel = { id: true, rosterId: true, siteId: true, startAt: true, endAt: true, breakMins: true, guardId: true, status: true, clockInAt: true, payRunId: true, invoiceId: true, site: { select: { name: true } }, guard: { select: { firstName: true, lastName: true } } } as const;

/** Rank cover for one shift, excluding the person it was released from. */
export async function rankCover(companyId: string, shift: { id: string; siteId: string; startAt: Date; endAt: Date; breakMins: number }, exclude: (string | null)[], count = 5) {
  const r = await suggestForShifts(companyId, [{ id: shift.id, siteId: shift.siteId, start: shift.startAt, end: shift.endAt, breakMins: shift.breakMins }], { alternatives: count - 1, exclude: exclude.filter((x): x is string => Boolean(x)) });
  const best = r.suggestions[0];
  return {
    ranked: best ? [{ guardId: best.guardId, name: best.name, score: best.score, reasons: best.reasons, warnings: best.warnings }, ...best.alternatives.map((a) => ({ ...a, reasons: [] as string[], warnings: [] as string[] }))] : [],
    reason: r.unfilled[0]?.reason ?? null,
  };
}

/**
 * Release an assigned shift for cover. Refused once the shift has started,
 * been clocked into, paid or invoiced. Returns the released shift.
 */
export async function releaseForCover(companyId: string, actor: string, shiftId: string, reason: string) {
  const s = await prisma.shift.findFirst({ where: { id: shiftId, roster: { companyId } }, select: shiftSel });
  if (!s) return { ok: false as const, status: 404, message: "not found" };
  if (!s.guardId) return { ok: false as const, status: 409, message: "No one is on this shift." };
  if (s.clockInAt || s.payRunId || s.invoiceId || s.startAt <= new Date()) return { ok: false as const, status: 409, message: "This shift has started or been paid, so it can't be released." };
  if (s.status === "CANCELLED") return { ok: false as const, status: 409, message: "This shift is cancelled." };
  const prev = s.guardId;
  const name = s.guard ? `${s.guard.firstName} ${s.guard.lastName}` : "The employee";
  const r = await prisma.shift.updateMany({
    where: { id: s.id, guardId: prev, clockInAt: null, payRunId: null },
    data: { guardId: null, replacedGuardId: prev, coverRequestedAt: new Date(), coverReason: reason.slice(0, 200), status: "PENDING", confirmedAt: null, rejectedAt: null, rejectionReason: null, claimedAt: null },
  });
  if (!r.count) return { ok: false as const, status: 409, message: "The shift changed a moment ago. Refresh and try again." };
  // They shouldn't be offered it back, or see it as an open shift.
  await prisma.shiftOffer.upsert({
    where: { shiftId_guardId: { shiftId: s.id, guardId: prev } },
    create: { companyId, shiftId: s.id, guardId: prev, status: "DECLINED", respondedAt: new Date() },
    update: { status: "DECLINED", respondedAt: new Date() },
  });
  await logChanges(companyId, actor, [{ shiftId: s.id, rosterId: s.rosterId, action: "RELEASE", summary: `Released for cover: ${name} (${reason})`, before: { guardId: prev }, after: { guardId: null, coverReason: reason } }]);
  return { ok: true as const, shift: s, previousName: name };
}

/**
 * Called when an employee declines a published shift (staff app or SMS).
 * Managers are told; in "offer" mode the shift is released and the best few
 * replacements are offered it straight away.
 */
export async function onShiftDeclined(companyId: string, shiftId: string, reason: string | null) {
  try {
    const cfg = await coverSettings(companyId);
    const s = await prisma.shift.findFirst({ where: { id: shiftId, roster: { companyId } }, select: shiftSel });
    if (!s || !s.guardId || s.startAt <= new Date()) return;
    const { tz } = await getPaySettings(companyId);
    const name = s.guard ? `${s.guard.firstName} ${s.guard.lastName}` : "Someone";
    const when = `${s.site.name} ${shiftLabel(s.startAt, s.endAt, tz)}`;
    let note = "Find cover in Vigilo: Requests, Cover needed.";
    if (cfg.mode === "offer") {
      const rel = await releaseForCover(companyId, "Vigilo (automatic cover)", s.id, reason ? `Declined: ${reason}` : "Declined");
      if (rel.ok) {
        const { ranked } = await rankCover(companyId, s, [s.guardId], cfg.offerCount);
        const offered = ranked.length ? await offerShift(companyId, "Vigilo (automatic cover)", s.id, ranked.slice(0, cfg.offerCount).map((r) => r.guardId)) : null;
        note = offered?.ok && offered.offered ? `Offered to ${offered.offeredNames.join(", ")}.` : "No one eligible to offer it to. Find cover in Vigilo.";
      }
    }
    for (const p of cfg.managerPhones) await trySms(p, `Vigilo: ${name} declined ${when}. ${note}`);
  } catch (e) {
    log.error("cover.onshiftdeclined", { err: e });
  }
}

/**
 * Put someone on a cover shift straight away: checked against the live
 * roster, published to them at once and texted (cover is usually urgent).
 * Works for a released shift or a declined one still assigned.
 */
export async function assignCover(companyId: string, actor: string, shiftId: string, guardId: string, override?: string | null) {
  let s = await prisma.shift.findFirst({ where: { id: shiftId, roster: { companyId } }, select: shiftSel });
  if (!s) return { ok: false as const, status: 404, message: "not found" };
  if (s.guardId && s.status === "REJECTED") {
    const rel = await releaseForCover(companyId, actor, s.id, "Declined");
    if (!rel.ok) return rel;
    s = { ...s, guardId: null };
  }
  if (s.guardId) return { ok: false as const, status: 409, message: "Someone is already on this shift." };
  const guard = await prisma.guard.findFirst({ where: { id: guardId, companyId, active: true }, select: { id: true, firstName: true, lastName: true, phone: true } });
  if (!guard) return { ok: false as const, status: 404, message: "Employee not found." };
  const gate = await conflictGate(companyId, [{ id: s.id, guardId, siteId: s.siteId, start: s.startAt, end: s.endAt, breakMins: s.breakMins }], override);
  if (gate.error) return { ok: false as const, status: 409, message: gate.error };
  const now = new Date();
  const r = await prisma.shift.updateMany({
    where: { id: s.id, guardId: null, claimedAt: null },
    data: { guardId, status: "PENDING", publishedAt: now, confirmedAt: null, rejectedAt: null, rejectionReason: null },
  });
  if (!r.count) return { ok: false as const, status: 409, message: "Someone took this shift a moment ago." };
  // Close any outstanding offers.
  await prisma.shiftOffer.updateMany({ where: { shiftId: s.id, status: { in: ["OFFERED", "CLAIMED"] }, guardId: { not: guardId } }, data: { status: "EXPIRED" } });
  const { tz } = await getPaySettings(companyId);
  await trySms(guard.phone, `Hi ${guard.firstName}, you've been given a shift: ${s.site.name} ${shiftLabel(s.startAt, s.endAt, tz)}. Please confirm in the Vigilo app.`, guard.id);
  await logChanges(companyId, actor, [{ shiftId: s.id, rosterId: s.rosterId, action: "COVER", summary: `${guard.firstName} ${guard.lastName} covering`, before: { guardId: null }, after: { guardId } }]);
  return { ok: true as const, warnings: gate.warnings };
}
