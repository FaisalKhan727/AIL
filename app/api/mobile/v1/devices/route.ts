import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { parseJson, withParticipant } from "@/lib/messaging/http";

const registerSchema = z.object({
  // The FCM registration token (iOS apps: the FCM token, not the raw APNs token).
  token: z.string().trim().min(16).max(4096),
  platform: z.enum(["IOS", "ANDROID", "WEB"]),
  appVersion: z.string().trim().max(40).optional(),
});

/**
 * Register this device for push notifications. Call after sign-in and
 * whenever the provider issues a new token. A token already registered to
 * someone else (a shared phone) moves to the caller.
 */
export async function POST(req: Request) {
  return withParticipant(async (p) => {
    const parsed = await parseJson(req, registerSchema);
    if (!parsed.ok) return parsed.res;
    const owner = { companyId: p.companyId, ownerType: p.type, adminUserId: p.type === "ADMIN" ? p.id : null, guardId: p.type === "GUARD" ? p.id : null };
    const row = await prisma.deviceToken.upsert({
      where: { token: parsed.data.token },
      create: { ...owner, token: parsed.data.token, platform: parsed.data.platform, appVersion: parsed.data.appVersion || null },
      update: { ...owner, platform: parsed.data.platform, appVersion: parsed.data.appVersion || null, lastSeenAt: new Date() },
      select: { id: true, platform: true, appVersion: true, createdAt: true, lastSeenAt: true },
    });
    return NextResponse.json({ device: row }, { status: 201 });
  });
}

const removeSchema = z.object({ token: z.string().trim().min(1).max(4096) });

// Stop push notifications to this device (e.g. the user turned them off). Removing an unknown token is fine.
export async function DELETE(req: Request) {
  return withParticipant(async (p) => {
    const parsed = await parseJson(req, removeSchema);
    if (!parsed.ok) return parsed.res;
    const r = await prisma.deviceToken.deleteMany({
      where: { token: parsed.data.token, companyId: p.companyId, ...(p.type === "ADMIN" ? { adminUserId: p.id } : { guardId: p.id }) },
    });
    return NextResponse.json({ ok: true, removed: r.count });
  });
}
