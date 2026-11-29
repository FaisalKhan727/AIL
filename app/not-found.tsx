import Link from "next/link";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm rounded-lg border bg-card p-6">
        <p className="num text-xs uppercase tracking-wider text-muted-foreground">Error 404</p>
        <h1 className="mt-1 font-display text-2xl font-semibold">Page not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">The link may be old, or the record was removed.</p>
        <div className="mt-5 flex gap-2">
          <Link href="/dashboard" className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90">Go to dashboard</Link>
          <Link href="/m" className="inline-flex h-9 items-center rounded-md border px-4 text-sm font-medium hover:bg-accent">Guard app</Link>
        </div>
      </div>
    </main>
  );
}
