"use client";
import * as React from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { PageHeader } from "@/components/shell/page-header";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Pill, type Tone } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { useDebouncedValue } from "@/lib/use-debounced-value";

interface AuditEvent {
  id: string; at: string; actorType: string; actorId: string | null; actorName: string | null; action: string;
  targetType: string | null; targetId: string | null; summary: string; ip: string | null; userAgent: string | null; meta: unknown;
}
interface Page { events: AuditEvent[]; nextCursor: string | null }

const ACTION_GROUPS = [
  { value: "", label: "All actions" },
  { value: "admin.login", label: "Admin sign-ins" },
  { value: "admin.", label: "Admin accounts and security" },
  { value: "client.", label: "Client portal" },
  { value: "subcontractor.", label: "Subcontractor portal" },
  { value: "settings.", label: "Settings" },
  { value: "payroll.", label: "Pay rules" },
  { value: "payrun.", label: "Pay runs" },
  { value: "invoice.", label: "Invoices" },
  { value: "guard.", label: "Employees" },
  { value: "import.", label: "Imports" },
  { value: "export.", label: "Exports and downloads" },
  { value: "api_key.", label: "API keys" },
  { value: "webhook.", label: "Webhooks" },
  { value: "portal.", label: "Portal access" },
];

const ACTOR_TONE: Record<string, Tone> = { ADMIN: "blue", API_KEY: "purple", CLIENT: "grey", SUBCONTRACTOR: "grey", GUARD: "grey", SYSTEM: "grey" };
const actorLabel = (t: string) => ({ ADMIN: "Admin", API_KEY: "API key", CLIENT: "Client", SUBCONTRACTOR: "Subcontractor", GUARD: "Employee", SYSTEM: "System" }[t] ?? t);
const failed = (a: string) => /_failed$|\.mfa_failed$/.test(a);

export default function AuditLogPage() {
  const { data: session } = useSession();
  const isOwner = session?.user?.role === "OWNER";
  const [action, setAction] = React.useState("");
  const [actor, setActor] = React.useState("");
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [open, setOpen] = React.useState<string | null>(null);
  const actorQ = useDebouncedValue(actor);

  const params = React.useMemo(() => {
    const p = new URLSearchParams();
    if (action) p.set("action", action);
    if (actorQ.trim()) p.set("actor", actorQ.trim());
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    return p;
  }, [action, actorQ, from, to]);

  const q = useInfiniteQuery<Page>({
    queryKey: ["audit", params.toString()],
    enabled: isOwner,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams(params);
      p.set("limit", "50");
      if (pageParam) p.set("cursor", String(pageParam));
      return api(`/api/audit?${p}`);
    },
    getNextPageParam: (last) => last.nextCursor,
  });
  const events = q.data?.pages.flatMap((p) => p.events) ?? [];

  if (session && !isOwner) {
    return (
      <>
        <PageHeader title="Audit log" />
        <EmptyState title="Only owners can see the audit log">Ask an owner of your company if you need to know who changed something.</EmptyState>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Sign-ins, security changes, settings, pay, invoices, exports and API activity across your company. Events can't be edited or deleted."
        actions={<Button variant="outline" onClick={() => { window.location.href = `/api/audit/export?${params}`; }}>Export CSV</Button>}
      />
      <div className="mb-4 grid gap-3 rounded-lg border bg-card p-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1">
          <Label htmlFor="f-action">Action</Label>
          <Select id="f-action" value={action} onChange={(e) => setAction(e.target.value)}>
            {ACTION_GROUPS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="f-actor">Who</Label>
          <Input id="f-actor" placeholder="Name or id" value={actor} onChange={(e) => setActor(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="f-from">From</Label>
          <Input id="f-from" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="f-to">To</Label>
          <Input id="f-to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>

      {q.isError ? <ErrorState onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton rows={8} /> : events.length === 0 ? (
        <EmptyState title="No events match">Try a wider date range or a different action.</EmptyState>
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow><TableHead className="hidden w-[150px] sm:table-cell">When</TableHead><TableHead className="hidden sm:table-cell">Who</TableHead><TableHead>What</TableHead><TableHead className="hidden md:table-cell">Action</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {events.map((e) => (
                <React.Fragment key={e.id}>
                  <TableRow className="cursor-pointer" onClick={() => setOpen(open === e.id ? null : e.id)}>
                    <TableCell className="hidden sm:table-cell num whitespace-nowrap text-[13px] text-muted-foreground">{new Date(e.at).toLocaleString("en-AU", { dateStyle: "short", timeStyle: "short" })}</TableCell>
                    <TableCell className="hidden text-[13px] sm:table-cell"><span className="mr-1.5">{e.actorName ?? "Unknown"}</span><Pill tone={ACTOR_TONE[e.actorType] ?? "grey"}>{actorLabel(e.actorType)}</Pill></TableCell>
                    <TableCell className="text-[13px] [overflow-wrap:anywhere]"><span className={failed(e.action) ? "text-destructive" : ""}>{e.summary}</span><span className="mt-0.5 block text-[12px] text-muted-foreground sm:hidden">{e.actorName ?? "Unknown"} · {new Date(e.at).toLocaleString("en-AU", { dateStyle: "short", timeStyle: "short" })}</span></TableCell>
                    <TableCell className="hidden font-mono text-[12px] text-muted-foreground md:table-cell">{e.action}</TableCell>
                  </TableRow>
                  {open === e.id && (
                    <TableRow>
                      <TableCell colSpan={4} className="bg-muted/30 text-[12px]">
                        <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[120px_1fr]">
                          <dt className="text-muted-foreground">Action</dt><dd className="font-mono">{e.action}</dd>
                          {e.targetType && <><dt className="text-muted-foreground">Target</dt><dd className="break-all font-mono">{e.targetType} {e.targetId}</dd></>}
                          <dt className="text-muted-foreground">IP address</dt><dd className="font-mono">{e.ip ?? "Not recorded"}</dd>
                          {e.userAgent && <><dt className="text-muted-foreground">Browser</dt><dd className="break-all">{e.userAgent}</dd></>}
                          {e.meta != null && <><dt className="text-muted-foreground">Details</dt><dd className="break-all font-mono">{JSON.stringify(e.meta)}</dd></>}
                        </dl>
                      </TableCell>
                    </TableRow>
                  )}
                </React.Fragment>
              ))}
            </TableBody>
          </Table>
          {q.hasNextPage && (
            <div className="border-t p-2 text-center">
              <Button size="sm" variant="outline" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>{q.isFetchingNextPage ? "Loading…" : "Load older events"}</Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
