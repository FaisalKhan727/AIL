import { NextResponse } from "next/server";
import { z } from "zod";
import { requireParticipant, type Principal } from "@/lib/messaging/principal";
import { errorResponseBody } from "@/lib/messaging/server";

/** Run a messaging handler for the signed-in caller, turning MessagingError into the standard `{ error }` JSON. */
export async function withParticipant(fn: (p: Principal) => Promise<Response>): Promise<Response> {
  const p = await requireParticipant();
  if ("error" in p) return p.error;
  try {
    return await fn(p);
  } catch (e) {
    const { status, error } = errorResponseBody(e);
    return NextResponse.json({ error }, { status });
  }
}

export async function parseJson<T extends z.ZodTypeAny>(req: Request, schema: T): Promise<{ ok: true; data: z.infer<T> } | { ok: false; res: Response }> {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, res: NextResponse.json({ error: issue?.message || "validation", details: parsed.error.flatten() }, { status: 400 }) };
}

export const participantSchema = z.object({ type: z.enum(["ADMIN", "GUARD"]), id: z.string().min(1).max(64) });
