import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { jsonError } from "@/lib/api";
import { clientIp, hit } from "@/lib/rate-limit";
import { emailConfigured } from "@/lib/email";
import { isBot, signupSchema } from "@/lib/signup";
import { createSignup, emailTaken } from "@/lib/server/signup";

const HOUR = 3_600_000;

// Self-serve sign-up (public). Creates the company, its owner (unverified),
// default settings and a 14-day trial, then emails a verification link.
export async function POST(req: Request) {
  const ip = clientIp(headers());
  // 20 attempts and 5 new companies per IP address per hour.
  const tooMany = (retryAfter: number) => NextResponse.json({ error: "Too many sign-ups from your network. Try again later." }, { status: 429, headers: { "retry-after": String(retryAfter) } });
  const attempts = await hit(`signup:ip:${ip}`, 20, HOUR);
  if (!attempts.ok) return tooMany(attempts.retryAfter);
  const raw = await req.json().catch(() => null);
  // Bots that fill the hidden field get the normal answer and nothing is created.
  if (isBot(raw)) return NextResponse.json({ ok: true, emailConfigured: emailConfigured() }, { status: 201 });
  const parsed = signupSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return jsonError(issue?.message || "validation", 400, { field: issue?.path[0] });
  }
  if (await emailTaken(parsed.data.email)) {
    return jsonError("That email already has a Vigilo sign-in. Sign in instead, or use a different email.", 409, { field: "email" });
  }
  const creations = await hit(`signup-create:ip:${ip}`, 5, HOUR);
  if (!creations.ok) return tooMany(creations.retryAfter);
  try {
    const r = await createSignup(parsed.data);
    const dev = process.env.NODE_ENV !== "production" && !emailConfigured();
    return NextResponse.json({ ok: true, emailConfigured: emailConfigured(), ...(dev ? { devLink: r.link } : {}) }, { status: 201 });
  } catch (e) {
    if (e instanceof Error && e.message.includes("Unique")) return jsonError("That email already has a Vigilo sign-in.", 409, { field: "email" });
    console.error("[signup]", e);
    return jsonError("Sign-up didn't work. Try again in a minute.", 500);
  }
}
