import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { emergencyContactsSchema } from "@/lib/hr";
import { emergencyContacts, replaceEmergencyContacts, requireEmployee } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

// Emergency contacts are needed by operations (incidents, welfare), so every
// admin of the company can see and change them, HR access or not.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: false });
  if ("error" in r) return r.error;
  return NextResponse.json({ contacts: await emergencyContacts(r.guard) });
}

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: false });
  if ("error" in r) return r.error;
  const parsed = emergencyContactsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400, parsed.error.flatten());
  const contacts = await replaceEmergencyContacts(r.guard, parsed.data.contacts.map((c) => ({ name: c.name, relationship: c.relationship ?? null, phone: c.phone, email: c.email ?? null })));
  await auditAdmin(r.auth, "hr.emergency_contacts_updated", {
    targetType: "GUARD", targetId: r.guard.id,
    summary: `Updated emergency contacts for ${r.guard.firstName} ${r.guard.lastName} (${contacts.length})`,
    meta: { count: contacts.length },
  });
  return NextResponse.json({ contacts });
}
