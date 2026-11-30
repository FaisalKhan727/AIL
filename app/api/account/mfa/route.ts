import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSignedInAdmin } from "@/lib/api";
import { adminAccount, mfaAction, mfaStatus } from "@/lib/server/mfa-routes";

// The signed-in admin's own two-step sign-in. Not gated by the company's
// require_mfa policy: this is where a blocked admin enrols.
export async function GET() {
  const auth = await requireSignedInAdmin();
  if ("error" in auth) return auth.error;
  const u = await adminAccount(auth.userId);
  if (!u) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const policy = await prisma.setting.findUnique({ where: { companyId_key: { companyId: auth.companyId, key: "require_mfa" } } });
  return mfaStatus(u, { requiredByCompany: policy?.value === "true", email: u.email });
}

export async function POST(req: Request) {
  const auth = await requireSignedInAdmin();
  if ("error" in auth) return auth.error;
  const u = await adminAccount(auth.userId);
  if (!u) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return mfaAction(u, req);
}
