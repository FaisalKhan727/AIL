// Scheduled-task routes (/api/cron/*): the CRON_SECRET bearer check
// (timing-safe), a request id for the logs, a CronRun row with when it last
// ran and how it went (shown by /api/health), and errors logged and
// reported instead of escaping as an unexplained 500.

import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { log, requestIdFrom, withRequestContext } from "@/lib/log";

/** null when the request carries the right `Authorization: Bearer <CRON_SECRET>`, else the response to send. */
export function cronRefusal(req: Request): NextResponse | null {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not set" }, { status: 503 });
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return null;
}

/** Wrap a scheduled task's handler. The handler returns the JSON summary of the run. */
export function cronRoute(name: string, run: (req: Request) => Promise<Record<string, unknown>>) {
  return async (req: Request): Promise<Response> => {
    const refused = cronRefusal(req);
    if (refused) return refused;
    const requestId = requestIdFrom(req);
    return withRequestContext({ requestId, route: `/api/cron/${name}` }, async () => {
      const startedAt = new Date();
      await prisma.cronRun.upsert({ where: { name }, create: { name, startedAt, ok: true }, update: { startedAt } }).catch(() => {});
      try {
        const summary = await run(req);
        const ms = Date.now() - startedAt.getTime();
        await prisma.cronRun.update({ where: { name }, data: { finishedAt: new Date(), ok: true, ms, error: null, detail: summary as Prisma.InputJsonValue } }).catch(() => {});
        log.info("cron.done", { cron: name, ms, ...summary });
        return NextResponse.json(summary, { headers: { "x-request-id": requestId } });
      } catch (err) {
        const ms = Date.now() - startedAt.getTime();
        await prisma.cronRun.update({ where: { name }, data: { finishedAt: new Date(), ok: false, ms, error: (err instanceof Error ? err.message : String(err)).slice(0, 1000) } }).catch(() => {});
        log.error("cron.failed", { cron: name, ms, err });
        return NextResponse.json({ error: "The scheduled task failed.", requestId }, { status: 500, headers: { "x-request-id": requestId } });
      }
    });
  };
}
