// Messaging: who belongs to which conversation, listing, sending, read
// state and acknowledgements. Every query is scoped by companyId, and every
// conversation is reached through accessConversation(), which refuses
// anyone who isn't (or is no longer) a member.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { pushTo, type PushRecipient } from "@/lib/push";
import { enqueueMany } from "@/lib/jobs";
import type { Principal } from "@/lib/messaging/principal";
import {
  canDirect, canPost, directKey, isMuted, memberKey, nextReadSeq, parseMemberKey, preview, SITE_WINDOW_DAYS, STAFF_DM_SETTING, staffDmEnabled,
  type ConversationKind, type MemberType, type Participant,
} from "@/lib/messaging/rules";
import { log } from "@/lib/log";

/** Push recipients notified straight away; larger audiences go through background jobs in batches. */
const PUSH_INLINE_MAX = 25;
const PUSH_BATCH = 200;

export class MessagingError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

type Conv = Prisma.ConversationGetPayload<object>;
type Member = Prisma.ConversationMemberGetPayload<object>;

const DYNAMIC: ConversationKind[] = ["SITE", "ANNOUNCEMENT"];
const isDynamic = (kind: string) => DYNAMIC.includes(kind as ConversationKind);

export async function staffDm(companyId: string): Promise<boolean> {
  const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: STAFF_DM_SETTING } } });
  return staffDmEnabled(row?.value);
}

function window(now: Date) {
  const span = SITE_WINDOW_DAYS * 86_400_000;
  return { from: new Date(now.getTime() - span), to: new Date(now.getTime() + span) };
}

const ROSTERED = ["PENDING", "CONFIRMED", "WORKED"];

/** Sites a guard is (published) rostered at in the last or next SITE_WINDOW_DAYS days. */
export async function rosteredSiteIds(companyId: string, guardId: string, now = new Date()): Promise<string[]> {
  const { from, to } = window(now);
  const rows = await prisma.shift.findMany({
    where: { guardId, companyId, publishedAt: { not: null }, status: { in: ROSTERED }, startAt: { lte: to }, endAt: { gte: from } },
    select: { siteId: true },
    distinct: ["siteId"],
  });
  return rows.map((r) => r.siteId);
}

/** Active guards rostered at a site in the window: a site channel's staff. */
export async function rosteredGuardIds(companyId: string, siteId: string, now = new Date()): Promise<string[]> {
  const { from, to } = window(now);
  const rows = await prisma.shift.findMany({
    where: { siteId, companyId, guardId: { not: null }, guard: { active: true }, publishedAt: { not: null }, status: { in: ROSTERED }, startAt: { lte: to }, endAt: { gte: from } },
    select: { guardId: true },
    distinct: ["guardId"],
  });
  return rows.map((r) => r.guardId as string);
}

const memberWhere = (p: Principal) => (p.type === "ADMIN" ? { adminUserId: p.id } : { guardId: p.id });
const memberData = (p: Participant, companyId: string, conversationId: string, lastReadSeq = 0) => ({
  conversationId, companyId, memberType: p.type,
  adminUserId: p.type === "ADMIN" ? p.id : null,
  guardId: p.type === "GUARD" ? p.id : null,
  lastReadSeq,
});

async function latestSeqs(ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await prisma.message.groupBy({ by: ["conversationId"], where: { conversationId: { in: ids } }, _max: { seq: true } });
  return new Map(rows.map((r) => [r.conversationId, r._max.seq ?? 0]));
}

/**
 * Bring the caller's memberships of site channels and announcement channels
 * up to date: admins belong to all of them; staff belong to company-wide
 * announcements and to the channels of sites they're rostered at. Someone
 * joining a site channel starts with its history read (announcements stay
 * unread so they can be acknowledged).
 */
export async function syncMemberships(p: Principal, now = new Date()): Promise<void> {
  const dynamic = await prisma.conversation.findMany({ where: { companyId: p.companyId, kind: { in: DYNAMIC } }, select: { id: true, kind: true, siteId: true } });
  if (!dynamic.length) return;
  let allowed: typeof dynamic;
  if (p.type === "ADMIN") allowed = dynamic;
  else {
    const sites = new Set(await rosteredSiteIds(p.companyId, p.id, now));
    allowed = dynamic.filter((c) => (c.siteId ? sites.has(c.siteId) : c.kind === "ANNOUNCEMENT"));
  }
  const existing = await prisma.conversationMember.findMany({
    where: { companyId: p.companyId, ...memberWhere(p), conversationId: { in: dynamic.map((c) => c.id) } },
    select: { id: true, conversationId: true, leftAt: true },
  });
  const byConv = new Map(existing.map((m) => [m.conversationId, m]));
  const allowedIds = new Set(allowed.map((c) => c.id));
  const toCreate = allowed.filter((c) => !byConv.has(c.id));
  const seqs = await latestSeqs(toCreate.filter((c) => c.kind === "SITE").map((c) => c.id));
  const ops: Prisma.PrismaPromise<unknown>[] = [];
  if (toCreate.length) {
    ops.push(prisma.conversationMember.createMany({ data: toCreate.map((c) => memberData(p, p.companyId, c.id, seqs.get(c.id) ?? 0)), skipDuplicates: true }));
  }
  const rejoin = existing.filter((m) => m.leftAt && allowedIds.has(m.conversationId)).map((m) => m.id);
  if (rejoin.length) ops.push(prisma.conversationMember.updateMany({ where: { id: { in: rejoin } }, data: { leftAt: null } }));
  const leave = existing.filter((m) => !m.leftAt && !allowedIds.has(m.conversationId)).map((m) => m.id);
  if (leave.length) ops.push(prisma.conversationMember.updateMany({ where: { id: { in: leave } }, data: { leftAt: now } }));
  if (ops.length) await prisma.$transaction(ops);
}

