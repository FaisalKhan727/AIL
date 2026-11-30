import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { parseJson, withParticipant } from "@/lib/messaging/http";
import { messageForCaller, MessagingError, reserialise } from "@/lib/messaging/server";
import { MAX_BODY, canDelete, canEdit, cleanBody } from "@/lib/messaging/rules";

const editSchema = z.object({ body: z.string().max(MAX_BODY + 200) });

// Edit your own message within 15 minutes of sending it.
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  return withParticipant(async (p) => {
    const parsed = await parseJson(req, editSchema);
    if (!parsed.ok) return parsed.res;
    const body = cleanBody(parsed.data.body);
    if (!body) throw new MessagingError("A message can't be empty. Delete it instead.");
    if (body.length > MAX_BODY) throw new MessagingError(`Messages can be up to ${MAX_BODY} characters.`);
    const { m } = await messageForCaller(p, params.id);
    if (!canEdit(m, p.key)) throw new MessagingError(m.senderKey === p.key ? "Messages can only be edited for 15 minutes after sending." : "You can only edit your own messages.", 403);
    if (body !== m.body) await prisma.message.update({ where: { id: m.id }, data: { body, editedAt: new Date() } });
    return NextResponse.json({ message: await reserialise(p, m.id) });
  });
}

// Delete a message: your own, or (admins) any message in the company's conversations. Shown as "Message deleted".
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  return withParticipant(async (p) => {
    const { m } = await messageForCaller(p, params.id);
    if (m.deletedAt) return NextResponse.json({ message: await reserialise(p, m.id) });
    if (!canDelete(m, p)) throw new MessagingError("You can only delete your own messages.", 403);
    await prisma.$transaction([
      prisma.message.update({ where: { id: m.id }, data: { deletedAt: new Date() } }),
      prisma.messageAttachment.deleteMany({ where: { messageId: m.id } }),
    ]);
    return NextResponse.json({ message: await reserialise(p, m.id) });
  });
}
