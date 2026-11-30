import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { LOGO_KEY } from "@/lib/server/documents";

// The company's logo (the one on its invoices) as an image, for the console,
// portals and staff app headers. Any signed-in user sees their own company's.
export async function GET() {
  const session = await getServerSession(authOptions);
  const companyId = session?.user?.companyId;
  if (!companyId) return new NextResponse(null, { status: 401 });
  const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: LOGO_KEY } } });
  const m = row?.value ? /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(row.value) : null;
  if (!m) return new NextResponse(null, { status: 404 });
  return new NextResponse(Buffer.from(m[2], "base64"), {
    headers: { "content-type": m[1], "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" },
  });
}
