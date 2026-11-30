import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin, fieldAdmin, settingsOf } from "@/lib/server/field-ops/common";
import { MAX_INTERVAL, MIN_INTERVAL, SAFETY_PHONES_KEY, WELFARE_DEFAULT_KEY, WELFARE_ESCALATE_KEY, WELFARE_REMIND_KEY } from "@/lib/field-ops/welfare";
import { PORTAL_DAR_KEY, PORTAL_VISITORS_KEY, REPORT_DAR_KEY } from "@/lib/field-ops/registers";
import { normalisePhone } from "@/lib/phone";

const KEYS = [WELFARE_DEFAULT_KEY, WELFARE_REMIND_KEY, WELFARE_ESCALATE_KEY, SAFETY_PHONES_KEY, "form_alert_phones", PORTAL_DAR_KEY, PORTAL_VISITORS_KEY, REPORT_DAR_KEY];
/** What clients see is an owner's decision, like guard names in the portal. */
const OWNER_ONLY = new Set([PORTAL_DAR_KEY, PORTAL_VISITORS_KEY]);

const interval = z.number().int().refine((n) => n === 0 || (n >= MIN_INTERVAL && n <= MAX_INTERVAL), `Use 0 (off) or ${MIN_INTERVAL}–${MAX_INTERVAL} minutes`);
const schema = z.object({
  settings: z.object({
    [WELFARE_DEFAULT_KEY]: interval.optional(),
    [WELFARE_REMIND_KEY]: z.number().int().min(1).max(120).optional(),
    [WELFARE_ESCALATE_KEY]: z.number().int().min(2).max(240).optional(),
    [SAFETY_PHONES_KEY]: z.string().max(400).optional(),
    form_alert_phones: z.string().max(400).optional(),
    [PORTAL_DAR_KEY]: z.boolean().optional(),
    [PORTAL_VISITORS_KEY]: z.boolean().optional(),
    [REPORT_DAR_KEY]: z.boolean().optional(),
  }).partial().optional(),
  // Per-location welfare interval: null follows the company default, 0 is off.
  sites: z.array(z.object({ siteId: z.string().min(1).max(64), welfareIntervalMins: interval.nullable() })).max(500).optional(),
});

/** Field operations settings: welfare checks, alert contacts, what the client portal shows. */
export async function GET() {
  const auth = await fieldAdmin();
  if ("error" in auth) return auth.error;
  const [values, sites, cfg] = await Promise.all([
    settingsOf(auth.companyId, KEYS),
    prisma.site.findMany({ where: { companyId: auth.companyId, active: true }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 1000 }),
    prisma.siteFieldConfig.findMany({ where: { companyId: auth.companyId } }),
  ]);
  const by = new Map(cfg.map((c) => [c.siteId, c.welfareIntervalMins]));
  return NextResponse.json({
    settings: values,
    sites: sites.map((s) => ({ siteId: s.id, name: s.name, welfareIntervalMins: by.get(s.id) ?? null })),
    canEditPortal: auth.role === "OWNER",
  });
}

function phones(v: string): string | null {
  const list = v.split(",").map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  for (const p of list) {
    const n = normalisePhone(p);
    if (!n) return null;
    out.push(n);
  }
  return out.slice(0, 10).join(",");
}

export async function PATCH(req: Request) {
  const auth = await fieldAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Those settings couldn't be read.", 400);
  const { settings = {}, sites = [] } = parsed.data;
  const writes: { key: string; value: string }[] = [];
  for (const [k, v] of Object.entries(settings)) {
    if (v === undefined) continue;
    if (OWNER_ONLY.has(k) && auth.role !== "OWNER") return jsonError("Only an owner can change what clients see in the client portal.", 403);
    let value = String(v);
    if (k === SAFETY_PHONES_KEY || k === "form_alert_phones") {
      const p = phones(String(v));
      if (p === null) return jsonError("One of the phone numbers isn't valid. Use Australian mobile numbers separated by commas.", 400);
      value = p;
    }
    writes.push({ key: k, value });
  }
  if (sites.length) {
    const own = new Set((await prisma.site.findMany({ where: { companyId: auth.companyId, id: { in: sites.map((s) => s.siteId) } }, select: { id: true } })).map((s) => s.id));
    if (sites.some((s) => !own.has(s.siteId))) return jsonError("Location not found", 404);
  }
  await prisma.$transaction([
    ...writes.map((w) => prisma.setting.upsert({ where: { companyId_key: { companyId: auth.companyId, key: w.key } }, update: { value: w.value }, create: { companyId: auth.companyId, key: w.key, value: w.value } })),
    ...sites.map((s) => prisma.siteFieldConfig.upsert({ where: { siteId: s.siteId }, update: { welfareIntervalMins: s.welfareIntervalMins }, create: { siteId: s.siteId, companyId: auth.companyId, welfareIntervalMins: s.welfareIntervalMins } })),
  ]);
  await auditAdmin(auth, "settings.field_ops_updated", `${auth.name} changed field operations settings`, undefined, { settings: Object.fromEntries(writes.map((w) => [w.key, w.value])), sites });
  return NextResponse.json({ ok: true });
}
