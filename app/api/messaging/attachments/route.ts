import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { hit } from "@/lib/rate-limit";
import { withParticipant } from "@/lib/messaging/http";
import { ATTACHMENT_MAX_BYTES, checkAttachment, safeFileName } from "@/lib/messaging/attachments";

const jsonSchema = z.object({
  name: z.string().max(200).optional(),
  dataUrl: z.string().max(Math.ceil(ATTACHMENT_MAX_BYTES * 1.37) + 100, "Files can be up to 5 MB."),
});

/**
 * Upload a photo or PDF to attach to a message: multipart/form-data with a
 * `file` field, or JSON { name, dataUrl }. Returns its id; pass it in
 * attachmentIds when sending. Uploads not sent within a day are removed.
 */
export async function POST(req: Request) {
  return withParticipant(async (p) => {
    const limit = await hit(`msg-upload:${p.key}`, 30, 600_000);
    if (!limit.ok) return NextResponse.json({ error: "Too many uploads. Wait a few minutes." }, { status: 429, headers: { "retry-after": String(limit.retryAfter) } });
    const length = Number(req.headers.get("content-length") || 0);
    if (length > ATTACHMENT_MAX_BYTES * 1.4 + 10_000) return NextResponse.json({ error: "Files can be up to 5 MB." }, { status: 413 });

    let name: string | undefined;
    let bytes: Buffer;
    const type = req.headers.get("content-type") || "";
    if (type.startsWith("multipart/form-data")) {
      const form = await req.formData().catch(() => null);
      const file = form?.get("file");
      if (!file || typeof file === "string") return NextResponse.json({ error: "Send the file in a field called file." }, { status: 400 });
      if (file.size > ATTACHMENT_MAX_BYTES) return NextResponse.json({ error: "Files can be up to 5 MB." }, { status: 413 });
      name = file.name;
      bytes = Buffer.from(await file.arrayBuffer());
    } else {
      const parsed = jsonSchema.safeParse(await req.json().catch(() => null));
      if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || "Send a file." }, { status: 400 });
      const m = /^data:[\w/+.-]*;base64,([A-Za-z0-9+/=]+)$/.exec(parsed.data.dataUrl);
      if (!m) return NextResponse.json({ error: "dataUrl must be a base64 data: URL." }, { status: 400 });
      name = parsed.data.name;
      bytes = Buffer.from(m[1], "base64");
    }
    const check = checkAttachment(bytes);
    if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400 });

    await prisma.messageAttachment.deleteMany({ where: { companyId: p.companyId, messageId: null, createdAt: { lt: new Date(Date.now() - 86_400_000) } } });
    const row = await prisma.messageAttachment.create({
      data: { companyId: p.companyId, uploaderKey: p.key, name: safeFileName(name, check.mime), mime: check.mime, size: bytes.length, data: bytes },
      select: { id: true, name: true, mime: true, size: true },
    });
    return NextResponse.json({ ...row, url: `/api/messaging/attachments/${row.id}` }, { status: 201 });
  });
}
