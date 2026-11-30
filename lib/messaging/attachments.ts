// Message attachments: photos and PDFs. The type is decided by the file's
// first bytes (magic numbers), never by the name or the type the client
// claims, so a renamed HTML or script file can't be served from our origin.

export const ATTACHMENT_MAX_BYTES = 5_000_000;
export const ATTACHMENT_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"] as const;

export function sniffMime(buf: Uint8Array): (typeof ATTACHMENT_TYPES)[number] | null {
  const b = (i: number) => buf[i];
  const ascii = (start: number, s: string) => s.split("").every((c, i) => buf[start + i] === c.charCodeAt(0));
  if (buf.length < 8) return null;
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return "image/jpeg";
  if (b(0) === 0x89 && ascii(1, "PNG") && b(4) === 0x0d && b(5) === 0x0a && b(6) === 0x1a && b(7) === 0x0a) return "image/png";
  if (buf.length >= 12 && ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "image/gif";
  if (ascii(0, "%PDF-")) return "application/pdf";
  return null;
}

/** A safe display/download name: no paths, no control or quote characters. */
export function safeFileName(name: string | null | undefined, mime: string): string {
  const base = (name || "").split(/[\\/]/).pop() || "";
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001F\u007F"<>|*?:]/g, "").trim().slice(0, 120);
  if (clean) return clean;
  const ext = mime === "application/pdf" ? "pdf" : mime.split("/")[1];
  return `attachment.${ext}`;
}

export type AttachmentCheck = { ok: true; mime: string } | { ok: false; error: string };

export function checkAttachment(buf: Uint8Array): AttachmentCheck {
  if (buf.length === 0) return { ok: false, error: "The file is empty." };
  if (buf.length > ATTACHMENT_MAX_BYTES) return { ok: false, error: `Files can be up to ${ATTACHMENT_MAX_BYTES / 1_000_000} MB.` };
  const mime = sniffMime(buf);
  if (!mime) return { ok: false, error: "Only photos (JPEG, PNG, WebP, GIF) and PDFs can be attached." };
  return { ok: true, mime };
}
