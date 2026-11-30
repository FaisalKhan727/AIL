"use client";
import * as React from "react";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import QRCode from "qrcode";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { checkpointUrl } from "@/lib/patrol/tokens";

interface Label { id: string; name: string; method: string; token: string; shortCode: string; siteName: string | null; zoneName: string | null }

// An A4 sheet of checkpoint labels, 3 by 4. Each QR code is a /c/<token>
// link: a phone camera opens it in the staff app and records the scan.
export default function LabelsPage() {
  const { id } = useParams<{ id: string }>();
  const { data, isLoading } = useQuery<Label[]>({ queryKey: ["patrol-labels", id], queryFn: () => api(`/api/checkpoints/labels?siteId=${id}`) });
  const [svgs, setSvgs] = React.useState<Record<string, string>>({});

  React.useEffect(() => {
    if (!data) return;
    let alive = true;
    Promise.all(data.map(async (l) => [l.id, await QRCode.toString(checkpointUrl(window.location.origin, l.token), { type: "svg", errorCorrectionLevel: "M", margin: 0, color: { dark: "#000000", light: "#FFFFFF" } })] as const))
      .then((pairs) => { if (alive) setSvgs(Object.fromEntries(pairs)); });
    return () => { alive = false; };
  }, [data]);

  if (isLoading) return <p className="text-muted-foreground">Loading…</p>;
  if (!data?.length) return <p className="text-muted-foreground">No active checkpoints at this site.</p>;
  const ready = Object.keys(svgs).length === data.length;
  return (
    <>
      <style>{`@media print { @page { size: A4; margin: 10mm; } .label-sheet { width: auto !important; } .qr-label { break-inside: avoid; } }`}</style>
      <div className="no-print mb-4 flex items-center justify-between gap-3">
        <p className="text-[13px] text-muted-foreground">{data.length} labels for {data[0].siteName}. Print on A4 label stock or plain paper and laminate. Stick each one at its checkpoint.</p>
        <Button disabled={!ready} onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
      </div>
      <div className="label-sheet print-sheet mx-auto grid w-[190mm] grid-cols-3 gap-[4mm] bg-white p-[2mm]" data-testid="label-sheet">
        {data.map((l) => (
          <div key={l.id} className="qr-label flex h-[64mm] flex-col items-center justify-between rounded border border-dashed border-neutral-400 p-[3mm] text-center text-black" data-testid="qr-label">
            <div className="w-full">
              <div className="truncate text-[11pt] font-bold leading-tight">{l.name}</div>
              <div className="truncate text-[8pt] text-neutral-600">{l.siteName}{l.zoneName ? ` · ${l.zoneName}` : ""}</div>
            </div>
            {svgs[l.id] ? <div className="h-[36mm] w-[36mm] [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: svgs[l.id] }} /> : <div className="h-[36mm] w-[36mm] bg-neutral-100" />}
            <div className="w-full">
              <div className="font-mono text-[10pt] tracking-widest">{l.shortCode}</div>
              <div className="text-[6.5pt] text-neutral-600">Patrol checkpoint · scan with the Vigilo staff app or your camera</div>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
