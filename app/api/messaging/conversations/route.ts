import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJson, participantSchema, withParticipant } from "@/lib/messaging/http";
import { requireFeature } from "@/lib/server/subscription";
import { createConversation, listConversations } from "@/lib/messaging/server";

export const dynamic = "force-dynamic";

// The caller's conversations, most recent first, with unread counts and the last message.
export async function GET() {
  return withParticipant(async (p) => {
    const conversations = await listConversations(p);
    return NextResponse.json({ conversations, unread: conversations.reduce((n, c) => n + c.unread, 0) });
  });
}

const createSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("DIRECT"), with: participantSchema }),
  z.object({ kind: z.literal("GROUP"), title: z.string().trim().min(1, "Name the group").max(80), members: z.array(participantSchema).min(1).max(200) }),
  z.object({ kind: z.literal("SITE"), siteId: z.string().min(1).max(64) }),
  z.object({ kind: z.literal("ANNOUNCEMENT"), title: z.string().trim().max(80).optional(), siteId: z.string().min(1).max(64).nullish() }),
]);

// Start a conversation. Direct and site conversations are reused if they already exist (200 instead of 201).
export async function POST(req: Request) {
  return withParticipant(async (p) => {
    const gated = await requireFeature(p.companyId, "messaging");
    if (gated) return gated;
    const parsed = await parseJson(req, createSchema);
    if (!parsed.ok) return parsed.res;
    const r = await createConversation(p, parsed.data);
    return NextResponse.json(r, { status: r.created ? 201 : 200 });
  });
}
