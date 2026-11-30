"use client";
import * as React from "react";
import { BellOff, Building2, Megaphone, UserRound, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { fmtInTz } from "@/lib/date";
import type { ConversationRow, Kind } from "@/components/messaging/types";

const ICON: Record<Kind, React.ComponentType<{ className?: string }>> = { DIRECT: UserRound, GROUP: Users, SITE: Building2, ANNOUNCEMENT: Megaphone };

function stamp(iso: string) {
  const d = new Date(iso);
  return fmtInTz(d, "yyyy-MM-dd") === fmtInTz(new Date(), "yyyy-MM-dd") ? fmtInTz(d, "HH:mm") : fmtInTz(d, "d MMM");
}

export function ConversationList({ rows, activeId, onOpen, hrefFor }: {
  rows: ConversationRow[];
  activeId?: string | null;
  onOpen?: (id: string) => void;
  hrefFor?: (id: string) => string;
}) {
  return (
    <ul className="divide-y" data-testid="conversation-list">
      {rows.map((c) => {
        const Icon = ICON[c.kind];
        const inner = (
          <>
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border bg-muted text-muted-foreground"><Icon className="h-4 w-4" /></span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-2">
                <span className={cn("min-w-0 flex-1 truncate text-[14px]", c.unread ? "font-semibold" : "font-medium")}>{c.title}</span>
                {c.lastMessage && <span className="shrink-0 text-[11px] text-muted-foreground">{stamp(c.lastMessage.createdAt)}</span>}
              </span>
              <span className="flex items-center gap-2">
                <span className={cn("min-w-0 flex-1 truncate text-[13px]", c.unread ? "text-foreground" : "text-muted-foreground")}>
                  {c.lastMessage ? `${c.lastMessage.mine ? "You" : c.lastMessage.senderName.split(" ")[0]}: ${c.lastMessage.preview}` : "No messages yet"}
                </span>
                {c.muted && <BellOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Muted" />}
                {c.unread > 0 && (
                  <span className="min-w-5 shrink-0 rounded-full bg-primary px-1.5 text-center text-[11px] font-semibold leading-5 text-primary-foreground" data-testid="unread-count">{c.unread > 99 ? "99+" : c.unread}</span>
                )}
              </span>
            </span>
          </>
        );
        const cls = cn("flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-muted/60", activeId === c.id && "bg-primary/[0.06]");
        return (
          <li key={c.id}>
            {hrefFor ? (
              <a href={hrefFor(c.id)} className={cls} data-testid="conversation-row" onClick={(e) => { if (onOpen) { e.preventDefault(); onOpen(c.id); } }}>{inner}</a>
            ) : (
              <button type="button" className={cls} onClick={() => onOpen?.(c.id)} data-testid="conversation-row">{inner}</button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
