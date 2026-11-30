"use client";
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarClock, MoreHorizontal, Send } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { ScheduleBoard } from "@/components/schedule/schedule-board";
import { api } from "@/lib/fetcher";

interface Sched { roster: { name: string; startDate: string; endDate: string; status: string }; totals: { unpublished: number; blocks: number; open: number; shifts: number } }

export default function RosterPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery<Sched>({ queryKey: ["schedule", id], queryFn: () => api(`/api/schedule/${id}`) });
  const [more, setMore] = React.useState(false);
  const reload = () => qc.invalidateQueries({ queryKey: ["schedule", id] });

  async function publish() {
    if (data && data.totals.open > 0 && !confirm(`${data.totals.open} open shift${data.totals.open === 1 ? " is" : "s are"} still unassigned. Publish the assigned shifts now?`)) return;
    try {
      const r = await api<{ sent: number; failedCount: number; failed: { to: string; error?: string }[] }>(`/api/rosters/${id}/publish`, { method: "POST" });
      if (r.sent === 0 && r.failedCount === 0) toast({ title: "Nothing new to send", description: "Every assigned shift has already been sent." });
      else if (r.failedCount > 0) toast({ title: `Sent ${r.sent}, ${r.failedCount} failed`, description: r.failed.map((f) => `${f.to}: ${f.error ?? "failed"}`).join("\n"), variant: "error" });
      else toast({ title: `Published: texting ${r.sent} employee${r.sent === 1 ? "" : "s"}`, description: "The texts go out in the background; replies show on the schedule.", variant: "success" });
    } catch (e) {
      toast({ title: "Not published", description: e instanceof Error ? e.message : "", variant: "error" });
    }
    reload();
  }
  async function fill() {
    try {
      const preview = await api<{ toAdd: number }>(`/api/rosters/${id}/fill`, { method: "POST", body: JSON.stringify({ preview: true }) });
      if (preview.toAdd === 0) { toast({ title: "Nothing to add", description: "Every patterned shift for these dates is already on the roster." }); return; }
      if (!confirm(`Add ${preview.toAdd} open shift${preview.toAdd === 1 ? "" : "s"} from your locations' shift patterns?`)) return;
      const r = await api<{ added: number }>(`/api/rosters/${id}/fill`, { method: "POST", body: JSON.stringify({}) });
      toast({ title: `${r.added} open shifts added`, description: "Drag employees onto them, or open one to see who's best placed.", variant: "success" });
    } catch (e) {
      toast({ title: "Couldn't fill from patterns", description: e instanceof Error ? e.message : "", variant: "error" });
    }
    reload();
  }
  async function resend() {
    try { await api(`/api/rosters/${id}/resend`, { method: "POST" }); toast({ title: "Reminders sent to everyone who hasn't replied", variant: "success" }); }
    catch (e) { toast({ title: "Not sent", description: e instanceof Error ? e.message : "", variant: "error" }); }
    setMore(false);
  }
  async function remove() {
    setMore(false);
    if (!confirm(`Delete the roster "${data?.roster.name}" and its unworked shifts? This can't be undone.`)) return;
    try { await api(`/api/rosters/${id}`, { method: "DELETE" }); toast({ title: "Roster deleted", variant: "success" }); router.push("/rosters"); }
    catch (e) { toast({ title: "Not deleted", description: e instanceof Error ? e.message : "", variant: "error" }); }
  }

  const range = data ? `${new Date(data.roster.startDate).toLocaleDateString("en-AU", { day: "numeric", month: "short" })} – ${new Date(data.roster.endDate).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}` : "";
  return (
    <>
      <Link href="/rosters" className="no-print mb-2 inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" /> Schedule</Link>
      <PageHeader
        title={data?.roster.name ?? "Roster"}
        description={range}
        actions={
          <div className="no-print flex items-center gap-2">
            <Button variant="outline" onClick={fill} title="Create this roster's shifts from each location's shift patterns"><CalendarClock /> Fill from patterns</Button>
            <Button onClick={publish} disabled={!data || data.totals.unpublished === 0} title={data?.totals.blocks ? "Resolve the conflicts first" : undefined}>
              <Send /> Publish{data && data.totals.unpublished ? ` (${data.totals.unpublished})` : ""}
            </Button>
            <div className="relative">
              <Button variant="ghost" size="icon" aria-label="More actions" aria-expanded={more} onClick={() => setMore((m) => !m)}><MoreHorizontal /></Button>
              {more && (
                <div role="menu" className="absolute right-0 top-10 z-40 w-56 rounded-lg border bg-popover p-1 text-[13px] shadow-[0_8px_24px_-8px_rgb(16_24_40/0.18)]">
                  <button role="menuitem" className="flex h-8 w-full items-center rounded-md px-2 text-left hover:bg-muted" onClick={resend}>Remind everyone who hasn&apos;t replied</button>
                  <button role="menuitem" className="flex h-8 w-full items-center rounded-md px-2 text-left text-destructive hover:bg-destructive/[0.07]" onClick={remove}>Delete roster</button>
                </div>
              )}
            </div>
          </div>
        }
      />
      <ScheduleBoard rosterId={id} />
    </>
  );
}
