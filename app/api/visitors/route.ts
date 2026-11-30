import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin, companySite, fieldAdmin } from "@/lib/server/field-ops/common";
import { serialiseVisitor, signInVisitor, visitorInSchema, visitorSelect } from "@/lib/server/field-ops/registers";
import { rollCall } from "@/lib/field-ops/registers";
import { companyTz } from "@/lib/server/inspections";
import { localMidnight } from "@/lib/server/client-portal";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Visitor register: everyone on site now (roll-call, across locations) and
 * the log for a date range. ?siteId= narrows both.
 */
export async function GET(req: Request) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const q = new URL(req.url).searchParams;
  const tz = await companyTz(auth.companyId);
  const siteId = q.get("siteId") || undefined;
  const from = q.get("from"), to = q.get("to");
  const where: Prisma.VisitorLogWhereInput = { companyId: auth.companyId, ...(siteId ? { siteId } : {}) };
  const range: Prisma.VisitorLogWhereInput = {
    ...where,
    signedInAt: {
      gte: from && YMD.test(from) ? localMidnight(from, tz) : new Date(Date.now() - 7 * 86_400_000),
      ...(to && YMD.test(to) ? { lt: new Date(localMidnight(to, tz).getTime() + 86_400_000) } : {}),
    },
  };
  const text = q.get("q")?.trim();
  if (text) range.OR = ["name", "company", "host", "badgeNo", "vehicleRego"].map((f) => ({ [f]: { contains: text, mode: "insensitive" } }));
  const [present, log] = await Promise.all([
    prisma.visitorLog.findMany({ where: { ...where, signedOutAt: null }, select: visitorSelect, orderBy: { signedInAt: "asc" }, take: 2000 }),
    prisma.visitorLog.findMany({ where: range, select: visitorSelect, orderBy: { signedInAt: "desc" }, take: 1000 }),
  ]);
  const siteIds = [...new Set([...present, ...log].map((v) => v.siteId))];
  const names = new Map((await prisma.site.findMany({ where: { companyId: auth.companyId, id: { in: siteIds } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
  const rc = rollCall(present, (id) => names.get(id) ?? "");
  return NextResponse.json({
    rollCall: { total: rc.total, sites: rc.sites.map((s) => ({ ...s, people: s.people.map(serialiseVisitor) })) },
    log: log.map((v) => ({ ...serialiseVisitor(v), siteName: names.get(v.siteId) ?? "" })),
  });
}

export async function POST(req: Request) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const parsed = visitorInSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "That sign-in couldn't be read.", 400);
  if (!(await companySite(auth.companyId, parsed.data.siteId))) return jsonError("Location not found", 404);
  const r = await signInVisitor(auth.companyId, { name: auth.name }, parsed.data);
  if (!r.ok) return jsonError(r.message, r.status);
  await auditAdmin(auth, "visitor.signed_in", `${auth.name} signed in ${parsed.data.name}`, { type: "visitor", id: r.id });
  return NextResponse.json(r, { status: 201 });
}
