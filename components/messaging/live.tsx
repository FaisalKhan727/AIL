"use client";
// One live connection per page: Server-Sent Events from
// /api/messaging/stream, falling back to polling every 15 seconds when the
// stream isn't available (offline, a host that can't hold connections open).
// Components subscribe with useMessagingEvents().
import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Msg } from "@/components/messaging/types";

export type LiveEvent = { type: "message"; message: Msg } | { type: "updated"; message: Msg } | { type: "poll" };

const EVENT = "vigilo:messaging";
const POLL_MS = 15_000;

function emit(e: LiveEvent) {
  window.dispatchEvent(new CustomEvent<LiveEvent>(EVENT, { detail: e }));
}

export function useMessagingEvents(fn: (e: LiveEvent) => void) {
  const ref = React.useRef(fn);
  ref.current = fn;
  React.useEffect(() => {
    const h = (ev: Event) => ref.current((ev as CustomEvent<LiveEvent>).detail);
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
  }, []);
}

/** Mount once on a messaging page. Keeps conversation lists and unread badges fresh. */
export function MessagingLive() {
  const qc = useQueryClient();
  React.useEffect(() => {
    let es: EventSource | null = null;
    let live = false;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const refreshLists = () => {
      qc.invalidateQueries({ queryKey: ["msg-conversations"] });
      qc.invalidateQueries({ queryKey: ["msg-unread"] });
    };

    const open = () => {
      if (stopped || typeof EventSource === "undefined") return;
      es = new EventSource("/api/messaging/stream");
      es.addEventListener("ready", () => { live = true; });
      es.addEventListener("message", (ev) => {
        try {
          emit({ type: "message", message: JSON.parse((ev as MessageEvent).data) });
          refreshLists();
        } catch { /* ignore a malformed event */ }
      });
      es.addEventListener("message.updated", (ev) => {
        try {
          emit({ type: "updated", message: JSON.parse((ev as MessageEvent).data) });
          refreshLists();
        } catch { /* ignore */ }
      });
      es.onerror = () => {
        // EventSource retries by itself while it can; once it gives up
        // (CLOSED), try again in a while and poll meanwhile.
        live = false;
        if (es?.readyState === EventSource.CLOSED) {
          es.close();
          es = null;
          if (!retry) retry = setTimeout(() => { retry = null; open(); }, 30_000);
        }
      };
    };
    open();

    const poll = setInterval(() => {
      if (live || stopped || document.visibilityState === "hidden") return;
      emit({ type: "poll" });
      refreshLists();
    }, POLL_MS);

    return () => {
      stopped = true;
      es?.close();
      if (retry) clearTimeout(retry);
      clearInterval(poll);
    };
  }, [qc]);
  return null;
}
