"use client";
import * as React from "react";
import Link from "next/link";
import { BookOpenText, ChevronRight, ClipboardList, DoorOpen, FileCheck2, KeySquare } from "lucide-react";
import { NoSites, SitePicker, useChosenSite } from "@/components/field-ops/guard-site";
import { cn } from "@/lib/utils";

function Tile({ href, icon: Icon, title, sub, alert, testId }: { href: string; icon: React.ElementType; title: string; sub: string; alert?: boolean; testId?: string }) {
  return (
    <Link href={href} data-testid={testId} className={cn("flex min-h-[56px] items-center gap-3 rounded-lg border bg-card p-3.5", alert && "border-warning/60 bg-warning/[0.07]")}>
      <Icon className={cn("h-5 w-5 shrink-0", alert ? "text-warning" : "text-muted-foreground")} />
      <span className="flex-1"><span className="block font-medium">{title}</span><span className="block text-xs text-muted-foreground">{sub}</span></span>
      <ChevronRight className="h-4 w-4 text-muted-foreground" />
    </Link>
  );
}

function Hub() {
  const { site, siteId, hub, setSite, loading } = useChosenSite();
  if (loading || !hub) return <p className="text-muted-foreground">Loading…</p>;
  const q = siteId ? `?site=${siteId}` : "";
  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-bold">Site</h1>
      {!site ? <NoSites /> : (
        <>
          <SitePicker sites={hub.sites} value={siteId} onChange={setSite} />
          <div>
            <div className="text-base font-semibold">{site.name}</div>
            <div className="text-sm text-muted-foreground">{site.address}</div>
          </div>
          <div className="space-y-2">
            <Tile href={`/m/post-orders${q}`} icon={FileCheck2} title="Post orders" sub={site.pendingPostOrders ? `${site.pendingPostOrders} to read and acknowledge` : "Site instructions"} alert={site.pendingPostOrders > 0} testId="tile-post-orders" />
            {hub.security && <Tile href={`/m/site/log${q}`} icon={BookOpenText} title="Occurrence book" sub="Log what happens on shift, handover notes" testId="tile-log" />}
            {hub.security && <Tile href={`/m/site/visitors${q}`} icon={DoorOpen} title="Visitors" sub={site.visitorsOnSite ? `${site.visitorsOnSite} on site now` : "Sign visitors in and out"} testId="tile-visitors" />}
            {hub.security && <Tile href={`/m/site/keys${q}`} icon={KeySquare} title="Keys and equipment" sub="Issue and return keys, cards and radios" testId="tile-keys" />}
            {hub.forms && <Tile href={`/m/forms${q}`} icon={ClipboardList} title="Forms" sub={site.formCount ? `${site.formCount} form${site.formCount === 1 ? "" : "s"} for this site` : "No forms for this site"} testId="tile-forms" />}
          </div>
        </>
      )}
    </div>
  );
}

export default function SitePage() {
  return <React.Suspense fallback={<p className="text-muted-foreground">Loading…</p>}><Hub /></React.Suspense>;
}
