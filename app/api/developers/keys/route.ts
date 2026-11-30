import { NextResponse } from "next/server";
import { requireFeature } from "@/lib/server/subscription";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireOwner } from "@/lib/api";
import { generateKey, isScope, SCOPES } from "@/lib/platform/api-keys";
import { auditAdmin } from "@/lib/server/audit";

const MAX_KEYS = 25;

export async function GET() {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const keys = await prisma.apiKey.findMany({
    where: { companyId: auth.companyId },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, prefix: true, scopes: true, createdByName: true, createdAt: true, lastUsedAt: true, revokedAt: true, expiresAt: true },
  });
  return NextResponse.json({ keys, scopes: SCOPES });
}

const schema = z.object({
  name: z.string().trim().min(1, "Name the key after what uses it").max(80),
  scopes: z.array(z.string()).min(1, "Choose at least one permission"),
  expiresInDays: z.number().int().min(1).max(3650).nullish(),
});

// The full key is in this response only; afterwards just its prefix is shown.
export async function POST(req: Request) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const gated = await requireFeature(auth.companyId, "publicApi");
  if (gated) return gated;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const bad = parsed.data.scopes.filter((s) => !isScope(s));
  if (bad.length) return jsonError(`Unknown permission: ${bad.join(", ")}`, 400);
  if ((await prisma.apiKey.count({ where: { companyId: auth.companyId, revokedAt: null } })) >= MAX_KEYS) return jsonError(`Up to ${MAX_KEYS} active keys. Revoke one you no longer use.`, 400);
  const { key, prefix, hash } = generateKey();
  const row = await prisma.apiKey.create({
    data: {
      companyId: auth.companyId, name: parsed.data.name, prefix, hash, scopes: Array.from(new Set(parsed.data.scopes)),
      createdBy: auth.userId, createdByName: auth.session.user.name ?? null,
      expiresAt: parsed.data.expiresInDays ? new Date(Date.now() + parsed.data.expiresInDays * 86_400_000) : null,
    },
    select: { id: true, name: true, prefix: true, scopes: true, createdAt: true, expiresAt: true },
  });
  await auditAdmin(auth, "api_key.created", { targetType: "API_KEY", targetId: row.id, summary: `Created API key ${row.name} (vg_live_${prefix})`, meta: { scopes: row.scopes, expiresAt: row.expiresAt } });
  return NextResponse.json({ ...row, key }, { status: 201 });
}
