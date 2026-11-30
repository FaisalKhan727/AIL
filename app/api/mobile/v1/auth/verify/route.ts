import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { consumeOtp, normalisePhone } from "@/lib/guard-otp";
import { hit, hitIp } from "@/lib/rate-limit";
import { createMobileSession } from "@/lib/mobile/session";
import { mobileGuard, PLATFORMS } from "@/lib/mobile/http";

const schema = z.object({
  phone: z.string().min(6).max(20),
  code: z.string().trim().regex(/^\d{6}$/, "The code is 6 digits"),
  platform: z.enum(PLATFORMS).default("OTHER"),
  deviceName: z.string().trim().max(80).optional(),
  // When the number works for several companies: which one to sign in to.
  guardId: z.string().min(1).max(64).optional(),
});

// Public: exchange a texted code for a bearer token for the native app.
export async function POST(req: Request) {
  if (!(await hitIp("otp-verify", req.headers, 20, 15 * 60_000)).ok) {
    return NextResponse.json({ error: "Too many attempts. Try again in 15 minutes." }, { status: 429 });
  }
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || "validation" }, { status: 400 });
  const phone = normalisePhone(parsed.data.phone);
  if (!phone) return NextResponse.json({ error: "Enter a valid mobile number, e.g. 0412 345 678" }, { status: 400 });
  if (!(await hit(`otp-verify:phone:${phone}`, 10, 15 * 60_000)).ok) {
    return NextResponse.json({ error: "Too many attempts. Try again in 15 minutes." }, { status: 429 });
  }
  // Each code also locks after 5 wrong tries (lib/guard-otp.ts).
  if (!(await consumeOtp(phone, parsed.data.code))) {
    return NextResponse.json({ error: "That code isn't right or has expired. Request a new one." }, { status: 401 });
  }
  const guards = await prisma.guard.findMany({ where: { phone, active: true }, orderBy: { createdAt: "desc" } });
  const guard = (parsed.data.guardId && guards.find((g) => g.id === parsed.data.guardId)) || guards[0];
  if (!guard) return NextResponse.json({ error: "That code isn't right or has expired. Request a new one." }, { status: 401 });
  const { token, session } = await createMobileSession({ companyId: guard.companyId, guardId: guard.id, platform: parsed.data.platform, deviceName: parsed.data.deviceName });
  return NextResponse.json({ token, tokenType: "Bearer", expiresAt: session.expiresAt.toISOString(), sessionId: session.id, ...(await mobileGuard(guard.id)) }, { status: 201 });
}
