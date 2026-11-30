import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { clientIp, hit } from "@/lib/rate-limit";
import { currentQrCode } from "@/lib/attendance/qr";

export const dynamic = "force-dynamic";

/**
 * Public: a site tablet's current QR code. The kiosk token in the URL is the
 * only credential (random, 24 bytes); it shows nothing but the site's name
 * and a code that is useless without a signed-in staff member at the site.
 */
export async function GET(req: Request, { params }: { params: { token: string } }) {
  if (!hit(`kiosk:${clientIp(req.headers)}`, 120, 60_000).ok) {
    return NextResponse.json({ error: "Too many requests. Wait a minute." }, { status: 429 });
  }
  const token = params.token;
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(token)) return NextResponse.json({ error: "This kiosk link isn't valid." }, { status: 404 });
  const site = await prisma.site.findUnique({ where: { kioskToken: token }, select: { id: true, name: true, active: true, qrSecret: true } });
  if (!site || !site.active || !site.qrSecret) {
    return NextResponse.json({ error: "This kiosk link has been turned off or replaced. Ask the office for the new link." }, { status: 404 });
  }
  const now = Date.now();
  const { code, expiresAt } = currentQrCode(site.qrSecret, site.id, now);
  return NextResponse.json(
    {
      siteName: site.name,
      path: `/m/qr?s=${encodeURIComponent(site.id)}&c=${encodeURIComponent(code)}`,
      code,
      expiresAt,
      serverTime: new Date(now),
    },
    { headers: { "cache-control": "no-store" } },
  );
}
