import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { audit } from "@/lib/server/audit";
import { emergencyContactsSchema } from "@/lib/hr";
import { emergencyContacts, replaceEmergencyContacts } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

/** The signed-in employee keeps their own emergency contacts up to date. */
export async function GET() {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const guard = await prisma.guard.findUniqueOrThrow({ where: { id: auth.guardId } });
  return NextResponse.json({ contacts: await emergencyContacts(guard) });
}

export async function PUT(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const parsed = emergencyContactsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const guard = await prisma.guard.findUniqueOrThrow({ where: { id: auth.guardId } });
  const contacts = await replaceEmergencyContacts(guard, parsed.data.contacts.map((c) => ({ name: c.name, relationship: c.relationship ?? null, phone: c.phone, email: c.email ?? null })));
  await audit({
    companyId: auth.companyId, actorType: "GUARD", actorId: guard.id, actorName: `${guard.firstName} ${guard.lastName}`,
    action: "hr.emergency_contacts_updated", targetType: "GUARD", targetId: guard.id,
    summary: `${guard.firstName} ${guard.lastName} updated their emergency contacts (${contacts.length})`, meta: { count: contacts.length },
  });
  return NextResponse.json({ contacts });
}