/**
 * For a site or announcement channel: make the member rows match the
 * audience (all admins, plus the staff the channel is for). Run before
 * sending so everyone who should be notified, and asked to acknowledge, is
 * a member even if they haven't opened the app since.
 */
export async function materializeAudience(conv: Pick<Conv, "id" | "companyId" | "kind" | "siteId">, now = new Date()): Promise<void> {
  if (!isDynamic(conv.kind)) return;
  const [admins, guardIds] = await Promise.all([
    prisma.adminUser.findMany({ where: { companyId: conv.companyId, disabledAt: null }, select: { id: true } }),
    conv.siteId
      ? rosteredGuardIds(conv.companyId, conv.siteId, now)
      : prisma.guard.findMany({ where: { companyId: conv.companyId, active: true }, select: { id: true } }).then((r) => r.map((g) => g.id)),
  ]);
  const want: Participant[] = [...admins.map((a) => ({ type: "ADMIN" as const, id: a.id })), ...guardIds.map((id) => ({ type: "GUARD" as const, id }))];
  const existing = await prisma.conversationMember.findMany({ where: { conversationId: conv.id }, select: { id: true, adminUserId: true, guardId: true, leftAt: true } });
  const have = new Map(existing.map((m) => [m.adminUserId ? `a:${m.adminUserId}` : `g:${m.guardId}`, m]));
  const wantKeys = new Set(want.map(memberKey));
  const latest = conv.kind === "SITE" ? (await latestSeqs([conv.id])).get(conv.id) ?? 0 : 0;
  const create = want.filter((w) => !have.has(memberKey(w)));
  const rejoin = existing.filter((m) => m.leftAt && wantKeys.has(m.adminUserId ? `a:${m.adminUserId}` : `g:${m.guardId}`)).map((m) => m.id);
  const leave = existing.filter((m) => !m.leftAt && !wantKeys.has(m.adminUserId ? `a:${m.adminUserId}` : `g:${m.guardId}`)).map((m) => m.id);
  const ops: Prisma.PrismaPromise<unknown>[] = [];
  if (create.length) ops.push(prisma.conversationMember.createMany({ data: create.map((w) => memberData(w, conv.companyId, conv.id, latest)), skipDuplicates: true }));
  if (rejoin.length) ops.push(prisma.conversationMember.updateMany({ where: { id: { in: rejoin } }, data: { leftAt: null } }));
  if (leave.length) ops.push(prisma.conversationMember.updateMany({ where: { id: { in: leave } }, data: { leftAt: now } }));
  if (ops.length) await prisma.$transaction(ops);
}

/** The conversation and the caller's membership, or a 404 (never reveals that it exists). */
export async function accessConversation(p: Principal, id: string, now = new Date()): Promise<{ conv: Conv; member: Member }> {
  const conv = await prisma.conversation.findFirst({ where: { id, companyId: p.companyId } });
  if (!conv) throw new MessagingError("Conversation not found.", 404);
  let member = await prisma.conversationMember.findFirst({ where: { conversationId: conv.id, ...memberWhere(p) } });
  if (isDynamic(conv.kind)) {
    const allowed = p.type === "ADMIN" || (conv.siteId ? (await rosteredSiteIds(p.companyId, p.id, now)).includes(conv.siteId) : conv.kind === "ANNOUNCEMENT");
    if (!allowed) {
      if (member && !member.leftAt) await prisma.conversationMember.update({ where: { id: member.id }, data: { leftAt: now } });
      throw new MessagingError("Conversation not found.", 404);
    }
    if (!member) {
      const latest = conv.kind === "SITE" ? (await latestSeqs([conv.id])).get(conv.id) ?? 0 : 0;
      member = await prisma.conversationMember.upsert({
        where: p.type === "ADMIN" ? { conversationId_adminUserId: { conversationId: conv.id, adminUserId: p.id } } : { conversationId_guardId: { conversationId: conv.id, guardId: p.id } },
        create: memberData(p, p.companyId, conv.id, latest),
        update: { leftAt: null },
      });
    } else if (member.leftAt) {
      member = await prisma.conversationMember.update({ where: { id: member.id }, data: { leftAt: null } });
    }
  }
  if (!member || member.leftAt) throw new MessagingError("Conversation not found.", 404);
  return { conv, member };
}

