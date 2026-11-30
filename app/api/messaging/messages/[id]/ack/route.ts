import { NextResponse } from "next/server";
import { withParticipant } from "@/lib/messaging/http";
import { acknowledge } from "@/lib/messaging/server";

// Staff: acknowledge an announcement that asks for it. Repeating it is harmless.
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  return withParticipant(async (p) => NextResponse.json(await acknowledge(p, params.id)));
}
