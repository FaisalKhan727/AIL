import { NextResponse } from "next/server";
import { z } from "zod";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { clientIp, hit, hitIp } from "@/lib/rate-limit";
import { quoteDisplayStatus } from "@/lib/billing";
import { getDocSettings } from "@/lib/server/documents";

// Public: the client answering a quote. The random token in the URL is the
// only credential, and it opens only this one quote.

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept"), name: z.string().trim().min(2, "Type your full name to accept.").max(120), agree: z.literal(true, { errorMap: () => ({ message: "Tick the box to confirm you accept." }) }) }),
  z.object({ action: z.literal("decline"), reason: z.string().trim().min(1, "Let us know why, so we can do better.").max(1000) }),
]);

export async function POST(req: Request, { params }: { params: { token: string } }) {
  const ip = clientIp(req.headers);
  const limit = (await hitIp("quote-answer", req.headers, 10, 15 * 60_000)).ok ? await hit(`quote-answer:token:${params.token.slice(0, 100)}`, 10, 15 * 60_000) : { ok: false, retryAfter: 900 };
  if (!limit.ok) return NextResponse.json({ error: "Too many attempts. Try again shortly." }, { status: 429, headers: { "retry-after": String(limit.retryAfter) } });
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(params.token)) return jsonError("not found", 404);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const q = await prisma.quote.findUnique({ where: { publicToken: params.token }, select: { id: true, companyId: true, status: true, validUntil: true } });
  if (!q || q.status === "DRAFT") return jsonError("not found", 404);
  const { tz } = await getDocSettings(q.companyId);
  const status = quoteDisplayStatus(q, formatInTimeZone(new Date(), tz, "yyyy-MM-dd"));
  if (status === "EXPIRED") return jsonError("This quote has expired. Contact us for an updated quote.", 409);
  if (status !== "SENT") return jsonError(`This quote has already been ${status.toLowerCase()}.`, 409);
  const now = new Date();
  const data = parsed.data.action === "accept"
    ? { status: "ACCEPTED", acceptedAt: now, acceptedName: parsed.data.name, acceptedIp: ip.slice(0, 64) }
    : { status: "DECLINED", declinedAt: now, declineReason: parsed.data.reason, acceptedIp: ip.slice(0, 64) };
  // Only a quote still waiting for an answer changes, so two clicks can't both win.
  const done = await prisma.quote.updateMany({ where: { id: q.id, status: "SENT" }, data });
  if (done.count !== 1) return jsonError("This quote has already been answered.", 409);
  return NextResponse.json({ ok: true, status: data.status });
}