// ---- names

export interface Person { key: string; type: MemberType; id: string; name: string; active: boolean }

export async function directory(companyId: string, keys: Iterable<string>): Promise<Map<string, Person>> {
  const admins: string[] = [];
  const guards: string[] = [];
  for (const k of new Set(keys)) {
    const p = parseMemberKey(k);
    if (p?.type === "ADMIN") admins.push(p.id);
    else if (p) guards.push(p.id);
  }
  const [a, g] = await Promise.all([
    admins.length ? prisma.adminUser.findMany({ where: { companyId, id: { in: admins } }, select: { id: true, name: true, disabledAt: true } }) : [],
    guards.length ? prisma.guard.findMany({ where: { companyId, id: { in: guards } }, select: { id: true, firstName: true, lastName: true, active: true } }) : [],
  ]);
  const map = new Map<string, Person>();
  for (const r of a) map.set(`a:${r.id}`, { key: `a:${r.id}`, type: "ADMIN", id: r.id, name: r.name, active: !r.disabledAt });
  for (const r of g) map.set(`g:${r.id}`, { key: `g:${r.id}`, type: "GUARD", id: r.id, name: `${r.firstName} ${r.lastName}`, active: r.active });
  return map;
}

const personName = (dir: Map<string, Person>, key: string) => dir.get(key)?.name ?? (key.startsWith("a:") ? "Former admin" : "Former employee");
const keyOfMember = (m: { adminUserId: string | null; guardId: string | null }) => (m.adminUserId ? `a:${m.adminUserId}` : `g:${m.guardId}`);

// ---- serialising

const messageInclude = {
  attachments: { select: { id: true, name: true, mime: true, size: true } },
  _count: { select: { acks: true } },
} satisfies Prisma.MessageInclude;
type MessageRow = Prisma.MessageGetPayload<{ include: typeof messageInclude }>;

export function serialiseMessage(m: MessageRow, dir: Map<string, Person>, me: Principal, extra: { replyTo?: MessageRow | null; myAck?: Date | null } = {}) {
  const deleted = Boolean(m.deletedAt);
  return {
    id: m.id,
    seq: m.seq,
    conversationId: m.conversationId,
    clientId: m.clientId,
    sender: { type: m.senderType, id: m.senderAdminId ?? m.senderGuardId, name: personName(dir, m.senderKey) },
    mine: m.senderKey === me.key,
    body: deleted ? "" : m.body,
    deleted,
    createdAt: m.createdAt.toISOString(),
    editedAt: m.editedAt?.toISOString() ?? null,
    deletedAt: m.deletedAt?.toISOString() ?? null,
    replyTo: extra.replyTo
      ? { id: extra.replyTo.id, senderName: personName(dir, extra.replyTo.senderKey), preview: extra.replyTo.deletedAt ? "Message deleted" : preview(extra.replyTo.body, 80) }
      : null,
    attachments: deleted ? [] : m.attachments.map((a) => ({ ...a, url: `/api/messaging/attachments/${a.id}` })),
    requiresAck: m.requiresAck,
    ackCount: m.requiresAck ? m._count.acks : 0,
    // Staff: when they acknowledged this message (null: not yet).
    acknowledgedAt: m.requiresAck && me.type === "GUARD" ? extra.myAck?.toISOString() ?? null : undefined,
  };
}
export type MessageJson = ReturnType<typeof serialiseMessage>;

async function serialiseMany(rows: MessageRow[], me: Principal): Promise<MessageJson[]> {
  if (!rows.length) return [];
  const replyIds = rows.map((r) => r.replyToId).filter((x): x is string => Boolean(x));
  const replies = replyIds.length ? await prisma.message.findMany({ where: { id: { in: replyIds }, companyId: me.companyId }, include: messageInclude }) : [];
  const replyMap = new Map(replies.map((r) => [r.id, r]));
  const ackIds = rows.filter((r) => r.requiresAck).map((r) => r.id);
  const acks = me.type === "GUARD" && ackIds.length ? await prisma.acknowledgement.findMany({ where: { messageId: { in: ackIds }, guardId: me.id } }) : [];
  const ackMap = new Map(acks.map((a) => [a.messageId, a.at]));
  const dir = await directory(me.companyId, [...rows, ...replies].map((r) => r.senderKey));
  return rows.map((r) => serialiseMessage(r, dir, me, { replyTo: r.replyToId ? replyMap.get(r.replyToId) ?? null : null, myAck: ackMap.get(r.id) ?? null }));
}

// ---- listing

