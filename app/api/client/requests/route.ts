import { NextResponse } from "next/server";
import { z } from "zod";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { hit } from "@/lib/rate-limit";
import { trySms } from "@/lib/server/ops";
import { REQUEST_KINDS, REQUEST_KIND_LABEL } from "@/lib/client-portal";
import { guarded, portalScope, requireClientSection } from "@/lib/server/client-portal";

const select = { id: true, siteId: true, kind: true, details: true, preferredStart: true, preferredEnd: true, status: true, response: true, respondedAt: true, createdBy: true, createdAt: true, updatedAt: true } as const;

export async function GET() {
  const auth = await requireClientSection("requests");
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const rows = await prisma.clientRequest.findMany({ where: { companyId: auth.companyId, clientId: auth.clientId }, select, orderBy: { createdAt: "desc" }, take: 200 });
    const site = new Map(scope.sites.map((s) => [s.id, s.name]));
    return NextResponse.json({ requests: rows.map((r) => ({ ...r, site: r.siteId ? site.get(r.siteId) ?? null : null })) });
  });
}

const optDate = z.union([z.literal(""), z.string().datetime({ offset: true })]).nullish().transform((v) => (v ? new Date(v) : null));
const schema = z.object({
  kind: z.enum(REQUEST_KINDS),
  siteId: z.string().min(1).nullish(),
  details: z.string().trim().min(5, "Tell us a little more about what you need.").max(3000, "Keep it under 3,000 characters."),
  preferredStart: optDate,
  preferredEnd: optDate,
}).refine((d) => !d.preferredStart || !d.preferredEnd || d.preferredEnd > d.preferredStart, { message: "The finish must be after the start.", path: ["preferredEnd"] });

/** A client raises a service request. The company's on-call contacts are texted if any are set. */
export async function POST(req: Request) {
  const auth = await requireClientSection("requests");
  if ("error" in auth) return auth.error;
  if (!(await hit(`client-request:${auth.userId}`, 10, 60 * 60_000)).ok) return jsonError("You've sent a lot of requests in a short time. Try again later, or call us.", 429);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Check the form and try again.", 400);
  return guarded(async () => {
    const d = parsed.data;
    const scope = await portalScope(auth);
    if (d.siteId && !scope.sites.some((s) => s.id === d.siteId && s.active)) return jsonError("Choose one of your locations.", 400);
    const row = await prisma.clientRequest.create({
      data: { companyId: auth.companyId, clientId: auth.clientId, siteId: d.siteId ?? null, kind: d.kind, details: d.details, preferredStart: d.preferredStart, preferredEnd: d.preferredEnd, createdBy: auth.name.slice(0, 120), createdById: auth.userId },
      select,
    });
    const phones = (await prisma.setting.findUnique({ where: { companyId_key: { companyId: auth.companyId, key: "attendance_alert_phones" } } }))?.value
      .split(",").map((p) => p.trim()).filter(Boolean) ?? [];
    if (phones.length) {
      const site = d.siteId ? scope.sites.find((s) => s.id === d.siteId)?.name : null;
      const when = d.preferredStart ? ` from ${formatInTimeZone(d.preferredStart, scope.tz, "EEE d MMM HH:mm")}` : "";
      const text = `Vigilo: new client request from ${scope.client.name}${site ? ` (${site})` : ""}: ${REQUEST_KIND_LABEL[d.kind]}${when}. See Clients > Requests.`;
      for (const p of phones.slice(0, 10)) await trySms(p, text);
    }
    return NextResponse.json({ ...row, site: null }, { status: 201 });
  });
}
