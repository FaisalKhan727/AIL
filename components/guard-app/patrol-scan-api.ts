"use client";
// Sending a checkpoint scan from the staff app: with the phone's location
// and an op id, and kept on the phone when there's no connection.
import type { ScanBody } from "@/lib/patrol/scan-schema";
import { enqueueScan, isNetworkError, newOpId } from "@/lib/patrol/scan-queue";
import { getFix } from "@/components/guard-app/patrol-scanners";

export interface ScanCheckpointRef { id: string; name: string; requirePhoto: boolean; requireNote: boolean; method: string }
export type SendResult =
  | { kind: "ok"; data: Record<string, unknown> & { scan?: { duplicate: boolean; flags: string[]; checkpoint: ScanCheckpointRef }; checkpoint?: ScanCheckpointRef; flags?: string[]; duplicate?: boolean; jobId?: string } }
  | { kind: "queued" }
  | { kind: "error"; status: number; message: string; code?: string; checkpoint?: ScanCheckpointRef; jobId?: string };

/**
 * POST a scan to `url` (the job's endpoint, with action "scan", or the
 * job-less /api/m/patrol/scan). Adds a location fix unless one is given.
 * When the phone is offline the scan is queued for /api/m/patrol/sync.
 */
export async function sendScan(url: string, body: ScanBody & { action?: "scan" }, label: string, jobId?: string): Promise<SendResult> {
  const fix = body.lat != null ? null : await getFix(6000);
  const full = { ...body, opId: body.opId || newOpId(), ...(fix ? { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy } : {}) };
  const queue = (): SendResult => {
    const { action: _a, ...rest } = full;
    return enqueueScan({ ...rest, jobId: jobId ?? rest.jobId ?? null, at: new Date().toISOString() }, label) ? { kind: "queued" } : { kind: "error", status: 0, message: "No connection, and this phone has no room to save the scan. Free up space or try again when you have signal." };
  };
  if (typeof navigator !== "undefined" && navigator.onLine === false) return queue();
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(full) });
  } catch (e) {
    if (isNetworkError(e)) return queue();
    throw e;
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return { kind: "ok", data };
  if (res.status >= 500 || res.status === 0) return queue();
  return { kind: "error", status: res.status, message: data?.error || "That scan wasn't accepted.", code: data?.details?.code, checkpoint: data?.details?.checkpoint, jobId: data?.details?.jobId };
}
