import { NextResponse } from "next/server";
import { jsonError, requireGuard } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";
import { syncSchema } from "@/lib/patrol/scan-schema";
import { recordScan, scanInput } from "@/lib/server/patrol-scan";
import { log } from "@/lib/log";

/**
 * Checkpoint scans saved on the phone while it had no signal, applied in the
 * order they happened (by phone time). Each carries the op id it was saved
 * with: one already applied is reported as a duplicate, not recorded twice.
 * Refusals (not on the route, job closed…) are final; "retry" means a server
 * problem and the phone keeps the scan.
 */
export async function POST(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const parsed = syncSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("The saved scans on this phone couldn't be read. Tell the office which checkpoints you scanned.", 400);
  const scans = [...parsed.data].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
  const results: { id: string; status: "applied" | "duplicate" | "rejected" | "retry"; message?: string; flags?: string[]; checkpoint?: string }[] = [];
  for (const s of scans) {
    try {
      const r = await recordScan(scanInput(auth, s, { offline: true }));
      results.push(r.ok ? { id: s.opId, status: r.duplicate ? "duplicate" : "applied", flags: r.flags, checkpoint: r.checkpoint.name } : { id: s.opId, status: "rejected", message: r.message, checkpoint: r.checkpoint?.name });
    } catch (e) {
      log.error("patrol-sync", { err: e });
      results.push({ id: s.opId, status: "retry", message: "This couldn't be saved just now. The app will try again." });
    }
  }
  return NextResponse.json({ results });
}
