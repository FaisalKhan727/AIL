"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/fetcher";

/** Unread count on the staff app's Messages tab. */
export function UnreadBadge() {
  const q = useQuery<{ unread: number }>({ queryKey: ["msg-unread"], queryFn: () => api(`/api/messaging/unread`), refetchInterval: 30_000 });
  const n = q.data?.unread ?? 0;
  if (!n) return null;
  return (
    <span className="absolute -right-2 -top-1 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] font-semibold leading-4 text-primary-foreground" data-testid="tab-unread">
      {n > 99 ? "99+" : n}
    </span>
  );
}
