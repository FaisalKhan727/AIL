"use client";
import * as React from "react";

// Shown when a page throws. The digest matches the server log entry.
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  React.useEffect(() => { console.error(error); }, [error]);
  return (
    <main className="flex min-h-[60dvh] items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-lg border bg-card p-6">
        <p className="num text-xs uppercase tracking-wider text-muted-foreground">Something went wrong</p>
        <h1 className="mt-1 font-display text-2xl font-semibold">This page couldn&apos;t load</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Try again. If it keeps happening, tell your administrator{error.digest ? <> and quote <span className="num">{error.digest}</span></> : null}.
        </p>
        <div className="mt-5 flex gap-2">
          <button onClick={reset} className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90">Try again</button>
          <a href="/dashboard" className="inline-flex h-9 items-center rounded-md border px-4 text-sm font-medium hover:bg-accent">Dashboard</a>
        </div>
      </div>
    </main>
  );
}
