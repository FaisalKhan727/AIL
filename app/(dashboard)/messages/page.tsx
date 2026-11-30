"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { BellOff, Bell, ChevronLeft, Megaphone, Plus } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { Pill } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { MessagingLive } from "@/components/messaging/live";
import { ConversationList } from "@/components/messaging/conversation-list";
import { NewConversationDialog } from "@/components/messaging/new-conversation";
import { Thread } from "@/components/messaging/thread";
import { KIND_LABEL, type ConversationDetail, type ConversationRow } from "@/components/messaging/types";

export default function MessagesPage() {
  return (
    <React.Suspense fallback={<Skeleton rows={6} />}>
      <Messages />
    </React.Suspense>
  );
}

function Messages() {
  const router = useRouter();
  const search = useSearchParams();
  const active = search.get("c");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [dialog, setDialog] = React.useState<null | "DIRECT" | "ANNOUNCEMENT">(null);
  const list = useQuery<{ conversations: ConversationRow[] }>({ queryKey: ["msg-conversations"], queryFn: () => api(`/api/messaging/conversations`), refetchInterval: 60_000 });
  const settings = useQuery<{ settings: Record<string, string> }>({ queryKey: ["settings"], queryFn: () => api(`/api/settings`), staleTime: 60_000 });
  const staffDm = settings.data?.settings.staff_direct_messages === "true";

  const open = (id: string) => router.replace(`/messages?c=${encodeURIComponent(id)}`, { scroll: false });

  async function toggleStaffDm() {
    try {
      await api(`/api/settings`, { method: "PATCH", body: JSON.stringify({ staff_direct_messages: staffDm ? "false" : "true" }) });
      qc.invalidateQueries({ queryKey: ["settings"] });
      qc.invalidateQueries({ queryKey: ["msg-conv"] });
      toast({ title: staffDm ? "Staff can now only message the office" : "Staff can now message each other", variant: "success" });
    } catch (e) {
      toast({ title: "Couldn't change the setting", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }

  const rows = list.data?.conversations ?? [];
  return (
    <>
      <MessagingLive />
      <PageHeader
        title="Messages"
        description="Talk to staff one to one, in groups and site channels, and post announcements they acknowledge."
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setDialog("ANNOUNCEMENT")}><Megaphone className="mr-1.5 h-4 w-4" />Announcement channel</Button>
            <Button size="sm" onClick={() => setDialog("DIRECT")} data-testid="new-message"><Plus className="mr-1.5 h-4 w-4" />New message</Button>
          </>
        }
      />
      <div className="grid min-h-0 gap-0 overflow-hidden rounded-lg border bg-card md:grid-cols-[20rem_1fr]" style={{ height: "calc(100dvh - 15rem)", minHeight: 420 }}>
        <section className={cn("flex min-h-0 flex-col border-r", active && "hidden md:flex")} aria-label="Conversations">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list.isLoading ? <div className="p-3"><Skeleton rows={6} /></div>
              : list.error ? <div className="p-3"><ErrorState message={(list.error as Error).message} onRetry={() => list.refetch()} /></div>
              : rows.length ? <ConversationList rows={rows} activeId={active} onOpen={open} />
              : <div className="p-3"><EmptyState title="No conversations yet" action={<Button size="sm" onClick={() => setDialog("DIRECT")}>New message</Button>}>Message a guard, or set up a site channel.</EmptyState></div>}
          </div>
          <label className="flex items-center gap-2 border-t px-3 py-2 text-[13px] text-muted-foreground">
            <input type="checkbox" checked={staffDm} onChange={toggleStaffDm} disabled={!settings.data} data-testid="staff-dm-toggle" />
            Staff can message each other
          </label>
        </section>
        <section className={cn("min-h-0", !active && "hidden md:block")} aria-label="Conversation">
          {active ? (
            <ThreadPane key={active} id={active} onBack={() => router.replace("/messages", { scroll: false })} />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-[13px] text-muted-foreground">Choose a conversation.</div>
          )}
        </section>
      </div>
      <NewConversationDialog open={dialog !== null} onOpenChange={(v) => !v && setDialog(null)} viewer="ADMIN" initialMode={dialog ?? "DIRECT"} onCreated={(id) => { qc.invalidateQueries({ queryKey: ["msg-conversations"] }); open(id); }} />
    </>
  );
}

function ThreadPane({ id, onBack }: { id: string; onBack: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const d = useQuery<ConversationDetail>({ queryKey: ["msg-conv", id], queryFn: () => api(`/api/messaging/conversations/${id}`) });
  async function mute() {
    const until = d.data?.muted ? null : new Date(Date.now() + 365 * 86_400_000).toISOString();
    try {
      await api(`/api/messaging/conversations/${id}`, { method: "PATCH", body: JSON.stringify({ mutedUntil: until }) });
      qc.invalidateQueries({ queryKey: ["msg-conv", id] });
      qc.invalidateQueries({ queryKey: ["msg-conversations"] });
    } catch (e) {
      toast({ title: "Couldn't change notifications", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }
  const header = (
    <div className="flex items-center gap-2 border-b px-3 py-2">
      <Button variant="ghost" size="icon" className="h-8 w-8 md:hidden" onClick={onBack} aria-label="Back to conversations"><ChevronLeft className="h-4 w-4" /></Button>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] font-semibold" data-testid="thread-title">{d.data?.title ?? " "}</div>
        {d.data && (
          <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
            <Pill tone={d.data.kind === "ANNOUNCEMENT" ? "amber" : "grey"}>{KIND_LABEL[d.data.kind]}</Pill>
            {d.data.kind !== "DIRECT" && <span>{d.data.memberCount} members</span>}
          </div>
        )}
      </div>
      {d.data && (
        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={mute} aria-label={d.data.muted ? "Unmute" : "Mute notifications"} title={d.data.muted ? "Unmute" : "Mute notifications"}>
          {d.data.muted ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
        </Button>
      )}
    </div>
  );
  if (d.error) return <div className="p-4"><ErrorState message={(d.error as Error).message} onRetry={() => d.refetch()} /></div>;
  return <Thread conversationId={id} viewer="ADMIN" className="h-full" header={header} />;
}
