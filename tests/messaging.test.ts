import { describe, expect, it, vi, beforeEach } from "vitest";
import { createVerify, generateKeyPairSync } from "node:crypto";
import {
  canCreate, canDelete, canDirect, canEdit, canPost, cleanBody, countUnread, directKey, isMuted, memberKey, nextReadSeq, parseCursor, parseMemberKey, preview, staffDmEnabled,
} from "@/lib/messaging/rules";
import { checkAttachment, safeFileName, sniffMime } from "@/lib/messaging/attachments";
import { hashToken, newToken, parseBearer, sessionProblem, SESSION_TTL_MS } from "@/lib/mobile/session";
import { FcmPushAdapter, fcmPayload, signServiceAccountJwt } from "@/lib/push";

const prismaMock = vi.hoisted(() => ({
  message: { findUnique: vi.fn(), findMany: vi.fn(async () => []), create: vi.fn() },
  adminUser: { findMany: vi.fn(async () => []) },
  guard: { findMany: vi.fn(async () => [{ id: "g1", firstName: "Sam", lastName: "Lee", active: true }]) },
  acknowledgement: { findMany: vi.fn(async () => []) },
  conversation: { findFirst: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const NOW = new Date("2026-12-01T10:00:00Z");

describe("who can message whom", () => {
  it("lets admins message anyone and staff always message the office", () => {
    expect(canDirect("ADMIN", "GUARD", false)).toBe(true);
    expect(canDirect("ADMIN", "ADMIN", false)).toBe(true);
    expect(canDirect("GUARD", "ADMIN", false)).toBe(true);
  });
  it("blocks staff-to-staff unless the company allows it", () => {
    expect(canDirect("GUARD", "GUARD", false)).toBe(false);
    expect(canDirect("GUARD", "GUARD", true)).toBe(true);
    expect(staffDmEnabled("true")).toBe(true);
    expect(staffDmEnabled(null)).toBe(false);
    expect(staffDmEnabled("yes")).toBe(false);
  });
  it("only admins create groups and channels", () => {
    expect(canCreate("DIRECT", "GUARD")).toBe(true);
    for (const k of ["GROUP", "SITE", "ANNOUNCEMENT"] as const) {
      expect(canCreate(k, "GUARD")).toBe(false);
      expect(canCreate(k, "ADMIN")).toBe(true);
    }
  });
  it("makes announcements one-way and closes staff-only threads when the setting is off", () => {
    expect(canPost({ kind: "ANNOUNCEMENT", who: "GUARD", memberTypes: ["ADMIN", "GUARD"], staffDm: true })).toBe(false);
    expect(canPost({ kind: "ANNOUNCEMENT", who: "ADMIN", memberTypes: ["ADMIN", "GUARD"], staffDm: false })).toBe(true);
    expect(canPost({ kind: "DIRECT", who: "GUARD", memberTypes: ["GUARD", "GUARD"], staffDm: false })).toBe(false);
    expect(canPost({ kind: "DIRECT", who: "GUARD", memberTypes: ["GUARD", "GUARD"], staffDm: true })).toBe(true);
    expect(canPost({ kind: "DIRECT", who: "GUARD", memberTypes: ["GUARD", "ADMIN"], staffDm: false })).toBe(true);
    expect(canPost({ kind: "SITE", who: "GUARD", memberTypes: ["GUARD", "ADMIN"], staffDm: false })).toBe(true);
  });
});

describe("editing and deleting", () => {
  const msg = { senderKey: "g:1", createdAt: new Date(NOW.getTime() - 10 * 60_000), deletedAt: null };
  it("allows the sender to edit for 15 minutes", () => {
    expect(canEdit(msg, "g:1", NOW)).toBe(true);
    expect(canEdit({ ...msg, createdAt: new Date(NOW.getTime() - 16 * 60_000) }, "g:1", NOW)).toBe(false);
    expect(canEdit(msg, "g:2", NOW)).toBe(false);
    expect(canEdit({ ...msg, deletedAt: NOW }, "g:1", NOW)).toBe(false);
  });
  it("lets senders and admins delete", () => {
    expect(canDelete(msg, { type: "GUARD", id: "1" })).toBe(true);
    expect(canDelete(msg, { type: "GUARD", id: "2" })).toBe(false);
    expect(canDelete(msg, { type: "ADMIN", id: "x" })).toBe(true);
    expect(canDelete({ ...msg, deletedAt: NOW }, { type: "ADMIN", id: "x" })).toBe(false);
  });
});

describe("unread counting and read markers", () => {
  const msgs = [
    { seq: 1, senderKey: "a:1", deletedAt: null },
    { seq: 2, senderKey: "g:me", deletedAt: null },
    { seq: 3, senderKey: "a:1", deletedAt: null },
    { seq: 4, senderKey: "a:1", deletedAt: NOW },
    { seq: 5, senderKey: "g:other", deletedAt: null },
  ];
  it("counts others' undeleted messages after the marker", () => {
    expect(countUnread(msgs, 0, "g:me")).toBe(3);
    expect(countUnread(msgs, 3, "g:me")).toBe(1);
    expect(countUnread(msgs, 5, "g:me")).toBe(0);
  });
  it("never moves the read marker backwards or past the latest message", () => {
    expect(nextReadSeq(10, 5, 20)).toBe(10);
    expect(nextReadSeq(10, 15, 20)).toBe(15);
    expect(nextReadSeq(10, 99, 20)).toBe(20);
    expect(nextReadSeq(10, null, 20)).toBe(20);
  });
  it("treats a mute in the past as not muted", () => {
    expect(isMuted(new Date(NOW.getTime() + 1000), NOW)).toBe(true);
    expect(isMuted(new Date(NOW.getTime() - 1000), NOW)).toBe(false);
    expect(isMuted(null, NOW)).toBe(false);
  });
});

describe("keys, bodies and cursors", () => {
  it("gives a pair one direct key whoever starts", () => {
    const a = { type: "ADMIN" as const, id: "x" };
    const g = { type: "GUARD" as const, id: "y" };
    expect(directKey(a, g)).toBe(directKey(g, a));
    expect(parseMemberKey(memberKey(g))).toEqual(g);
    expect(parseMemberKey("zz")).toBeNull();
  });
  it("keeps bodies plain text", () => {
    expect(cleanBody("  hi\r\nthere\u0007  ")).toBe("hi\nthere");
    expect(cleanBody("<b>x</b>")).toBe("<b>x</b>"); // rendered as text, never HTML
    expect(preview("a\n\nb   c", 10)).toBe("a b c");
    expect(preview("x".repeat(20), 10)).toHaveLength(10);
  });
  it("parses sync cursors", () => {
    expect(parseCursor("42")).toBe(42);
    expect(parseCursor("-1")).toBeNull();
    expect(parseCursor("abc")).toBeNull();
    expect(parseCursor(null)).toBeNull();
  });
});

describe("bearer tokens", () => {
  it("parses the Authorization header", () => {
    const t = newToken();
    expect(t).toMatch(/^vgm_[A-Za-z0-9_-]{43}$/);
    expect(parseBearer(`Bearer ${t}`)).toBe(t);
    expect(parseBearer(`bearer   ${t}  `)).toBe(t);
    expect(parseBearer(undefined)).toBeNull();
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer("Bearer nope")).toBe("invalid");
    expect(parseBearer("Bearer")).toBe("invalid");
    expect(parseBearer(`Bearer ${t}x`)).toBe("invalid");
  });
  it("stores only a hash", () => {
    const t = newToken();
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(t)).not.toContain(t.slice(4, 20));
    expect(newToken()).not.toBe(t);
  });
  it("refuses revoked and expired sessions", () => {
    expect(sessionProblem(null, NOW)).toBe("unknown");
    expect(sessionProblem({ expiresAt: new Date(NOW.getTime() + SESSION_TTL_MS), revokedAt: null }, NOW)).toBeNull();
    expect(sessionProblem({ expiresAt: new Date(NOW.getTime() + 1000), revokedAt: NOW }, NOW)).toBe("revoked");
    expect(sessionProblem({ expiresAt: NOW, revokedAt: null }, NOW)).toBe("expired");
  });
});

describe("attachments", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  it("decides the type from the bytes", () => {
    expect(sniffMime(png)).toBe("image/png");
    expect(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toBe("image/jpeg");
    expect(sniffMime(Buffer.from("%PDF-1.7\n..."))).toBe("application/pdf");
    expect(sniffMime(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffMime(Buffer.from("<html><script>alert(1)</script>"))).toBeNull();
  });
  it("refuses empty, oversized and unknown files", () => {
    expect(checkAttachment(Buffer.alloc(0)).ok).toBe(false);
    expect(checkAttachment(Buffer.concat([png, Buffer.alloc(5_000_001)])).ok).toBe(false);
    expect(checkAttachment(Buffer.from("GIF89a......")).ok).toBe(true);
    expect(checkAttachment(Buffer.from("MZ executable")).ok).toBe(false);
  });
  it("cleans file names", () => {
    expect(safeFileName("../../etc/passwd", "image/png")).toBe("passwd");
    expect(safeFileName('a"b<c>.png', "image/png")).toBe("abc.png");
    expect(safeFileName("", "application/pdf")).toBe("attachment.pdf");
  });
});

describe("push (FCM HTTP v1)", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account = { client_email: "push@example.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };

  it("signs a service-account JWT that verifies with the public key", () => {
    const jwt = signServiceAccountJwt(account, "https://oauth2.googleapis.com/token", 1_000_000);
    const [h, c, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(c, "base64url").toString());
    expect(claims).toMatchObject({ iss: account.client_email, aud: "https://oauth2.googleapis.com/token", iat: 1_000_000, exp: 1_003_600 });
    expect(claims.scope).toContain("firebase.messaging");
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${c}`);
    expect(v.verify(publicKey, Buffer.from(s, "base64url"))).toBe(true);
  });

  it("sends a message, caches the access token and reports unregistered tokens as gone", async () => {
    const calls: string[] = [];
    let sendStatus = 200;
    const fake = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(String(url));
      if (String(url).includes("oauth2")) return new Response(JSON.stringify({ access_token: "at", expires_in: 3600 }), { status: 200 });
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer at");
      const body = JSON.parse(String(init?.body));
      expect(body.message.token).toBe("device-token-123");
      if (sendStatus === 404) return new Response(JSON.stringify({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }), { status: 404 });
      return new Response("{}", { status: sendStatus });
    }) as unknown as typeof fetch;
    const a = new FcmPushAdapter("proj", account, fake);
    const dev = { id: "d1", token: "device-token-123", platform: "ANDROID", label: "guard g1" };
    expect(await a.send(dev, { title: "t", body: "b" })).toBe("ok");
    sendStatus = 404;
    expect(await a.send(dev, { title: "t", body: "b" })).toBe("gone");
    sendStatus = 500;
    expect(await a.send(dev, { title: "t", body: "b" })).toBe("failed");
    expect(calls.filter((u) => u.includes("oauth2"))).toHaveLength(1);
    expect(calls[1]).toBe("https://fcm.googleapis.com/v1/projects/proj/messages:send");
  });

  it("builds a payload that groups by conversation on both platforms", () => {
    const p = fcmPayload("tok", { title: "T", body: "B", threadId: "c1", data: { conversationId: "c1" } });
    expect(p.apns.payload.aps["thread-id"]).toBe("c1");
    expect(p.android.notification.tag).toBe("c1");
    expect(p.data).toEqual({ conversationId: "c1" });
  });
});

describe("idempotent send", () => {
  beforeEach(() => vi.clearAllMocks());
  const me = { type: "GUARD" as const, id: "g1", companyId: "co1", key: "g:g1", name: "Sam Lee" };
  const row = {
    id: "m1", seq: 7, conversationId: "c1", companyId: "co1", senderType: "GUARD", senderAdminId: null, senderGuardId: "g1", senderKey: "g:g1",
    body: "On site", replyToId: null, clientId: "client-abc-123", requiresAck: false, createdAt: NOW, editedAt: null, deletedAt: null, updatedAt: NOW,
    attachments: [], _count: { acks: 0 },
  };

  it("returns the original message for a repeated clientId without creating another", async () => {
    const { sendMessage } = await import("@/lib/messaging/server");
    prismaMock.message.findUnique.mockResolvedValueOnce(row);
    const r = await sendMessage(me, "c1", { body: "On site", clientId: "client-abc-123" });
    expect(r.duplicate).toBe(true);
    expect(r.message).toMatchObject({ id: "m1", seq: 7, mine: true, body: "On site", sender: { name: "Sam Lee" } });
    expect(prismaMock.message.create).not.toHaveBeenCalled();
    expect(prismaMock.conversation.findFirst).not.toHaveBeenCalled();
  });

  it("refuses a clientId already used in another conversation", async () => {
    const { sendMessage } = await import("@/lib/messaging/server");
    prismaMock.message.findUnique.mockResolvedValueOnce(row);
    await expect(sendMessage(me, "c2", { body: "x", clientId: "client-abc-123" })).rejects.toMatchObject({ status: 409 });
  });
});
