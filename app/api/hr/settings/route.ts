import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import {
  CHECKLIST_KEY, DEFAULT_CHECKLISTS, HR_ACCESS_KEY, LEAVE_KEY, NES_LEAVE_NOTE, canAccessHr, checklistTemplatesSchema, leaveSettingsSchema,
} from "@/lib/hr";
import { getChecklists, getHrAccess, getLeaveSettings, putSetting } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

/** Any admin: whether they have HR access. Owners also get the settings to edit. */
export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const access = await getHrAccess(auth.companyId);
  const canAccess = canAccessHr({ id: auth.userId, role: auth.role }, access);
  const isOwner = auth.role === "OWNER";
  if (!canAccess) return NextResponse.json({ canAccess, isOwner });
  const [leave, checklists, phones, admins] = await Promise.all([
    getLeaveSettings(auth.companyId),
    getChecklists(auth.companyId),
    prisma.setting.findUnique({ where: { companyId_key: { companyId: auth.companyId, key: "hr_reminder_phones" } } }),
    isOwner ? prisma.adminUser.findMany({ where: { companyId: auth.companyId, disabledAt: null }, select: { id: true, name: true, email: true, role: true }, orderBy: { name: "asc" } }) : Promise.resolve([]),
  ]);
  return NextResponse.json({
    canAccess, isOwner, leave, checklists, defaultChecklists: DEFAULT_CHECKLISTS, nesNote: NES_LEAVE_NOTE,
    reminderPhones: phones?.value ?? "",
    ...(isOwner ? { access, admins } : {}),
  });
}

const putSchema = z.object({
  access: z.object({ restricted: z.boolean(), adminIds: z.array(z.string()).max(500) }).optional(),
  leave: leaveSettingsSchema.optional(),
  checklists: checklistTemplatesSchema.optional(),
  reminderPhones: z.string().trim().max(500).regex(/^[+\d\s,()-]*$/, "Phone numbers only, separated by commas").optional(),
}).strict();

/** Owners only. */
export async function PUT(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (auth.role !== "OWNER") return jsonError("Only an owner can change HR settings.", 403);
  const parsed = putSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const changed: string[] = [];
  if (d.access) {
    const ids = Array.from(new Set(d.access.adminIds));
    const valid = await prisma.adminUser.count({ where: { id: { in: ids }, companyId: auth.companyId } });
    if (valid !== ids.length) return jsonError("Choose admins from your company", 400);
    await putSetting(auth.companyId, HR_ACCESS_KEY, JSON.stringify({ restricted: d.access.restricted, adminIds: ids }));
    changed.push("access");
  }
  if (d.leave) { await putSetting(auth.companyId, LEAVE_KEY, JSON.stringify(d.leave)); changed.push("leave"); }
  if (d.checklists) { await putSetting(auth.companyId, CHECKLIST_KEY, JSON.stringify(d.checklists)); changed.push("checklists"); }
  if (d.reminderPhones !== undefined) { await putSetting(auth.companyId, "hr_reminder_phones", d.reminderPhones); changed.push("reminderPhones"); }
  if (changed.length) {
    await auditAdmin(auth, "hr.settings_updated", {
      targetType: "SETTINGS",
      summary: `Changed HR settings: ${changed.join(", ")}${d.access ? (d.access.restricted ? ` (HR restricted to owners and ${d.access.adminIds.length} selected admin${d.access.adminIds.length === 1 ? "" : "s"})` : " (HR open to owners and managers)") : ""}`,
      meta: { changed, access: d.access ?? undefined, leave: d.leave ?? undefined },
    });
  }
  return NextResponse.json({ ok: true, changed });
}
