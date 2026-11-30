import { NextResponse } from "next/server";
import { requireClient } from "@/lib/api";
import { clientAccount, mfaAction, mfaStatus } from "@/lib/server/mfa-routes";

// A client portal user's optional two-step sign-in.
export async function GET() {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  const u = await clientAccount(auth.userId);
  if (!u) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return mfaStatus(u, { requiredByCompany: false, email: u.email });
}

export async function POST(req: Request) {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  const u = await clientAccount(auth.userId);
  if (!u) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return mfaAction(u, req);
}