async function unreadByConversation(p: Principal, conversationIds?: string[]): Promise<Map<string, number>> {
  const col = Prisma.raw(p.type === "ADMIN" ? `cm."adminUserId"` : `cm."guardId"`);
  const only = conversationIds ? (conversationIds.length ? Prisma.sql`AND cm."conversationId" IN (${Prisma.join(conversationIds)})` : Prisma.sql`AND FALSE`) : Prisma.empty;
  const rows = await prisma.$queryRaw<{ id: string; n: number }[]>`
    SELECT cm."conversationId" AS id, COUNT(m.id)::int AS n
    FROM "ConversationMember" cm
    JOIN "Message" m ON m."conversationId" = cm."conversationId"
      AND m.seq > cm."lastReadSeq" AND m."senderKey" <> ${p.key} AND m."deletedAt" IS NULL
    WHERE cm."companyId" = ${p.companyId} AND cm."leftAt" IS NULL AND ${col} = ${p.id} ${only}
    GROUP BY cm."conversationId"`;
  return new Map(rows.map((r) => [r.id, r.n]));
}

/** Total unread messages for the caller (sidebar and tab badges). */
export async function totalUnread(p: Principal): Promise<number> {
  await syncMemberships(p);
  let n = 0;
  for (const v of (await unreadByConversation(p)).values()) n += v;
  return n;
}

async function describe(p: Principal, convs: (Conv & { members: Member[] })[]) {
  const siteIds = [...new Set(convs.map((c) => c.siteId).filter((x): x is string => Boolean(x)))];
  const sites = siteIds.length ? await prisma.site.findMany({ where: { companyId: p.companyId, id: { in: siteIds } }, select: { id: true, name: true } }) : [];
  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  const dir = await directory(p.companyId, convs.flatMap((c) => (c.kind === "DIRECT" || c.kind === "GROUP" ? c.members.filter((m) => !m.leftAt).map(keyOfMember) : [])));
  return convs.map((c) => {
    const others = c.members.filter((m) => !m.leftAt && keyOfMember(m) !== p.key).map((m) => dir.get(keyOfMember(m)) ?? { key: keyOfMember(m), type: m.memberType as MemberType, id: (m.adminUserId ?? m.guardId) as string, name: personName(dir, keyOfMember(m)), active: false });
    const site = c.siteId ? siteName.get(c.siteId) ?? "Site" : null;
    const title =
      c.kind === "DIRECT" ? others[0]?.name ?? "Conversation"
      : c.kind === "SITE" ? c.title || `${site} team`
      : c.kind === "ANNOUNCEMENT" ? c.title || (site ? `${site} announcements` : "Announcements")
      : c.title || others.map((o) => o.name.split(" ")[0]).join(", ") || "Group";
    return {
      id: c.id,
      kind: c.kind as ConversationKind,
      title,
      siteId: c.siteId,
      siteName: site,
      participants: c.kind === "DIRECT" || c.kind === "GROUP" ? others.map((o) => ({ type: o.type, id: o.id, name: o.name, active: o.active })) : [],
      lastMessageAt: c.lastMessageAt.toISOString(),
      createdAt: c.createdAt.toISOString(),
    };
  });
}

export async function listConversations(p: Principal) {
  await syncMemberships(p);
  const mine = await prisma.conversationMember.findMany({ where: { companyId: p.companyId, ...memberWhere(p), leftAt: null }, select: { conversationId: true, lastReadSeq: true, mutedUntil: true } });
  const rows = await prisma.conversation.findMany({
    where: { companyId: p.companyId, id: { in: mine.map((m) => m.conversationId) } },
    // Only direct and group members are named in the list; channels can be large.
    include: { members: { where: { conversation: { kind: { in: ["DIRECT", "GROUP"] } } }, take: 50 } },
    orderBy: { lastMessageAt: "desc" },
    take: 200,
  });
  const ids = rows.map((r) => r.id);
  const [unread, described, lasts] = await Promise.all([
    unreadByConversation(p, ids),
    describe(p, rows),
    prisma.message.findMany({ where: { conversationId: { in: ids } }, orderBy: { seq: "desc" }, distinct: ["conversationId"], include: messageInclude }),
  ]);
  const lastJson = new Map((await serialiseMany(lasts, p)).map((m) => [m.conversationId, m]));
  const memberMap = new Map(mine.map((m) => [m.conversationId, m]));
  const now = new Date();
  // Channels with no messages yet are listed only for admins (who can post in them).
  return described
    .filter((c) => lastJson.has(c.id) || p.type === "ADMIN" || c.kind === "DIRECT" || c.kind === "GROUP")
    .map((c) => {
      const last = lastJson.get(c.id) ?? null;
      const m = memberMap.get(c.id);
      return {
        ...c,
        unread: unread.get(c.id) ?? 0,
        muted: isMuted(m?.mutedUntil, now),
        mutedUntil: m?.mutedUntil?.toISOString() ?? null,
        lastReadSeq: m?.lastReadSeq ?? 0,
        lastMessage: last ? { id: last.id, seq: last.seq, preview: last.deleted ? "Message deleted" : last.body ? preview(last.body) : last.attachments.length ? "Attachment" : "", senderName: last.sender.name, mine: last.mine, createdAt: last.createdAt } : null,
      };
    });
}
export type ConversationJson = Awaited<ReturnType<typeof listConversations>>[number];

