import { NextResponse } from "next/server";
import { withParticipant } from "@/lib/messaging/http";
import { contacts } from "@/lib/messaging/server";

export const dynamic = "force-dynamic";

// Who the caller can start a conversation with (and, for admins, the sites that can have channels).
export async function GET() {
  return withParticipant(async (p) => NextResponse.json(await contacts(p)));
}
