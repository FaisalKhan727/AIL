// Post orders: database side. Versions are append-only; acknowledgements are
// per guard and version. performAttendance (lib/server/attendance.ts) calls
// postOrderGate before a clock-in.
import { prisma } from "@/lib/prisma";
import { gateMessage, pendingOrders, renderMarkdown } from "@/lib/field-ops/post-orders";

export async function siteOrders(companyId: string, siteIds: string[]) {
  if (!siteIds.length) return [];
  return prisma.postOrder.findMany({
    where: { companyId, siteId: { in: siteIds }, active: true, currentVersion: { gt: 0 } },
    include: { versions: { select: { version: true, requireAck: true, body: true, changeNote: true, publishedAt: true, publishedBy: true }, orderBy: { version: "desc" } } },
    orderBy: { title: "asc" },
  });
}

export async function guardAcks(companyId: string, guardId: string, postOrderIds: string[]) {
  if (!postOrderIds.length) return [];
  return prisma.postOrderAck.findMany({ where: { companyId, guardId, postOrderId: { in: postOrderIds } }, select: { postOrderId: true, version: true, at: true } });
}

/** Post orders a guard still has to acknowledge at these locations. */
export async function pendingFor(companyId: string, guardId: string, siteIds: string[]) {
  const orders = await siteOrders(companyId, siteIds);
  const acks = await guardAcks(companyId, guardId, orders.map((o) => o.id));
  return pendingOrders(orders, acks);
}

/** Null when the guard may clock in at this location; otherwise why not. */
export async function postOrderGate(companyId: string, guardId: string, siteId: string, siteName: string): Promise<{ message: string; pending: { id: string; title: string; version: number }[] } | null> {
  const pending = await pendingFor(companyId, guardId, [siteId]);
  if (!pending.length) return null;
  return { message: gateMessage(siteName, pending.length), pending: pending.map((p) => ({ id: p.id, title: p.title, version: p.current })) };
}

/** Everything the staff app shows for a location's post orders. */
export async function postOrdersForGuard(companyId: string, guardId: string, siteIds: string[]) {
  const orders = await siteOrders(companyId, siteIds);
  const acks = await guardAcks(companyId, guardId, orders.map((o) => o.id));
  const pending = new Set(pendingOrders(orders, acks).map((p) => p.id));
  return orders.map((o) => {
    const cur = o.versions[0];
    const mine = acks.filter((a) => a.postOrderId === o.id).sort((a, b) => b.version - a.version)[0];
    return {
      id: o.id, siteId: o.siteId, title: o.title, version: o.currentVersion, html: renderMarkdown(cur?.body ?? ""), changeNote: cur?.changeNote ?? null,
      publishedAt: cur?.publishedAt.toISOString() ?? null, needsAck: pending.has(o.id),
      acknowledgedVersion: mine?.version ?? null, acknowledgedAt: mine?.at.toISOString() ?? null,
    };
  });
}

export async function acknowledge(companyId: string, guardId: string, postOrderId: string, version: number) {
  const o = await prisma.postOrder.findFirst({ where: { id: postOrderId, companyId, active: true }, select: { id: true, currentVersion: true, title: true, siteId: true } });
  if (!o) return { ok: false as const, status: 404, message: "Post order not found" };
  if (version !== o.currentVersion) return { ok: false as const, status: 409, message: "These instructions have just been updated. Read the new version and acknowledge it." };
  await prisma.postOrderAck.createMany({ data: [{ companyId, postOrderId, version, guardId }], skipDuplicates: true });
  return { ok: true as const, title: o.title, siteId: o.siteId };
}

/** Acknowledgement status for the console: every guard rostered at the site in the last 60 / next 30 days. */
export async function ackStatus(companyId: string, postOrderId: string, now: Date = new Date()) {
  const o = await prisma.postOrder.findFirst({ where: { id: postOrderId, companyId }, include: { versions: { select: { version: true, requireAck: true } } } });
  if (!o) return null;
  const shifts = await prisma.shift.findMany({
    where: { companyId, siteId: o.siteId, guardId: { not: null }, status: { notIn: ["CANCELLED", "REJECTED"] }, startAt: { gte: new Date(now.getTime() - 60 * 86_400_000), lte: new Date(now.getTime() + 30 * 86_400_000) } },
    select: { guardId: true, startAt: true },
    orderBy: { startAt: "asc" },
  });
  const nextShift = new Map<string, Date>();
  for (const s of shifts) if (s.startAt >= now && !nextShift.has(s.guardId!)) nextShift.set(s.guardId!, s.startAt);
  const guardIds = [...new Set(shifts.map((s) => s.guardId!))];
  const [guards, acks] = await Promise.all([
    prisma.guard.findMany({ where: { companyId, id: { in: guardIds } }, select: { id: true, firstName: true, lastName: true, active: true } }),
    prisma.postOrderAck.findMany({ where: { companyId, postOrderId }, select: { guardId: true, version: true, at: true } }),
  ]);
  const pendingIds = new Set(guards.filter((g) => pendingOrders([o], acks.filter((a) => a.guardId === g.id).map((a) => ({ postOrderId, version: a.version }))).length).map((g) => g.id));
  return guards.filter((g) => g.active).map((g) => {
    const mine = acks.filter((a) => a.guardId === g.id).sort((a, b) => b.version - a.version)[0];
    return { guardId: g.id, name: `${g.firstName} ${g.lastName}`, acknowledged: !pendingIds.has(g.id), version: mine?.version ?? null, at: mine?.at.toISOString() ?? null, nextShift: nextShift.get(g.id)?.toISOString() ?? null };
  }).sort((a, b) => Number(a.acknowledged) - Number(b.acknowledged) || a.name.localeCompare(b.name));
}
