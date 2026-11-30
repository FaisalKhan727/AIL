import { NextResponse } from "next/server";
import { z } from "zod";
import { hit } from "@/lib/rate-limit";
import { parseJson, withParticipant } from "@/lib/messaging/http";
import { requireFeature } from "@/lib/server/subscription";
import { listMessages, sendMessage } from "@/lib/messaging/server";
import { CLIENT_ID_RE, MAX_ATTACHMENTS, MAX_BODY, SEND_LIMIT_PER_MIN, cleanBody, parseCursor } from "@/lib/messaging/rules";

export const dynamic = "force-dynamic";

// A page of messages, oldest first: ?before=<seq> for history, ?after=<seq> for new ones, ?limit (1-100, default 50),
// ?changedSince=<ISO time> to also get messages edited or deleted since then.
export async function GET(req: Request, { params }: { params: { id: string } }) {
  return withParticipant(async (p) => {
    const url = new URL(req.url);
    const since = url.searchParams.get("changedSince");
    const changedSince = since && !Number.isNaN(Date.parse(since)) ? new Date(since) : null;
    const limit = Number(url.searchParams.get("limit") || 50);
    const page = await listMessages(p, params.id, {
      before: parseCursor(url.searchParams.get("before")),
      after: parseCursor(url.searchParams.get("after")),
      limit: Number.isFinite(limit) ? limit : 50,
      changedSince,
    });
    return NextResponse.json(page);
  });
}

const sendSchema = z.object({
  clientId: z.string().regex(CLIENT_ID_RE, "clientId must be 8-64 letters, digits, - or _ (e.g. a UUID)"),
  body: z.string().max(MAX_BODY + 200).default(""),
  replyToId: z.string().min(1).max(64).nullish(),
  attachmentIds: z.array(z.string().min(1).max(64)).max(MAX_ATTACHMENTS).optional(),
  requiresAck: z.boolean().optional(),
});

// Send a message. Idempotent on clientId: resending returns the original (200, duplicate: true) instead of a second copy.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  return withParticipant(async (p) => {
    const gated = await requireFeature(p.companyId, "messaging");
    if (gated) return gated;
    const parsed = await parseJson(req, sendSchema);
    if (!parsed.ok) return parsed.res;
    const body = cleanBody(parsed.data.body);
    if (body.length > MAX_BODY) return NextResponse.json({ error: `Messages can be up to ${MAX_BODY} characters.` }, { status: 400 });
    const limit = await hit(`msg-send:${p.key}`, SEND_LIMIT_PER_MIN, 60_000);
    if (!limit.ok) {
      return NextResponse.json({ error: "You're sending messages too quickly. Wait a moment." }, { status: 429, headers: { "retry-after": String(limit.retryAfter) } });
    }
    const r = await sendMessage(p, params.id, { ...parsed.data, body });
    return NextResponse.json(r, { status: r.duplicate ? 200 : 201 });
  });
}
