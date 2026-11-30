// Panic (duress) alerts: the pure half. The phone retries a panic until the
// server answers, and a frightened person presses the button more than once,
// so repeats are folded into one alert rather than starting new ones.

/** Presses within this long of an unresolved alert's last press join it. */
export const PANIC_MERGE_MS = 15 * 60_000;

export interface OpenPanic {
  id: string;
  status: string; // ACTIVE | ACKNOWLEDGED | RESOLVED
  lastSeenAt: Date;
  clientOpId: string | null;
}

export type PanicDecision =
  | { kind: "duplicate"; id: string } // the same press arriving again (retry)
  | { kind: "merge"; id: string } // another press while an alert is still open
  | { kind: "new" };

/**
 * What to do with a panic press. `seen` is the alert already stored under
 * this press's client op id (a retried request); `open` are the guard's
 * alerts that aren't resolved yet.
 */
export function decidePanic(opId: string | null, seen: OpenPanic | null, open: OpenPanic[], now: Date): PanicDecision {
  if (opId && seen) return { kind: "duplicate", id: seen.id };
  const recent = open
    .filter((p) => p.status !== "RESOLVED" && now.getTime() - p.lastSeenAt.getTime() <= PANIC_MERGE_MS)
    .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())[0];
  return recent ? { kind: "merge", id: recent.id } : { kind: "new" };
}

export type PanicAction = "acknowledge" | "resolve";

/** Allowed transitions: ACTIVE → ACKNOWLEDGED → RESOLVED (resolving acknowledges too). */
export function nextPanicStatus(status: string, action: PanicAction): { ok: true; status: "ACKNOWLEDGED" | "RESOLVED" } | { ok: false; message: string } {
  if (status === "RESOLVED") return { ok: false, message: "This alert is already resolved." };
  if (action === "acknowledge") {
    if (status === "ACKNOWLEDGED") return { ok: false, message: "Someone has already acknowledged this alert." };
    return { ok: true, status: "ACKNOWLEDGED" };
  }
  return { ok: true, status: "RESOLVED" };
}

export const panicText = (name: string, where: string, mapUrl: string | null, phone: string) =>
  `Vigilo PANIC: ${name} pressed the panic button${where ? ` at ${where}` : ""}. Call them now on ${phone}.${mapUrl ? ` Location: ${mapUrl}` : " No location was shared."} Acknowledge in Live operations.`;

export const mapLink = (lat: number | null | undefined, lng: number | null | undefined) =>
  lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng) ? `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}` : null;
