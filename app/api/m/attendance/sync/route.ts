import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireGuard } from "@/lib/api";
import { performAttendance } from "@/lib/server/attendance";
import { ATTENDANCE_OPS, OFFLINE_MAX_OPS, planSync, type AttendanceOp } from "@/lib/attendance/rules";
import { log } from "@/lib/log";

const coord = z.number().finite().nullish();
const opSchema = z.object({
  id: z.string().trim().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/),
  op: z.enum(ATTENDANCE_OPS as [AttendanceOp, ...AttendanceOp[]]),
  shiftId: z.string().min(1).max(64),
  at: z.string().datetime({ offset: true }),
  lat: coord,
  lng: coord,
  accuracy: z.number().finite().nonnegative().max(100_000).nullish(),
});
const schema = z.union([
  z.array(opSchema).min(1).max(OFFLINE_MAX_OPS),
  z.object({ ops: z.array(opSchema).min(1).max(OFFLINE_MAX_OPS) }).transform((v) => v.ops),
]);

/** retry: a server problem; the phone keeps the op and tries again later. */
export type SyncStatus = "applied" | "duplicate" | "rejected" | "retry";

/**
 * Clock-ins, clock-outs and breaks saved on the phone while it was offline,
 * applied in the order they happened. Each op carries a client-generated id;
 * an id that was already applied is reported as a duplicate, not repeated.
 */
export async function POST(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("The saved actions on this phone couldn't be read. Ask the office to enter your times.", 400);

  const now = new Date();
  const plan = planSync(parsed.data, now);
  const results: { id: string; status: SyncStatus; message?: string }[] = [
    ...plan.rejected.map((r) => ({ id: r.id, status: "rejected" as const, message: r.message })),
    ...plan.duplicates.map((id) => ({ id, status: "duplicate" as const })),
  ];
  for (const { op, at } of plan.apply) {
    try {
      const r = await performAttendance({
        companyId: auth.companyId, guardId: auth.guardId, shiftId: op.shiftId,
        op: op.op, at, method: "GPS", lat: op.lat, lng: op.lng, accuracy: op.accuracy,
        offline: true, opId: op.id,
      });
      results.push(r.ok ? { id: op.id, status: r.duplicate ? "duplicate" : "applied" } : { id: op.id, status: "rejected", message: r.message });
    } catch (e) {
      log.error("attendance-sync", { err: e });
      results.push({ id: op.id, status: "retry", message: "This couldn't be saved just now. The app will try again." });
    }
  }
  return NextResponse.json({ results });
}
