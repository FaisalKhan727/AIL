import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api";
import { requireFeature } from "@/lib/server/subscription";
import { requireSupervisor, submissionSchema, submitInspection, supervisorContext } from "@/lib/server/inspections";

// Supervisors only: the locations, checklists and on-duty staff for the
// inspection screen. Cached by the staff app's service worker for offline use.
export async function GET() {
  const auth = await requireSupervisor();
  if ("error" in auth) return auth.error;
  return NextResponse.json(await supervisorContext(auth.companyId, auth.guardId));
}

/**
 * Submit an inspection, live or replayed from the phone's offline queue.
 * The client op id makes a replay safe: a second copy returns the first.
 */
export async function POST(req: Request) {
  const auth = await requireSupervisor();
  if ("error" in auth) return auth.error;
  const gated = await requireFeature(auth.companyId, "inspections");
  if (gated) return gated;
  const parsed = submissionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "This inspection couldn't be read.", 400);
  const r = await submitInspection(auth.companyId, { kind: "guard", guardId: auth.guardId, name: auth.name }, parsed.data);
  if (!r.ok) return jsonError(r.message, r.status);
  return NextResponse.json(r, { status: r.duplicate ? 200 : 201 });
}
