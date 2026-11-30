import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { allocateQuoteNumber, getDocSettings, newPublicToken, quoteInclude, serialiseQuote } from "@/lib/server/documents";
import { quoteColumns, quoteLineRows, quoteSchema } from "@/lib/server/quotes";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const [rows, { tz }] = await Promise.all([
    prisma.quote.findMany({ where: { companyId: auth.companyId }, include: quoteInclude, orderBy: { number: "desc" } }),
    getDocSettings(auth.companyId),
  ]);
  return NextResponse.json(rows.map((q) => serialiseQuote(q, tz)));
}

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = quoteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  if (d.clientId && !(await prisma.client.findFirst({ where: { id: d.clientId, companyId: auth.companyId }, select: { id: true } }))) return jsonError("client not found", 404);
  const { template } = await getDocSettings(auth.companyId);
  for (let attempt = 0; ; attempt++) {
    try {
      const q = await prisma.$transaction(async (tx) =>
        tx.quote.create({
          data: {
            companyId: auth.companyId,
            number: await allocateQuoteNumber(tx, auth.companyId),
            prefix: template.quotePrefix,
            publicToken: newPublicToken(),
            ...quoteColumns(d),
            terms: d.terms ?? (template.quoteTerms || null),
            lines: { create: quoteLineRows(d.lines) },
          },
        }),
      );
      return NextResponse.json({ id: q.id, number: q.number }, { status: 201 });
    } catch (e) {
      if (attempt < 3 && (e as { code?: string }).code === "P2002") continue;
      throw e;
    }
  }
}
