// Messaging rules that don't need the database, kept pure so they can be
// unit tested. Server code in lib/messaging/server.ts applies them.

export const CONVERSATION_KINDS = ["DIRECT", "GROUP", "SITE", "ANNOUNCEMENT"] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];
export type MemberType = "ADMIN" | "GUARD";

export const MAX_BODY = 4000;
export const MAX_ATTACHMENTS = 5;
export const EDIT_WINDOW_MS = 15 * 60_000;
/** Site channels include staff rostered there this many days either side of today. */
export const SITE_WINDOW_DAYS = 14;
export const SEND_LIMIT_PER_MIN = 30;
/** Company setting: "true" lets staff message each other directly. */
export const STAFF_DM_SETTING = "staff_direct_messages";

export interface Participant { type: MemberType; id: string }

export const memberKey = (p: Participant) => `${p.type === "ADMIN" ? "a" : "g"}:${p.id}`;

export function parseMemberKey(key: string): Participant | null {
  const m = /^([ag]):(.+)$/.exec(key);
  return m ? { type: m[1] === "a" ? "ADMIN" : "GUARD", id: m[2] } : null;
}

/** One DIRECT conversation per pair, whoever starts it. */
export function directKey(a: Participant, b: Participant): string {
  return [memberKey(a), memberKey(b)].sort().join("|");
}

export const staffDmEnabled = (value: string | null | undefined) => value === "true";

/**
 * May `from` start (or keep writing in) a direct conversation with `to`?
 * Admins may message anyone in their company. Staff may always message the
 * office; staff-to-staff only when the company allows it.
 */
export function canDirect(from: MemberType, to: MemberType, staffDm: boolean): boolean {
  if (from === "ADMIN") return true;
  if (to === "ADMIN") return true;
  return staffDm;
}

/** Only admins create groups, site channels and announcement channels. */
export function canCreate(kind: ConversationKind, who: MemberType): boolean {
  return kind === "DIRECT" || who === "ADMIN";
}

/**
 * May a member post in this conversation? Announcements are one-way (office
 * to staff). A staff-only direct conversation stops accepting messages if
 * the company turns staff direct messages off.
 */
export function canPost(input: { kind: ConversationKind; who: MemberType; memberTypes: MemberType[]; staffDm: boolean }): boolean {
  const { kind, who, memberTypes, staffDm } = input;
  if (kind === "ANNOUNCEMENT") return who === "ADMIN";
  if (kind === "DIRECT" && who === "GUARD" && memberTypes.length > 0 && memberTypes.every((t) => t === "GUARD")) return staffDm;
  return true;
}

/** Only the sender edits, within the edit window, and never a deleted message. */
export function canEdit(msg: { senderKey: string; createdAt: Date; deletedAt: Date | null }, meKey: string, now = new Date()): boolean {
  return msg.senderKey === meKey && !msg.deletedAt && now.getTime() - msg.createdAt.getTime() <= EDIT_WINDOW_MS;
}

/** The sender may delete their own message; admins may remove any message in their company's conversations. */
export function canDelete(msg: { senderKey: string; deletedAt: Date | null }, me: Participant): boolean {
  if (msg.deletedAt) return false;
  return msg.senderKey === memberKey(me) || me.type === "ADMIN";
}

/** Messages someone hasn't seen: newer than their read marker, not their own, not deleted. */
export function countUnread(messages: { seq: number; senderKey: string; deletedAt: Date | null }[], lastReadSeq: number, meKey: string): number {
  let n = 0;
  for (const m of messages) if (m.seq > lastReadSeq && m.senderKey !== meKey && !m.deletedAt) n++;
  return n;
}

/** The read marker only moves forward (a late "read" from another device can't un-read newer messages). */
export function nextReadSeq(current: number, requested: number | null | undefined, latest: number): number {
  const target = requested == null ? latest : Math.min(requested, latest);
  return Math.max(current, target);
}

export const isMuted = (mutedUntil: Date | null | undefined, now = new Date()) => Boolean(mutedUntil && mutedUntil.getTime() > now.getTime());

/** Client ids: what an offline queue or native app generates (UUID or similar). */
export const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Plain text only: trims, normalises line endings and strips control characters (rendered as text, never HTML). */
export function cleanBody(body: string): string {
  // eslint-disable-next-line no-control-regex
  return body.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
}

/** A short single-line preview for lists and push notifications. */
export function preview(body: string, max = 120): string {
  const one = body.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** Parse a resume point from Last-Event-ID or ?after= (a message seq). */
export function parseCursor(v: string | null | undefined): number | null {
  if (!v) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
}
