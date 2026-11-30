import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireGuard } from "@/lib/api";

const schema = z.object({ deviceToken: z.string().min(1).max(4096).optional() }).optional();

// Sign this app out: the bearer token stops working, and the device's push token (if sent) is removed.
export async function POST(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  if (!auth.mobileSessionId) return NextResponse.json({ error: "Sign out of the web app from its profile page." }, { status: 400 });
  const text = await req.text();
  let body: unknown;
  try { body = text ? JSON.parse(text) : undefined; } catch { body = null; }
  const parsed = schema.safeParse(body);
  await prisma.mobileSession.update({ where: { id: auth.mobileSessionId }, data: { revokedAt: new Date() } });
  if (parsed.success && parsed.data?.deviceToken) {
    await prisma.deviceToken.deleteMany({ where: { token: parsed.data.deviceToken, guardId: auth.guardId } });
  }
  return NextResponse.json({ ok: true });
}
