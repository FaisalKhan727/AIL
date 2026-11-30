import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { newToken } from "@/lib/attendance/qr";

const view = (s: { kioskToken: string | null; qrSecret: string | null }) => ({
  configured: Boolean(s.kioskToken && s.qrSecret),
  // Relative; the page prefixes its own origin.
  kioskPath: s.kioskToken ? `/kiosk/${s.kioskToken}` : null,
});

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const site = await prisma.site.findFirst({ where: { id: params.id, companyId: auth.companyId }, select: { kioskToken: true, qrSecret: true } });
  if (!site) return jsonError("Site not found", 404);
  return NextResponse.json(view(site));
}

/**
 * Set up the site's kiosk, or rotate it: a new QR secret (codes already on
 * screen stop working) and a new kiosk link (the old link stops working).
 */
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const site = await prisma.site.findFirst({ where: { id: params.id, companyId: auth.companyId }, select: { id: true } });
  if (!site) return jsonError("Site not found", 404);
  const updated = await prisma.site.update({
    where: { id: site.id },
    data: { qrSecret: newToken(32), kioskToken: newToken(24) },
    select: { kioskToken: true, qrSecret: true },
  });
  return NextResponse.json(view(updated));
}

/** Turn QR clock-in off for the site. */
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const r = await prisma.site.updateMany({ where: { id: params.id, companyId: auth.companyId }, data: { qrSecret: null, kioskToken: null } });
  if (!r.count) return jsonError("Site not found", 404);
  return NextResponse.json(view({ kioskToken: null, qrSecret: null }));
}
