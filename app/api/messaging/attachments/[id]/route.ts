import { prisma } from "@/lib/prisma";
import { withParticipant } from "@/lib/messaging/http";
import { accessConversation, MessagingError } from "@/lib/messaging/server";

export const dynamic = "force-dynamic";

// The file, for members of the conversation it was sent in (or its uploader, before sending).
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  return withParticipant(async (p) => {
    const a = await prisma.messageAttachment.findFirst({
      where: { id: params.id, companyId: p.companyId },
      include: { message: { select: { conversationId: true, deletedAt: true } } },
    });
    if (!a) throw new MessagingError("Not found.", 404);
    if (a.message) {
      if (a.message.deletedAt) throw new MessagingError("Not found.", 404);
      await accessConversation(p, a.message.conversationId);
    } else if (a.uploaderKey !== p.key) {
      throw new MessagingError("Not found.", 404);
    }
    const inline = a.mime.startsWith("image/");
    return new Response(new Uint8Array(a.data), {
      headers: {
        "content-type": a.mime,
        "content-length": String(a.size),
        "content-disposition": `${inline ? "inline" : "attachment"}; filename="${a.name.replace(/[^\x20-\x7E]/g, "_")}"`,
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      },
    });
  });
}
