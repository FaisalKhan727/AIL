import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { SECTIONS_KEY, SECTION_KEYS, clientSectionsKey, effectiveSections, parseSections, type PortalSection } from "@/lib/client-timesheets";

/** The client portal sections one client sees: their own list, or the company's (Settings → Client portal). */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const client = await prisma.client.findFirst({ where: { id: params.id, companyId: auth.companyId }, select: { id: true } });
  if (!client) return jsonError("not found", 404);
  const rows = await prisma.setting.findMany({ where: { companyId: auth.companyId, key: { in: [SECTIONS_KEY, clientSectionsKey(client.id)] } } });
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return NextResponse.json({
    override: parseSections(v[clientSectionsKey(client.id)]),
    company: effectiveSections(v[SECTIONS_KEY]),
    effective: effectiveSections(v[SECTIONS_KEY], v[clientSectionsKey(client.id)]),
  });
}

const schema = z.object({ sections: z.array(z.enum(SECTION_KEYS as [PortalSection, ...PortalSection[]])).max(SECTION_KEYS.length).nullable() });

/** Set this client's own list of sections (null goes back to the company's). Owner only, like the company setting. */
export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (auth.role !== "OWNER") return jsonError("Only an owner can change what clients see in the client portal.", 403);
  const client = await prisma.client.findFirst({ where: { id: params.id, companyId: auth.companyId }, select: { id: true, name: true } });
  if (!client) return jsonError("not found", 404);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose the sections to show.", 400);
  const key = clientSectionsKey(client.id);
  if (parsed.data.sections === null) {
    await prisma.setting.deleteMany({ where: { companyId: auth.companyId, key } });
  } else {
    const value = JSON.stringify(SECTION_KEYS.filter((k) => parsed.data.sections!.includes(k)));
    await prisma.setting.upsert({ where: { companyId_key: { companyId: auth.companyId, key } }, update: { value }, create: { companyId: auth.companyId, key, value } });
  }
  await auditAdmin(auth, "settings.updated", { targetType: "CLIENT", targetId: client.id, summary: parsed.data.sections === null ? `${client.name} uses the company's client portal sections` : `Client portal sections for ${client.name}: ${parsed.data.sections.join(", ") || "none"}`, meta: { keys: [key] } });
  return NextResponse.json({ ok: true });
}
