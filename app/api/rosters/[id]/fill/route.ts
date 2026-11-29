import { NextResponse } from "next/server";
import { z } from "zod";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { generateConfirmCode } from "@/lib/codes";
import { expandPatterns, missingFromRoster } from "@/lib/scheduling/patterns";
import { getPaySettings } from "@/lib/server/payroll";
import { logChanges } from "@/lib/server/shift-history";
import { actorName } from "@/lib/server/crud";

const schema = z.object({ siteIds: z.array(z.string()).optional(), preview: z.boolean().optional() });

/**
 * Create the roster's shifts from each location's shift patterns, as open
 * shifts ready to assign. Only what's missing is added: running it again, or
 * after adding shifts by hand, doesn't duplicate anything.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return jsonError("validation", 400);
  const roster = await prisma.roster.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!roster) return jsonError("not found", 404);
  const { tz } = await getPaySettings(auth.companyId);
  const patterns = await prisma.shiftTemplate.findMany({
    where: { active: true, site: { companyId: auth.companyId, active: true }, ...(parsed.data.siteIds?.length ? { siteId: { in: parsed.data.siteIds } } : {}) },
    include: { site: { select: { name: true } } },
  });
  if (!patterns.length) return jsonError("No shift patterns set up yet. Add them for each location under Clients.", 400);
  const from = formatInTimeZone(roster.startDate, tz, "yyyy-MM-dd");
  const to = formatInTimeZone(roster.endDate, tz, "yyyy-MM-dd");
  const occ = expandPatterns(patterns, from, to, tz);
  const existing = await prisma.shift.findMany({ where: { rosterId: roster.id, status: { notIn: ["CANCELLED"] } }, select: { siteId: true, startAt: true, endAt: true } });
  const need = missingFromRoster(occ, existing.map((e) => ({ siteId: e.siteId, start: e.startAt, end: e.endAt })));
  const total = need.reduce((n, x) => n + x.count, 0);
  if (parsed.data.preview) return NextResponse.json({ toAdd: total, patterns: patterns.length });
  if (total > 2000) return jsonError(`That would add ${total} shifts. Shorten the roster or limit it to some locations.`, 400);

  const codes = new Set<string>();
  while (codes.size < total) codes.add(generateConfirmCode());
  const taken = new Set((await prisma.shift.findMany({ where: { confirmCode: { in: Array.from(codes) } }, select: { confirmCode: true } })).map((s) => s.confirmCode));
  const pool = Array.from(codes).filter((c) => !taken.has(c));
  while (pool.length < total) { const c = generateConfirmCode(); if (!taken.has(c) && !pool.includes(c)) pool.push(c); }

  const rows = need.flatMap((n) => Array.from({ length: n.count }, () => ({
    rosterId: roster.id, companyId: auth.companyId, guardId: null, siteId: n.siteId, templateId: n.templateId,
    startAt: n.start, endAt: n.end, role: n.role, status: "PENDING", confirmCode: pool.pop()!,
  })));
  await prisma.shift.createMany({ data: rows });
  const siteName = new Map(patterns.map((p) => [p.siteId, p.site.name]));
  await logChanges(auth.companyId, actorName(auth), [{ rosterId: roster.id, action: "CREATE", summary: `Added ${total} open shift${total === 1 ? "" : "s"} from shift patterns (${Array.from(new Set(need.map((n) => siteName.get(n.siteId)))).join(", ")})` }]);
  return NextResponse.json({ added: total }, { status: 201 });
}
