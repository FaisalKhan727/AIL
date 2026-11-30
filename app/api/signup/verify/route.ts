import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { clientIp, hit } from "@/lib/rate-limit";
import { sendVerification, verifyEmail } from "@/lib/server/signup";

const HOUR = 3_600_000;

// POST { token }: confirm an email address from the link.
// POST { resend: email }: send a fresh link (same answer whether or not the email exists).
const schema = z.union([
  z.object({ token: z.string().min(1).max(200) }),
  z.object({ resend: z.string().trim().toLowerCase().email().max(200) }),
]);

export async function POST(req: Request) {
  const ip = clientIp(headers());
  if (!(await hit(`signup-verify:ip:${ip}`, 30, HOUR)).ok) return jsonError("Too many attempts. Try again later.", 429);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("validation", 400);
  if ("token" in parsed.data) {
    const r = await verifyEmail(parsed.data.token);
    if (!r.ok) {
      const msg = r.reason === "expired" ? "That link has expired. Send yourself a new one below." : "That link isn't valid any more. Send yourself a new one below.";
      return jsonError(msg, 400, { reason: r.reason });
    }
    return NextResponse.json({ ok: true, email: r.email });
  }
  const email = parsed.data.resend;
  if ((await hit(`signup-resend:${email}`, 3, HOUR)).ok) {
    const admin = await prisma.adminUser.findUnique({ where: { email }, select: { id: true, emailVerifiedAt: true } });
    if (admin && !admin.emailVerifiedAt) await sendVerification(admin.id);
  }
  return NextResponse.json({ ok: true });
}
