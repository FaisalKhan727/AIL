import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { parseJson, withParticipant } from "@/lib/messaging/http";
import { accessConversation, conversationDetail, MessagingError } from "@/lib/messaging/server";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  return withParticipant(async (p) => NextResponse.json(await conversationDetail(p, params.id)));
}

const patchSchema = z.object({
  // Mute notifications until this time; null unmutes.
  mutedUntil: z.string().datetime({ offset: true }).nullable().optional(),
  title: z.string().trim().min(1).max(80).optional(),
  // Leave a group (direct, site and announcement memberships can't be left).
  leave: z.literal(true).optional(),
});

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  return withParticipant(async (p) => {
    const parsed = await parseJson(req, patchSchema);
    if (!parsed.ok) return parsed.res;
    const { conv, member } = await accessConversation(p, params.id);
    const d = parsed.data;
    if (d.title !== undefined) {
      if (p.type !== "ADMIN" || conv.kind === "DIRECT") throw new MessagingError("Only the office can rename group and channel conversations.", 403);
      await prisma.conversation.update({ where: { id: conv.id }, data: { title: d.title } });
    }
    if (d.leave) {
      if (conv.kind !== "GROUP") throw new MessagingError("You can only leave group conversations.");
      await prisma.conversationMember.update({ where: { id: member.id }, data: { leftAt: new Date() } });
      return NextResponse.json({ ok: true, left: true });
    }
    if (d.mutedUntil !== undefined) {
      await prisma.conversationMember.update({ where: { id: member.id }, data: { mutedUntil: d.mutedUntil ? new Date(d.mutedUntil) : null } });
    }
    return NextResponse.json(await conversationDetail(p, conv.id));
  });
}
