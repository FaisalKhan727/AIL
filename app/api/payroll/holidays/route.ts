import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { AU_STATES } from "@/lib/payroll";
import { AU_HOLIDAYS } from "@/lib/holidays-au";
import { getPaySettings } from "@/lib/server/payroll";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const [rows, sites, settings] = await Promise.all([
    prisma.publicHoliday.findMany({ where: { companyId: auth.companyId }, orderBy: [{ date: "asc" }, { state: "asc" }] }),
    prisma.site.findMany({ where: { companyId: auth.companyId, active: true }, select: { state: true } }),
    getPaySettings(auth.companyId),
  ]);
  // States the company works in: its locations' states, or its home state.
  const used = Array.from(new Set(sites.map((s) => s.state ?? settings.homeState)));
  return NextResponse.json({
    holidays: rows.map((h) => ({ id: h.id, date: h.date.toISOString().slice(0, 10), name: h.name, state: h.state, fromTime: h.fromTime })),
    statesInUse: used.length ? used : [settings.homeState],
    homeState: settings.homeState,
  });
}

const stateEnum = z.enum(AU_STATES);
const schema = z.union([
  z.object({ preset: z.union([stateEnum, z.literal("IN_USE")]) }),
  z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    name: z.string().trim().min(2).max(80),
    state: z.enum(["ALL", ...AU_STATES]).default("ALL"),
    fromTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 19:00").nullish(),
  }),
]);

/** Add a state's official holidays (or every state the company works in), or one holiday. */
export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Give a date and a name.", 400);
  const d = parsed.data;
  let list: { date: string; name: string; state: string; fromTime: string | null }[];
  if ("preset" in d) {
    let states: string[] = [d.preset];
    if (d.preset === "IN_USE") {
      const { homeState } = await getPaySettings(auth.companyId);
      const sites = await prisma.site.findMany({ where: { companyId: auth.companyId, active: true }, select: { state: true } });
      states = Array.from(new Set(sites.map((s) => s.state ?? homeState)));
      if (!states.length) states = [homeState];
    }
    list = states.flatMap((st) => AU_HOLIDAYS[st as (typeof AU_STATES)[number]].map((h) => ({ date: h.date, name: h.name, state: st, fromTime: h.from ?? null })));
  } else {
    list = [{ date: d.date, name: d.name, state: d.state, fromTime: d.fromTime ?? null }];
  }
  const existing = new Set((await prisma.publicHoliday.findMany({ where: { companyId: auth.companyId }, select: { date: true, state: true } })).map((h) => `${h.date.toISOString().slice(0, 10)}|${h.state}`));
  const fresh = list.filter((h) => !existing.has(`${h.date}|${h.state}`));
  if (fresh.length) {
    await prisma.publicHoliday.createMany({
      data: fresh.map((h) => ({ companyId: auth.companyId, date: new Date(`${h.date}T00:00:00.000Z`), name: h.name, state: h.state, fromTime: h.fromTime })),
      skipDuplicates: true,
    });
  }
  return NextResponse.json({ ok: true, added: fresh.length, skipped: list.length - fresh.length }, { status: 201 });
}

export async function DELETE(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return jsonError("id required", 400);
  await prisma.publicHoliday.deleteMany({ where: { id, companyId: auth.companyId } });
  return NextResponse.json({ ok: true });
}
