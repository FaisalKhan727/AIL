import { NextResponse } from "next/server";
import { withParticipant } from "@/lib/messaging/http";
import { totalUnread } from "@/lib/messaging/server";

export const dynamic = "force-dynamic";

// Total unread messages, for the navigation badge.
export async function GET() {
  return withParticipant(async (p) => NextResponse.json({ unread: await totalUnread(p) }));
}
