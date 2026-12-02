import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { hit } from "@/lib/rate-limit";
import { requireClientSection } from "@/lib/server/client-portal";

const schema = z.object({ text: z.string().trim().min(1, "Write a comment first.").max(2000, "Keep comments under 2,000 characters.") });

// A client adds a comment to an incident's timeline. They can't change
// anything else about the incident.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireClientSection("incidents");
  if ("error" in auth) return auth.error;
  if (!(await hit(`client-comment:${auth.userId}`, 20, 15 * 60_000)).ok) return jsonError("Too many comments in a short time. Try again shortly.", 429);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Write a comment first.", 400);
  const inc = await prisma.incident.findFirst({ where: { id: params.id, companyId: auth.companyId }, select: { id: true, siteId: true, status: true } });
  const site = inc ? await prisma.site.findFirst({ where: { id: inc.siteId, companyId: auth.companyId, clientId: auth.clientId }, select: { id: true } }) : null;
  if (!inc || !site) return jsonError("not found", 404);
  if (inc.status === "ARCHIVED") return jsonError("This incident is closed to comments.", 409);
  const update = await prisma.incidentUpdate.create({
    data: { incidentId: inc.id, actor: `${auth.name} (client)`.slice(0, 120), text: parsed.data.text },
    select: { id: true, at: true, actor: true, text: true },
  });
  return NextResponse.json(update, { status: 201 });
}