export async function conversationDetail(p: Principal, id: string) {
  const { conv, member } = await accessConversation(p, id);
  const rows = await prisma.conversation.findMany({ where: { id: conv.id }, include: { members: true } });
  const [d] = await describe(p, rows);
  const staffDmOn = await staffDm(p.companyId);
  const memberTypes = rows[0].members.filter((m) => !m.leftAt).map((m) => m.memberType as MemberType);
  const unread = (await unreadByConversation(p, [conv.id])).get(conv.id) ?? 0;
  return {
    ...d,
    unread,
    lastReadSeq: member.lastReadSeq,
    muted: isMuted(member.mutedUntil),
    mutedUntil: member.mutedUntil?.toISOString() ?? null,
    canPost: canPost({ kind: conv.kind as ConversationKind, who: p.type, memberTypes, staffDm: staffDmOn }),
    canRequestAck: p.type === "ADMIN" && conv.kind === "ANNOUNCEMENT",
    memberCount: memberTypes.length,
  };
}

export interface PageQuery { before?: number | null; after?: number | null; limit?: number; changedSince?: Date | null }

/**
 * A page of messages, oldest first. Default: the newest `limit`. before=seq:
 * older history. after=seq: what's new since the client's last sync.
 * changedSince: also messages edited or deleted since then.
 */
export async function listMessages(p: Principal, conversationId: string, q: PageQuery) {
  const { conv } = await accessConversation(p, conversationId);
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 100);
  let rows: MessageRow[];
  let hasMore: boolean;
  if (q.after != null) {
    rows = await prisma.message.findMany({ where: { conversationId: conv.id, seq: { gt: q.after } }, orderBy: { seq: "asc" }, take: limit + 1, include: messageInclude });
    hasMore = rows.length > limit;
    rows = rows.slice(0, limit);
  } else {
    rows = await prisma.message.findMany({ where: { conversationId: conv.id, ...(q.before != null ? { seq: { lt: q.before } } : {}) }, orderBy: { seq: "desc" }, take: limit + 1, include: messageInclude });
    hasMore = rows.length > limit;
    rows = rows.slice(0, limit).reverse();
  }
  const changed = q.changedSince
    ? await prisma.message.findMany({ where: { conversationId: conv.id, updatedAt: { gt: q.changedSince }, NOT: { id: { in: rows.map((r) => r.id) } } }, orderBy: { seq: "asc" }, take: 200, include: messageInclude })
    : [];
  return {
    messages: await serialiseMany(rows, p),
    changed: await serialiseMany(changed, p),
    hasMore,
    // Pass as before= for older history, after= to fetch newer messages.
    oldestSeq: rows[0]?.seq ?? null,
    newestSeq: rows[rows.length - 1]?.seq ?? null,
    serverTime: new Date().toISOString(),
  };
}

// ---- creating conversations

export type CreateInput =
  | { kind: "DIRECT"; with: Participant }
  | { kind: "GROUP"; title: string; members: Participant[] }
  | { kind: "SITE"; siteId: string }
  | { kind: "ANNOUNCEMENT"; title?: string; siteId?: string | null };

async function assertPerson(companyId: string, who: Participant): Promise<void> {
  const ok = who.type === "ADMIN"
    ? await prisma.adminUser.findFirst({ where: { id: who.id, companyId, disabledAt: null }, select: { id: true } })
    : await prisma.guard.findFirst({ where: { id: who.id, companyId, active: true }, select: { id: true } });
  if (!ok) throw new MessagingError("That person isn't available to message.", 404);
}

