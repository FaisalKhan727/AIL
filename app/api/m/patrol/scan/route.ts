import { NextResponse } from "next/server";
import { jsonError, requireGuard } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";
import { scanBodySchema } from "@/lib/patrol/scan-schema";
import { recordScan, scanInput } from "@/lib/server/patrol-scan";
import { hit } from "@/lib/rate-limit";

/**
 * Scan a checkpoint: a QR label (a phone camera opening /c/<token> lands
 * here through /m/scan), an NFC tag, or a GPS / manual check-in. Without a
 * jobId the scan goes to the guard's patrol under way that has the
 * checkpoint on its route.
 */
export async function POST(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  // Token guessing is pointless (144 bits) but cheap to stop.
  const rl = await hit(`patrol-scan:${auth.guardId}`, 120, 60_000);
  if (!rl.ok) return jsonError("Too many scans. Wait a minute and try again.", 429);
  const parsed = scanBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const r = await recordScan(scanInput(auth, parsed.data));
  if (!r.ok) return jsonError(r.message, r.status, { code: r.code, checkpoint: r.checkpoint, jobId: r.jobId });
  return NextResponse.json({ ok: true, duplicate: r.duplicate, jobId: r.jobId, scanId: r.scanId, checkpoint: r.checkpoint, flags: r.flags, at: r.at });
}
