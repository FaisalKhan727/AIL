import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api";
import { fieldGuard, guardSites } from "@/lib/server/field-ops/common";
import { formsFor, submitForm, submissionSchema } from "@/lib/server/field-ops/forms";

// Forms the guard can fill in at their current locations. Cached by the staff
// app's service worker, so they open offline.
export async function GET() {
  const g = await fieldGuard("customForms");
  if ("error" in g) return g.error;
  const sites = await guardSites(g.companyId, g.guardId, g.isSupervisor);
  return NextResponse.json({ sites: sites.map((s) => ({ id: s.id, name: s.name, onShift: s.onShift })), forms: await formsFor(g.companyId, sites.map((s) => s.id)) });
}

/** Submit a form, live or replayed from the phone's offline queue (op id makes it safe to repeat). */
export async function POST(req: Request) {
  const g = await fieldGuard("customForms");
  if ("error" in g) return g.error;
  const body = await req.json().catch(() => null);
  const parsed = submissionSchema.safeParse(body);
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "This form couldn't be read.", 400);
  // A replay can arrive after the shift: check the locations as they were when it was filled in.
  const sites = await guardSites(g.companyId, g.guardId, g.isSupervisor, parsed.data.submittedAt ? new Date(parsed.data.submittedAt) : new Date());
  const r = await submitForm(g.companyId, { kind: "guard", id: g.guardId, name: g.name, offline: body?.offline === true }, parsed.data, sites.map((s) => s.id));
  if (!r.ok) return jsonError(r.message, r.status);
  return NextResponse.json(r, { status: r.duplicate ? 200 : 201 });
}