export async function createConversation(p: Principal, input: CreateInput): Promise<{ id: string; created: boolean }> {
  const me: Participant = { type: p.type, id: p.id };
  if (input.kind !== "DIRECT" && p.type !== "ADMIN") throw new MessagingError("Only the office can start group, site and announcement channels.", 403);
  if (input.kind === "DIRECT") {
    if (input.with.type === me.type && input.with.id === me.id) throw new MessagingError("You can't message yourself.");
    if (!canDirect(p.type, input.with.type, p.type === "GUARD" ? await staffDm(p.companyId) : true)) {
      throw new MessagingError("Messages between staff are turned off. You can message the office.", 403);
    }
    await assertPerson(p.companyId, input.with);
    const key = directKey(me, input.with);
    const existing = await prisma.conversation.findUnique({ where: { companyId_directKey: { companyId: p.companyId, directKey: key } } });
    if (existing) {
      // Re-join if they had left (e.g. a former member re-added).
      await prisma.conversationMember.updateMany({ where: { conversationId: existing.id, leftAt: { not: null }, OR: [memberWhere(p), input.with.type === "ADMIN" ? { adminUserId: input.with.id } : { guardId: input.with.id }] }, data: { leftAt: null } });
      return { id: existing.id, created: false };
    }
    try {
      const conv = await prisma.conversation.create({
        data: {
          companyId: p.companyId, kind: "DIRECT", directKey: key, createdByType: p.type, createdBy: p.id,
          members: { create: [{ ...memberData(me, p.companyId, ""), role: "OWNER" }, memberData(input.with, p.companyId, "")].map(({ conversationId: _c, ...m }) => m) },
        },
      });
      return { id: conv.id, created: true };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const again = await prisma.conversation.findUniqueOrThrow({ where: { companyId_directKey: { companyId: p.companyId, directKey: key } } });
        return { id: again.id, created: false };
      }
      throw e;
    }
  }
  if (input.kind === "GROUP") {
    const uniq = new Map(input.members.map((m) => [memberKey(m), m]));
    uniq.delete(p.key);
    if (!uniq.size) throw new MessagingError("Add at least one person.");
    if (uniq.size > 200) throw new MessagingError("Groups can have up to 200 people.");
    for (const m of uniq.values()) await assertPerson(p.companyId, m);
    const conv = await prisma.conversation.create({
      data: {
        companyId: p.companyId, kind: "GROUP", title: input.title, createdByType: p.type, createdBy: p.id,
        members: { create: [{ ...memberData(me, p.companyId, ""), role: "OWNER" }, ...[...uniq.values()].map((m) => memberData(m, p.companyId, ""))].map(({ conversationId: _c, ...m }) => m) },
      },
    });
    return { id: conv.id, created: true };
  }
  const siteId = input.kind === "SITE" ? input.siteId : input.siteId || null;
  if (siteId) {
    const site = await prisma.site.findFirst({ where: { id: siteId, companyId: p.companyId }, select: { id: true } });
    if (!site) throw new MessagingError("Site not found.", 404);
  }
  if (input.kind === "SITE") {
    const existing = await prisma.conversation.findFirst({ where: { companyId: p.companyId, kind: "SITE", siteId } });
    if (existing) return { id: existing.id, created: false };
  }
  const conv = await prisma.conversation.create({
    data: { companyId: p.companyId, kind: input.kind, siteId, title: input.kind === "ANNOUNCEMENT" ? input.title || null : null, createdByType: p.type, createdBy: p.id },
  });
  await materializeAudience(conv);
  return { id: conv.id, created: true };
}

// ---- sending

export interface SendInput { body: string; clientId: string; replyToId?: string | null; attachmentIds?: string[]; requiresAck?: boolean }

export async function sendMessage(p: Principal, conversationId: string, input: SendInput): Promise<{ message: MessageJson; duplicate: boolean }> {
  // Idempotency first: a resend of a message that already went through
  // returns the original, even if the conversation has since changed.
  const prior = await prisma.message.findUnique({ where: { senderKey_clientId: { senderKey: p.key, clientId: input.clientId } }, include: messageInclude });
  if (prior) {
    if (prior.conversationId !== conversationId || prior.companyId !== p.companyId) throw new MessagingError("That clientId was already used for another message.", 409);
    return { message: (await serialiseMany([prior], p))[0], duplicate: true };
  }
  const { conv } = await accessConversation(p, conversationId);
  const members = await prisma.conversationMember.findMany({ where: { conversationId: conv.id, leftAt: null }, select: { memberType: true } });
  if (!canPost({ kind: conv.kind as ConversationKind, who: p.type, memberTypes: members.map((m) => m.memberType as MemberType), staffDm: await staffDm(p.companyId) })) {
    throw new MessagingError(conv.kind === "ANNOUNCEMENT" ? "Only the office can post announcements." : "Messages between staff are turned off.", 403);
  }
  if (input.requiresAck && !(p.type === "ADMIN" && conv.kind === "ANNOUNCEMENT")) throw new MessagingError("Only announcements can ask for acknowledgement.");
  const attachmentIds = [...new Set(input.attachmentIds ?? [])];
  if (!input.body && !attachmentIds.length) throw new MessagingError("Write a message or attach a file.");
  if (input.replyToId) {
    const parent = await prisma.message.findFirst({ where: { id: input.replyToId, conversationId: conv.id }, select: { id: true } });
    if (!parent) throw new MessagingError("The message you replied to isn't in this conversation.");
  }
  if (attachmentIds.length) {
    const n = await prisma.messageAttachment.count({ where: { id: { in: attachmentIds }, companyId: p.companyId, uploaderKey: p.key, messageId: null } });
    if (n !== attachmentIds.length) throw new MessagingError("An attachment couldn't be found. Upload it again.");
  }
  await materializeAudience(conv);
  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      const m = await tx.message.create({
        data: {
          conversationId: conv.id, companyId: p.companyId, senderType: p.type,
          senderAdminId: p.type === "ADMIN" ? p.id : null, senderGuardId: p.type === "GUARD" ? p.id : null,
          senderKey: p.key, body: input.body, replyToId: input.replyToId || null, clientId: input.clientId, requiresAck: Boolean(input.requiresAck),
        },
      });
      if (attachmentIds.length) await tx.messageAttachment.updateMany({ where: { id: { in: attachmentIds }, uploaderKey: p.key, messageId: null }, data: { messageId: m.id } });
      await tx.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: m.createdAt } });
      // Your own message counts as read.
      await tx.conversationMember.updateMany({ where: { conversationId: conv.id, ...memberWhere(p) }, data: { lastReadSeq: m.seq, lastReadAt: m.createdAt } });
      return tx.message.findUniqueOrThrow({ where: { id: m.id }, include: messageInclude });
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const again = await prisma.message.findUnique({ where: { senderKey_clientId: { senderKey: p.key, clientId: input.clientId } }, include: messageInclude });
      if (again) return { message: (await serialiseMany([again], p))[0], duplicate: true };
    }
    throw e;
  }
  const message = (await serialiseMany([created], p))[0];
  await notify(p, conv, created);
  return { message, duplicate: false };
}

