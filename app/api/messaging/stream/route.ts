import { prisma } from "@/lib/prisma";
import { requireParticipant, type Principal } from "@/lib/messaging/principal";
import { changesFor, currentSeq, syncMemberships } from "@/lib/messaging/server";
import { parseCursor } from "@/lib/messaging/rules";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const POLL_MS = 2_000;
const HEARTBEAT_MS = 25_000;
const RECHECK_MS = 60_000;
/** Streams end after this long; EventSource reconnects (with Last-Event-ID) on its own. */
const MAX_STREAM_MS = 5 * 60_000;

/** Is the caller still allowed in? (deactivated, disabled, or the app token revoked since the stream opened) */
async function stillValid(p: Principal): Promise<boolean> {
  if (p.type === "GUARD") {
    const g = await prisma.guard.findFirst({ where: { id: p.id, companyId: p.companyId, active: true }, select: { id: true } });
    if (!g) return false;
    if (p.mobileSessionId) {
      const s = await prisma.mobileSession.findUnique({ where: { id: p.mobileSessionId }, select: { revokedAt: true, expiresAt: true } });
      if (!s || s.revokedAt || s.expiresAt <= new Date()) return false;
    }
    return true;
  }
  const a = await prisma.adminUser.findFirst({ where: { id: p.id, companyId: p.companyId, disabledAt: null }, select: { id: true } });
  return Boolean(a);
}

/**
 * Server-Sent Events: pushes the caller's new messages (`event: message`)
 * and edits/deletions (`event: message.updated`) as they happen. Each event
 * id is a message seq, so a reconnect with Last-Event-ID (or ?after=seq)
 * resumes without gaps. A comment line is sent every 25 seconds to keep
 * proxies from closing the connection. Implemented as a short poll of
 * Postgres per open stream, so it needs a long-running Node server; on
 * serverless hosts clients fall back to polling the messages endpoint.
 */
export async function GET(req: Request) {
  const p = await requireParticipant();
  if ("error" in p) return p.error;
  const url = new URL(req.url);
  let cursor = parseCursor(req.headers.get("last-event-id")) ?? parseCursor(url.searchParams.get("after")) ?? (await currentSeq());
  let changedAt = new Date();
  const opened = Date.now();
  const enc = new TextEncoder();

  let closed = false;
  let wake: (() => void) | null = null;
  const sleep = (ms: number) => new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    wake = () => { clearTimeout(t); resolve(); };
  });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(chunk));
        } catch {
          closed = true;
        }
      };
      const end = () => {
        if (closed) return;
        closed = true;
        wake?.();
        try { controller.close(); } catch { /* already closed */ }
      };
      req.signal.addEventListener("abort", end);

      send(`retry: 5000\n`);
      send(`event: ready\ndata: ${JSON.stringify({ cursor, heartbeatMs: HEARTBEAT_MS })}\n\n`);
      let lastBeat = Date.now();
      let lastCheck = Date.now();
      try {
        await syncMemberships(p);
        while (!closed && Date.now() - opened < MAX_STREAM_MS) {
          const tick = new Date();
          const { created, updated } = await changesFor(p, cursor, changedAt);
          for (const m of created) {
            cursor = Math.max(cursor, m.seq);
            send(`id: ${m.seq}\nevent: message\ndata: ${JSON.stringify(m)}\n\n`);
          }
          for (const m of updated) send(`id: ${cursor}\nevent: message.updated\ndata: ${JSON.stringify(m)}\n\n`);
          changedAt = tick;
          if (Date.now() - lastBeat >= HEARTBEAT_MS) {
            send(`: ping ${new Date().toISOString()}\n\n`);
            lastBeat = Date.now();
          }
          if (Date.now() - lastCheck >= RECHECK_MS) {
            lastCheck = Date.now();
            if (!(await stillValid(p))) {
              send(`event: error\ndata: ${JSON.stringify({ error: "unauthorized" })}\n\n`);
              break;
            }
            await syncMemberships(p);
          }
          await sleep(POLL_MS);
        }
        send(`event: reconnect\ndata: ${JSON.stringify({ cursor })}\n\n`);
      } catch (e) {
        log.warn("messaging.stream", { err: e });
      } finally {
        req.signal.removeEventListener("abort", end);
        end();
      }
    },
    cancel() {
      closed = true;
      wake?.();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
