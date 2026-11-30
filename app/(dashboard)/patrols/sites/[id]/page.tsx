"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Download, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/states";
import { Pill } from "@/components/ops/kit";
import { SiteSetup, useSite } from "@/components/patrols/setup";
import { METHOD_LABEL } from "@/components/patrols/types";
import { downloadCsv } from "@/lib/csv-client";
import { formatNfcUid, shortCode } from "@/lib/patrol/tokens";

// One site's sub-sites and checkpoints: labels, tags and the checkpoint list.
export default function PatrolSitePage() {
  const { id } = useParams<{ id: string }>();
  const site = useSite(id);
  if (site.isLoading) return <Skeleton rows={6} />;
  if (!site.data) return <p className="text-muted-foreground">Site not found.</p>;
  const s = site.data;
  const zoneName = (zid: string | null) => s.zones.find((z) => z.id === zid)?.name ?? "";

  function exportCsv() {
    downloadCsv(`checkpoints-${s.name.replace(/[^\w-]+/g, "-").toLowerCase()}.csv`, s.checkpoints.map((c) => ({
      Site: s.name, "Sub-site": zoneName(c.zoneId), Checkpoint: c.name, Method: METHOD_LABEL[c.method], "Label code": c.qrCode ? shortCode(c.qrCode) : "",
      "NFC tag": c.nfcUid ? formatNfcUid(c.nfcUid) : "", Latitude: c.latitude ?? "", Longitude: c.longitude ?? "", "Radius (m)": c.radiusM ?? "",
      "Photo required": c.requirePhoto ? "Yes" : "No", "Note required": c.requireNote ? "Yes" : "No", Active: c.active ? "Yes" : "No", Instructions: c.instructions ?? "",
    })));
  }

  return (
    <div className="space-y-4">
      <Link href="/patrols?tab=checkpoints" className="flex w-fit items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" /> Checkpoints</Link>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-title">{s.name}</h1>
          <p className="mt-1 text-[14px] text-muted-foreground">{s.address}{s.client ? ` · ${s.client.name}` : ""}</p>
          {s.patrolRuns.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">{s.patrolRuns.map((r) => <Link key={r.id} href={`/patrols/${r.id}/edit`}><Pill tone="blue">{r.code} {r.name}</Pill></Link>)}</div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={exportCsv} disabled={!s.checkpoints.length}><Download className="h-4 w-4" /> Export list</Button>
          <Button asChild disabled={!s.checkpoints.length}><Link href={`/patrols/sites/${s.id}/labels`} target="_blank"><Printer className="h-4 w-4" /> Print QR labels</Link></Button>
        </div>
      </div>
      <p className="rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
        Every checkpoint has a QR label: a phone camera opens it straight into the staff app. NFC tags are registered by typing the tag&apos;s ID here or by a supervisor tapping the tag with an Android phone in the staff app (iPhones can&apos;t read NFC in a browser, so iPhone users scan the QR label).
      </p>
      <section className="rounded-lg border bg-card p-4">
        <SiteSetup siteId={s.id} />
      </section>
    </div>
  );
}