/** Push to everyone else in the conversation who hasn't muted it (they haven't read a message that was just sent). */
async function notify(p: Principal, conv: Conv, m: MessageRow) {
  const now = new Date();
  const members = await prisma.conversationMember.findMany({
    where: { conversationId: conv.id, leftAt: null, lastReadSeq: { lt: m.seq }, OR: [{ mutedUntil: null }, { mutedUntil: { lte: now } }] },
    select: { adminUserId: true, guardId: true },
  });
  // (Filtered here, not with NOT in SQL: NOT on a nullable column also drops the NULL rows.)
  const recipients = members.filter((r) => keyOfMember(r) !== p.key);
  const list: PushRecipient[] = recipients.map((r) => (r.adminUserId ? { type: "ADMIN", id: r.adminUserId } : { type: "GUARD", id: r.guardId as string }));
  if (!list.length) return;
  const [d] = await describe(p, await prisma.conversation.findMany({ where: { id: conv.id }, include: { members: { where: { leftAt: null }, take: 50 } } }));
  const title = conv.kind === "DIRECT" ? p.name : `${p.name} in ${d.title}`;
  const body = m.body ? preview(m.body, 140) : "Sent an attachment";
  const message = {
    title: m.requiresAck ? `${d.title}: please acknowledge` : title,
    body,
    threadId: conv.id,
    data: { type: "message", conversationId: conv.id, messageId: m.id, seq: String(m.seq) },
  };
  // A conversation or small group is pushed straight away; a site channel or
  // announcement to hundreds of people is fanned out by background jobs.
  if (list.length <= PUSH_INLINE_MAX) { await pushTo(p.companyId, list, message); return; }
  const jobs = [];
  for (let i = 0; i < list.length; i += PUSH_BATCH) jobs.push({ kind: "push.send", companyId: p.companyId, payload: { companyId: p.companyId, recipients: list.slice(i, i + PUSH_BATCH), message } });
  await enqueueMany(jobs);
}

// ---- editing, deleting, read, ack

export async function messageForCaller(p: Principal, messageId: string) {
  const m = await prisma.message.findFirst({ where: { id: messageId, companyId: p.companyId }, include: messageInclude });
  if (!m) throw new MessagingError("Message not found.", 404);
  const access = await accessConversation(p, m.conversationId);
  return { m, ...access };
}

export async function reserialise(p: Principal, id: string) {
  const row = await prisma.message.findUniqueOrThrow({ where: { id }, include: messageInclude });
  return (await serialiseMany([row], p))[0];
}

export async function markRead(p: Principal, conversationId: string, seq: number | null | undefined) {
  const { conv, member } = await accessConversation(p, conversationId);
  const latest = (await latestSeqs([conv.id])).get(conv.id) ?? 0;
  const next = nextReadSeq(member.lastReadSeq, seq, latest);
  if (next !== member.lastReadSeq) {
    // Never move backwards, even if two devices race.
    await prisma.conversationMember.updateMany({ where: { id: member.id, lastReadSeq: { lt: next } }, data: { lastReadSeq: next, lastReadAt: new Date() } });
  }
  const unread = (await unreadByConversation(p, [conv.id])).get(conv.id) ?? 0;
  return { lastReadSeq: next, unread };
}

export async function acknowledge(p: Principal, messageId: string) {
  if (p.type !== "GUARD") throw new MessagingError("Only staff acknowledge announcements.", 403);
  const { m } = await messageForCaller(p, messageId);
  if (!m.requiresAck || m.deletedAt) throw new MessagingError("This message doesn't need acknowledging.");
  const ack = await prisma.acknowledgement.upsert({
    where: { messageId_guardId: { messageId: m.id, guardId: p.id } },
    create: { messageId: m.id, guardId: p.id, companyId: p.companyId },
    update: {},
  });
  // Acknowledging implies having read it.
  await markRead(p, m.conversationId, m.seq);
  return { acknowledgedAt: ack.at.toISOString() };
}

