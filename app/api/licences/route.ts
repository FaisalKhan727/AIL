import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import {
  licenceCreateSchema,
  licenceInclude,
  logEvent,
  parseDateOnly,
  saveDocument,
  serialiseLicence,
  syncLegacyGuardFields,
} from "@/lib/server/licences";
import { guardCompliance, licenceStatus } from "@/lib/licences";
import { pageArgs, pageOf, pageParams } from "@/lib/pagination";

// Without limit/cursor: every licence (the compliance page filters them in
// the browser), up to UNPAGED_MAX. With them: a page of licences in the same
// order plus `nextCursor`; stats and per-employee levels always cover
// everyone.
const UNPAGED_MAX = 50_000;

export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  let page;
  try { page = pageParams(new URL(req.url), { defaultLimit: 200, max: 1000, unpaged: UNPAGED_MAX }); } catch { return jsonError("Invalid cursor", 400); }

  const where = { companyId: auth.companyId };
  const [rows, guards, all] = await Promise.all([
    prisma.licence.findMany({
      where,
      include: licenceInclude,
      orderBy: [{ expiryDate: "asc" }, { createdAt: "desc" }, { id: "asc" }],
      ...pageArgs(page),
    }),
    prisma.guard.findMany({
      where: { companyId: auth.companyId, active: true },
      select: { id: true, firstName: true, lastName: true },
      orderBy: { lastName: "asc" },
    }),
    // What the stats need, for everyone (only when a page was asked for).
    page.paged ? prisma.licence.findMany({ where, select: { guardId: true, type: true, expiryDate: true, verification: true, guard: { select: { active: true } } } }) : null,
  ]);
  const { items, nextCursor } = pageOf(rows, page);

  const now = new Date();
  const licences = items.map((l) => serialiseLicence(l, now));
  // Stats describe the working roster, so licences of deactivated guards are
  // listed but not counted.
  const statusRows = all ? all.map((l) => ({ guardActive: l.guard.active, status: licenceStatus(l, now) })) : licences;
  const active = statusRows.filter((l) => l.guardActive);
  const count = (s: string) => active.filter((l) => l.status === s).length;

  const byGuard = new Map<string, { type: string; expiryDate: Date | null; verification: string }[]>();
  for (const l of all ?? rows) { const x = byGuard.get(l.guardId); if (x) x.push(l); else byGuard.set(l.guardId, [l]); }
  const guardLevels = guards.map((g) => ({
    id: g.id,
    name: `${g.firstName} ${g.lastName}`,
    ...guardCompliance(byGuard.get(g.id) ?? [], now),
  }));
  const compliant = guardLevels.filter((g) => g.level !== "block").length;

  return NextResponse.json({
    licences,
    ...(page.paged ? { nextCursor } : {}),
    guards: guardLevels,
    stats: {
      total: active.length,
      valid: count("VALID"),
      expiring: count("EXPIRING"),
      urgent: count("URGENT"),
      expired: count("EXPIRED"),
      unverified: count("UNVERIFIED"),
      rejected: count("REJECTED"),
      guardsTotal: guards.length,
      guardsCompliant: compliant,
      score: guards.length ? Math.round((compliant / guards.length) * 100) : 100,
    },
  });
}

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = licenceCreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return jsonError(first?.message || "validation", 400, parsed.error.flatten());
  }
  const d = parsed.data;

  const guard = await prisma.guard.findFirst({ where: { id: d.guardId, companyId: auth.companyId } });
  if (!guard) return jsonError("guard not found", 404);

  const licence = await prisma.licence.create({
    data: {
      companyId: auth.companyId,
      guardId: guard.id,
      type: d.type,
      number: d.number,
      state: d.state,
      issueDate: parseDateOnly(d.issueDate),
      expiryDate: parseDateOnly(d.expiryDate),
      source: "ADMIN",
    },
  });
  const actor = auth.session.user.name || "Admin";
  await logEvent(licence.id, actor, "CREATED", "Added by office");
  if (d.document && (await saveDocument(licence.id, d.document))) {
    await logEvent(licence.id, actor, "DOCUMENT", d.document.name);
  }
  await syncLegacyGuardFields(guard.id);

  const full = await prisma.licence.findUniqueOrThrow({ where: { id: licence.id }, include: licenceInclude });
  return NextResponse.json(serialiseLicence(full), { status: 201 });
}
