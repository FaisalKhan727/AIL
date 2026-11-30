import { NextResponse } from "next/server";
import { withParticipant } from "@/lib/messaging/http";
import { ackStatus } from "@/lib/messaging/server";

export const dynamic = "force-dynamic";

// Admins: who has and hasn't acknowledged an announcement (not yet acknowledged first).
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  return withParticipant(async (p) => NextResponse.json(await ackStatus(p, params.id)));
}