/** For admins: who has and hasn't acknowledged an announcement. */
export async function ackStatus(p: Principal, messageId: string) {
  if (p.type !== "ADMIN") throw new MessagingError("Only the office can see acknowledgements.", 403);
  const { m, conv } = await messageForCaller(p, messageId);
  if (!m.requiresAck) throw new MessagingError("This message doesn't ask for acknowledgement.");
  await materializeAudience(conv);
  const [members, acks] = await Promise.all([
    prisma.conversationMember.findMany({ where: { conversationId: conv.id, memberType: "GUARD", leftAt: null }, select: { guardId: true } }),
    prisma.acknowledgement.findMany({ where: { messageId: m.id } }),
  ]);
  const ackBy = new Map(acks.map((a) => [a.guardId, a.at]));
  const ids = [...new Set([...members.map((x) => x.guardId as string), ...acks.map((a) => a.guardId)])];
  const dir = await directory(p.companyId, ids.map((id) => `g:${id}`));
  const people = ids
    .map((id) => ({ guardId: id, name: personName(dir, `g:${id}`), acknowledgedAt: ackBy.get(id)?.toISOString() ?? null }))
    .sort((a, b) => (a.acknowledgedAt ? 1 : 0) - (b.acknowledgedAt ? 1 : 0) || a.name.localeCompare(b.name));
  return { messageId: m.id, total: people.length, acknowledged: acks.length, people };
}

// ---- contacts

export async function contacts(p: Principal) {
  const dmOn = await staffDm(p.companyId);
  const [admins, guards, sites] = await Promise.all([
    prisma.adminUser.findMany({ where: { companyId: p.companyId, disabledAt: null }, select: { id: true, name: true, role: true }, orderBy: { name: "asc" } }),
    p.type === "ADMIN" || dmOn
      ? prisma.guard.findMany({ where: { companyId: p.companyId, active: true }, select: { id: true, firstName: true, lastName: true }, orderBy: [{ firstName: "asc" }, { lastName: "asc" }] })
      : Promise.resolve([]),
    p.type === "ADMIN" ? prisma.site.findMany({ where: { companyId: p.companyId, active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : Promise.resolve([]),
  ]);
  return {
    staffDirectMessages: dmOn,
    people: [
      ...admins.filter((a) => !(p.type === "ADMIN" && a.id === p.id)).map((a) => ({ type: "ADMIN" as const, id: a.id, name: a.name, note: "Office" })),
      ...guards.filter((g) => !(p.type === "GUARD" && g.id === p.id)).map((g) => ({ type: "GUARD" as const, id: g.id, name: `${g.firstName} ${g.lastName}`, note: "Staff" })),
    ],
    sites,
  };
}

// ---- real-time sync (SSE)

/**
 * What changed for the caller since a cursor: new messages after `seq` in
 * their conversations, and messages edited or deleted after `changedAt`.
 */
export async function changesFor(p: Principal, seq: number, changedAt: Date) {
  const convIds = (await prisma.conversationMember.findMany({ where: { companyId: p.companyId, ...memberWhere(p), leftAt: null }, select: { conversationId: true } })).map((m) => m.conversationId);
  if (!convIds.length) return { created: [] as MessageJson[], updated: [] as MessageJson[] };
  const [created, updated] = await Promise.all([
    prisma.message.findMany({ where: { companyId: p.companyId, conversationId: { in: convIds }, seq: { gt: seq } }, orderBy: { seq: "asc" }, take: 100, include: messageInclude }),
    prisma.message.findMany({ where: { companyId: p.companyId, conversationId: { in: convIds }, seq: { lte: seq }, updatedAt: { gt: changedAt } }, orderBy: { updatedAt: "asc" }, take: 100, include: messageInclude }),
  ]);
  return { created: await serialiseMany(created, p), updated: await serialiseMany(updated, p) };
}

export async function currentSeq(): Promise<number> {
  const r = await prisma.message.aggregate({ _max: { seq: true } });
  return r._max.seq ?? 0;
}

/** Remove a deleted guard's messaging rows (members, devices, sessions); their messages stay as "Former employee". */
export async function forgetGuard(companyId: string, guardId: string) {
  await prisma.$transaction([
    prisma.conversationMember.deleteMany({ where: { companyId, guardId } }),
    prisma.deviceToken.deleteMany({ where: { companyId, guardId } }),
    prisma.mobileSession.deleteMany({ where: { companyId, guardId } }),
  ]);
}

export function errorResponseBody(e: unknown): { status: number; error: string } {
  if (e instanceof MessagingError) return { status: e.status, error: e.message };
  log.error("messaging", { err: e });
  return { status: 500, error: "Something went wrong. Try again." };
}
