import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { helpSteps } from "@/lib/server/onboarding";

// Setup progress (from real records) for the getting-started checklist.
export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  return NextResponse.json({ steps: await helpSteps(auth.companyId) });
}

const schema = z.object({
  kind: z.enum(["IDEA", "PROBLEM", "QUESTION"]),
  message: z.string().trim().min(5, "Tell us a little more").max(4000),
  page: z.string().max(200).optional(),
});

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const recent = await prisma.feedback.count({ where: { companyId: auth.companyId, createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
  if (recent >= 20) return jsonError("That's a lot of messages in an hour. Please try again later.", 429);
  const f = await prisma.feedback.create({
    data: { companyId: auth.companyId, adminId: auth.session.user.id, name: auth.session.user.name || "Admin", email: auth.session.user.email ?? null, ...parsed.data },
  });
  return NextResponse.json({ id: f.id }, { status: 201 });
}
