import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { ACK_STEPS, ONBOARDING_ACK_KEY, ONBOARDING_DISMISSED_KEY, welcomeSteps } from "@/lib/server/onboarding";

// The guided setup checklist for new companies (/welcome and its banner).
export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  return NextResponse.json({ ...(await welcomeSteps(auth.companyId)), canEdit: auth.role === "OWNER" });
}

const schema = z.union([
  z.object({ ack: z.enum(ACK_STEPS), done: z.boolean() }),
  z.object({ dismissed: z.boolean() }),
]);

/** Tick off a review step, or hide / show the banner. */
export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("validation", 400);
  const companyId = auth.companyId;
  const put = (key: string, value: string) => prisma.setting.upsert({ where: { companyId_key: { companyId, key } }, update: { value }, create: { companyId, key, value } });
  if ("dismissed" in parsed.data) {
    await put(ONBOARDING_DISMISSED_KEY, String(parsed.data.dismissed));
  } else {
    const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: ONBOARDING_ACK_KEY } } });
    let list: string[] = [];
    try { list = JSON.parse(row?.value || "[]"); } catch { /* reset */ }
    const set = new Set(list.filter((k) => (ACK_STEPS as readonly string[]).includes(k)));
    if (parsed.data.done) set.add(parsed.data.ack);
    else set.delete(parsed.data.ack);
    await put(ONBOARDING_ACK_KEY, JSON.stringify([...set]));
  }
  return NextResponse.json(await welcomeSteps(companyId));
}
