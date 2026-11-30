// Shapes returned by /api/messaging (see lib/messaging/server.ts).
export type Kind = "DIRECT" | "GROUP" | "SITE" | "ANNOUNCEMENT";

export interface Attachment { id: string; name: string; mime: string; size: number; url: string }

export interface Msg {
  id: string;
  seq: number;
  conversationId: string;
  clientId: string;
  sender: { type: "ADMIN" | "GUARD"; id: string | null; name: string };
  mine: boolean;
  body: string;
  deleted: boolean;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  replyTo: { id: string; senderName: string; preview: string } | null;
  attachments: Attachment[];
  requiresAck: boolean;
  ackCount: number;
  acknowledgedAt?: string | null;
}

export interface ConversationRow {
  id: string;
  kind: Kind;
  title: string;
  siteId: string | null;
  siteName: string | null;
  participants: { type: "ADMIN" | "GUARD"; id: string; name: string; active: boolean }[];
  lastMessageAt: string;
  unread: number;
  muted: boolean;
  mutedUntil: string | null;
  lastReadSeq: number;
  lastMessage: { id: string; seq: number; preview: string; senderName: string; mine: boolean; createdAt: string } | null;
}

export interface ConversationDetail extends Omit<ConversationRow, "lastMessage"> {
  canPost: boolean;
  canRequestAck: boolean;
  memberCount: number;
}

export interface MessagePage {
  messages: Msg[];
  changed: Msg[];
  hasMore: boolean;
  oldestSeq: number | null;
  newestSeq: number | null;
  serverTime: string;
}

export interface Contacts {
  staffDirectMessages: boolean;
  people: { type: "ADMIN" | "GUARD"; id: string; name: string; note: string }[];
  sites: { id: string; name: string }[];
}

export const KIND_LABEL: Record<Kind, string> = {
  DIRECT: "Direct",
  GROUP: "Group",
  SITE: "Site channel",
  ANNOUNCEMENT: "Announcements",
};
