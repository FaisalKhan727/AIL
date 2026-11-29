import * as React from "react";
import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Grey placeholder rows while data loads. */
export function Skeleton({ rows = 5, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("overflow-hidden rounded-lg border bg-card", className)} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-11 items-center gap-4 border-b px-4 last:border-0">
          <span className="h-3 w-40 animate-pulse rounded bg-muted" />
          <span className="h-3 flex-1 animate-pulse rounded bg-muted" style={{ maxWidth: `${30 + ((i * 37) % 40)}%` }} />
          <span className="h-3 w-16 animate-pulse rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}

/** A request failed: say so plainly and offer a retry, instead of showing an empty list. */
export function ErrorState({ message = "This couldn't be loaded.", onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-2 rounded-lg border bg-card px-4 py-10 text-center">
      <AlertCircle className="h-5 w-5 text-destructive" strokeWidth={1.75} />
      <p className="text-[14px] font-medium">{message}</p>
      <p className="text-[13px] text-muted-foreground">Check your connection and try again. If it keeps happening, contact support from Help.</p>
      {onRetry && <Button size="sm" variant="outline" className="mt-1" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

/** Nothing here yet, with what to do about it. */
export function EmptyState({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed bg-card px-4 py-10 text-center">
      <p className="text-[14px] font-medium">{title}</p>
      {children && <p className="max-w-md text-[13px] text-muted-foreground">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
