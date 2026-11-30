"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { MessagingLive } from "@/components/messaging/live";
import { ConversationList } from "@/components/messaging/conversation-list";
import { NewConversationDialog } from "@/components/messaging/new-conversation";
import type { ConversationRow } from "@/components/messaging/types";

export default function GuardMessages() {
  const router = useRouter();
  const qc = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const list = useQuery<{ conversations: ConversationRow[] }>({ queryKey: ["msg-conversations"], queryFn: () => api(`/api/messaging/conversations`), refetchInterval: 60_000 });
  const rows = list.data?.conversations ?? [];
  return (
    <div className="space-y-4">
      <MessagingLive />
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-bold">Messages</h1>
        <Button size="sm" className="h-10" onClick={() => setOpen(true)} data-testid="new-message"><Plus className="mr-1 h-4 w-4" />New</Button>
      </div>
      {list.isLoading ? <Skeleton rows={5} />
        : list.error ? <ErrorState message={(list.error as Error).message} onRetry={() => list.refetch()} />
        : rows.length ? (
          <div className="-mx-4 border-y bg-card">
            <ConversationList rows={rows} hrefFor={(id) => `/m/messages/${id}`} onOpen={(id) => router.push(`/m/messages/${id}`)} />
          </div>
        ) : (
          <EmptyState title="No messages yet" action={<Button size="sm" onClick={() => setOpen(true)}>Message the office</Button>}>
            Messages from the office, your site team and announcements show up here.
          </EmptyState>
        )}
      <NewConversationDialog open={open} onOpenChange={setOpen} viewer="GUARD" onCreated={(id) => { qc.invalidateQueries({ queryKey: ["msg-conversations"] }); router.push(`/m/messages/${id}`); }} />
    </div>
  );
}
