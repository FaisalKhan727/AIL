import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api";
import { fieldGuard, opIdSchemaRe } from "@/lib/server/field-ops/common";
import { welfareCheckIn } from "@/lib/server/field-ops/safety";

const schema = z.object({
  clientOpId: z.string().regex(opIdSchemaRe).nullish(),
  at: z.string().datetime({ offset: true }).nullish(),
  lat: z.number().finite().nullish(),
  lng: z.number().finite().nullish(),
  offline: z.boolean().optional(),
});

/** "I'm OK": answer a welfare check, live or replayed from the phone's queue (op id makes it safe to repeat). */
export async function POST(req: Request) {
  const g = await fieldGuard("security");
  if ("error" in g) return g.error;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return jsonError("That check-in couldn't be read.", 400);
  const d = parsed.data;
  const r = await welfareCheckIn(g, { opId: d.clientOpId, at: d.at ? new Date(d.at) : null, lat: d.lat, lng: d.lng, offline: d.offline });
  if (!r.ok) return jsonError(r.message, r.status);
  return NextResponse.json(r, { status: r.duplicate ? 200 : 201 });
}
