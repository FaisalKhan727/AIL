import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api";
import { fieldGuard, opIdSchemaRe } from "@/lib/server/field-ops/common";
import { raisePanic } from "@/lib/server/field-ops/safety";
import { log } from "@/lib/log";

const schema = z.object({
  clientOpId: z.string().regex(opIdSchemaRe).nullish(),
  at: z.string().datetime({ offset: true }).nullish(),
  lat: z.number().finite().min(-90).max(90).nullish(),
  lng: z.number().finite().min(-180).max(180).nullish(),
  accuracy: z.number().finite().nonnegative().max(100_000).nullish(),
  note: z.string().trim().max(500).nullish().transform((v) => v || null),
});

/**
 * Panic (duress) alert. Alerts the company's safety contacts and console users
 * straight away, records an incident at the guard's current location and
 * stays open until a manager acknowledges it. The phone retries until this
 * answers; repeats with the same op id (or within 15 minutes) join one alert.
 */
export async function POST(req: Request) {
  const g = await fieldGuard("security");
  if ("error" in g) return g.error;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  // Never refuse a panic over a malformed extra: fall back to a bare alert.
  const d = parsed.success ? parsed.data : { clientOpId: null, at: null, lat: null, lng: null, accuracy: null, note: null };
  try {
    const r = await raisePanic(g, { opId: d.clientOpId, at: d.at ? new Date(d.at) : null, lat: d.lat, lng: d.lng, accuracy: d.accuracy, note: d.note });
    return NextResponse.json(r, { status: r.duplicate || r.merged ? 200 : 201 });
  } catch (err) {
    log.error("safety.panic_failed", { err });
    return jsonError("The alert didn't reach the office. The app will keep trying. Call your manager or 000 if you're in danger.", 503);
  }
}
