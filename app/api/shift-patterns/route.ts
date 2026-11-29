import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { DAYS, PRESETS } from "@/lib/scheduling/patterns";
import { patternSchema } from "@/lib/scheduling/pattern-schema";

const select = { id: true, siteId: true, name: true, startTime: true, endTime: true, daysOfWeek: true, headcount: true, role: true, active: true, sortOrder: true } as const;

// Shift patterns for the company's sites (optionally one client's or one site's).
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const sp = new URL(req.url).searchParams;
  const clientId = sp.get("clientId"), siteId = sp.get("siteId");
  const rows = await prisma.shiftTemplate.findMany({
    where: { site: { companyId: auth.companyId, ...(clientId ? { clientId } : {}) }, ...(siteId ? { siteId } : {}) },
    select,
    orderBy: [{ siteId: "asc" }, { sortOrder: "asc" }, { startTime: "asc" }],
  });
  return NextResponse.json(rows);
}

const createSchema = z.union([
  patternSchema.extend({ siteId: z.string().min(1) }),
  z.object({ siteId: z.string().min(1), preset: z.string(), headcount: z.coerce.number().int().min(1).max(50).default(1) }),
]);

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const site = await prisma.site.findFirst({ where: { id: d.siteId, companyId: auth.companyId } });
  if (!site) return jsonError("site not found", 404);
  const count = await prisma.shiftTemplate.count({ where: { siteId: site.id } });
  if ("preset" in d) {
    const preset = PRESETS.find((p) => p.key === d.preset);
    if (!preset) return jsonError("Unknown preset", 400);
    await prisma.shiftTemplate.createMany({
      data: preset.shifts.map((s, i) => ({ siteId: site.id, name: s.name, startTime: s.startTime, endTime: s.endTime, crossesMidnight: s.endTime <= s.startTime, daysOfWeek: DAYS.join(","), headcount: d.headcount, sortOrder: count + i })),
    });
    return NextResponse.json({ added: preset.shifts.length }, { status: 201 });
  }
  const row = await prisma.shiftTemplate.create({
    data: { siteId: site.id, name: d.name, startTime: d.startTime, endTime: d.endTime, crossesMidnight: d.endTime <= d.startTime, daysOfWeek: d.daysOfWeek.join(","), headcount: d.headcount, role: d.role ?? null, active: d.active ?? true, sortOrder: count },
    select,
  });
  return NextResponse.json(row, { status: 201 });
}
