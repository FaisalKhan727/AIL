"use client";
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { api } from "@/lib/fetcher";
import { MessagingLive } from "@/components/messaging/live";
import { Thread } from "@/components/messaging/thread";
import { KIND_LABEL, type ConversationDetail } from "@/components/messaging/types";

export default function GuardThread() {
  const { id } = useParams<{ id: string }>();
  const d = useQuery<ConversationDetail>({ queryKey: ["msg-conv", id], queryFn: () => api(`/api/messaging/conversations/${id}`) });
  return (
    <>
      <MessagingLive />
      <Thread
        conversationId={id}
        viewer="GUARD"
        className="-mx-4 -mt-4 border-b bg-background"
        // Fill the space between the header and the tab bar; the list scrolls inside.
        style={{ height: "calc(100dvh - 3rem - 4rem - env(safe-area-inset-top) - env(safe-area-inset-bottom))" }}
        header={
          <div className="flex items-center gap-1 border-b bg-card px-2 py-1.5">
            <Link href="/m/messages" className="inline-flex h-10 w-10 items-center justify-center text-muted-foreground" aria-label="Back to messages"><ChevronLeft className="h-5 w-5" /></Link>
            <div className="min-w-0">
              <div className="truncate text-[15px] font-semibold" data-testid="thread-title">{d.data?.title ?? (d.error ? "Conversation" : " ")}</div>
              {d.data && d.data.kind !== "DIRECT" && <div className="text-[12px] text-muted-foreground">{KIND_LABEL[d.data.kind]}</div>}
            </div>
          </div>
        }
      />
    </>
  );
}
