import { NextResponse } from "next/server";
import { z } from "zod";
import { withParticipant } from "@/lib/messaging/http";
import { markRead } from "@/lib/messaging/server";

const schema = z.object({ seq: z.number().int().nonnegative().nullish() });

// Mark the conversation read up to `seq` (default: everything). The marker never moves backwards.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  return withParticipant(async (p) => {
    const text = await req.text();
    let raw: unknown = {};
    try {
      raw = text ? JSON.parse(text) : {};
    } catch {
      raw = null;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return NextResponse.json({ error: "seq must be a message sequence number" }, { status: 400 });
    return NextResponse.json(await markRead(p, params.id, parsed.data.seq));
  });
}
