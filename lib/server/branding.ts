// The company's logo (Setting invoice_logo, set on the invoice template) for
// headers. The image itself is served by /api/branding/logo; the query
// string changes when the logo does, so browsers don't show a stale one.
import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import { LOGO_KEY } from "@/lib/server/documents";

export async function companyLogoUrl(companyId: string): Promise<string | null> {
  const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: LOGO_KEY } } });
  if (!row?.value) return null;
  return `/api/branding/logo?v=${createHash("sha1").update(row.value).digest("hex").slice(0, 10)}`;
}
