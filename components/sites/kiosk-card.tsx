"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, QrCode, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";

interface KioskView { configured: boolean; kioskPath: string | null }

/** Site detail: set up the tablet that shows the site's rotating clock-in QR code. */
export function KioskCard({ siteId }: { siteId: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = ["site-kiosk", siteId];
  const { data } = useQuery<KioskView>({ queryKey: key, queryFn: () => api(`/api/sites/${siteId}/kiosk`) });
  const [busy, setBusy] = React.useState(false);
  const [origin, setOrigin] = React.useState("");
  React.useEffect(() => setOrigin(window.location.origin), []);
  const link = data?.kioskPath ? `${origin}${data.kioskPath}` : "";

  async function run(method: "POST" | "DELETE") {
    if (method === "POST" && data?.configured && !confirm("Rotate the kiosk? The current link and QR code stop working, and the site tablet needs the new link.")) return;
    if (method === "DELETE" && !confirm("Turn off QR clock-in for this site? The kiosk link stops working.")) return;
    setBusy(true);
    try {
      const r = await api<KioskView>(`/api/sites/${siteId}/kiosk`, { method });
      qc.setQueryData(key, r);
      toast({ title: method === "DELETE" ? "QR clock-in turned off" : data?.configured ? "Kiosk rotated" : "Kiosk set up", variant: "success" });
    } catch (e) {
      toast({ title: "Couldn't update the kiosk", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mb-4" data-testid="kiosk-card">
      <CardHeader><CardTitle className="flex items-center gap-2"><QrCode className="h-4 w-4" /> Kiosk and QR clock-in</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Open the kiosk link on a tablet at the site. It shows a QR code that changes every minute; staff scan it with the
          staff app to clock in and out, with no location check needed.
        </p>
        {data?.configured && link ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <code className="max-w-full truncate rounded border bg-muted/40 px-2 py-1 font-mono text-xs" data-testid="kiosk-link">{link}</code>
              <Button size="sm" variant="outline" onClick={() => { navigator.clipboard?.writeText(link); toast({ title: "Kiosk link copied", variant: "success" }); }}>
                <Copy className="h-4 w-4" /> Copy
              </Button>
              <Button size="sm" variant="outline" asChild>
                <a href={link} target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4" /> Open</a>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Anyone with this link can show the code, so keep it on the site tablet. Rotate it if it gets out.</p>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => run("POST")}><RefreshCw className="h-4 w-4" /> Rotate</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => run("DELETE")}>Turn off</Button>
            </div>
          </>
        ) : (
          <Button size="sm" disabled={busy || !data} onClick={() => run("POST")}><QrCode className="h-4 w-4" /> Set up kiosk</Button>
        )}
      </CardContent>
    </Card>
  );
}
