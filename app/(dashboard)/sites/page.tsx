"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Search, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { SiteFormDialog } from "@/components/sites/site-form-dialog";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { useDebouncedValue } from "@/lib/use-debounced-value";

interface Site {
  id: string;
  name: string;
  address: string;
  contactName: string | null;
  contactPhone: string | null;
  active: boolean;
}

export default function SitesPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const debouncedQ = useDebouncedValue(q, 300);
  const { data: sites = [], isLoading, isFetching } = useQuery<Site[]>({
    queryKey: ["sites", debouncedQ],
    queryFn: () => api(`/api/sites?${debouncedQ ? `q=${encodeURIComponent(debouncedQ)}` : ""}`),
  });

  async function deleteSite(s: Site) {
    if (!confirm(`Delete "${s.name}"? Sites with shift history are kept as inactive instead of fully removed.`)) return;
    try {
      const r = await api<{ hardDeleted: boolean; shiftCount?: number }>(
        `/api/sites/${s.id}`,
        { method: "DELETE" },
      );
      toast({
        title: r.hardDeleted
          ? "Site deleted"
          : `Site deactivated (${r.shiftCount ?? 0} shifts in history)`,
        variant: "success",
      });
      qc.invalidateQueries({ queryKey: ["sites"] });
      qc.invalidateQueries({ queryKey: ["site", s.id] });
    } catch (e: unknown) {
      toast({ title: "Delete failed", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }

  return (
    <>
      <PageHeader title="Locations" description={`${sites.length} site${sites.length === 1 ? "" : "s"}`} actions={
        <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> Add Site</Button>
      } />
      <Card className="mb-4"><CardContent className="pt-6">
        <div className="relative max-w-md">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8 pr-16" placeholder="Search name or address" value={q} onChange={(e) => setQ(e.target.value)} />
          {isFetching && (
            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">Searching…</span>
          )}
        </div>
      </CardContent></Card>
      {/* Mobile: card list */}
      <div className="md:hidden space-y-2">
        {isLoading && <Card><CardContent className="py-8 text-center text-muted-foreground">Loading…</CardContent></Card>}
        {!isLoading && sites.length === 0 && (
          <Card><CardContent className="py-8 text-center text-muted-foreground">No sites yet.</CardContent></Card>
        )}
        {sites.map((s) => (
          <Card key={s.id}>
            <CardContent className="p-3 flex items-start gap-3">
              <Link href={`/sites/${s.id}`} className="flex-1 min-w-0 active:opacity-70">
                <div className="font-semibold text-base truncate">{s.name}</div>
                <div className="text-sm text-muted-foreground truncate">{s.address}</div>
                <div className="mt-1 flex items-center gap-2 flex-wrap text-xs">
                  {s.active
                    ? <Badge className="bg-success/[0.08] text-success border-success/25">Active</Badge>
                    : <Badge className="bg-muted text-muted-foreground border-border">Inactive</Badge>}
                  {s.contactName && (
                    <span className="text-muted-foreground truncate">
                      {s.contactName}{s.contactPhone ? ` · ${s.contactPhone}` : ""}
                    </span>
                  )}
                </div>
              </Link>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Delete site"
                onClick={() => deleteSite(s)}
                className="text-destructive hover:bg-destructive/[0.07] -mr-1"
              >
                <Trash2 className="h-5 w-5" />
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Desktop: table */}
      <Card className="hidden md:block"><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Name</TableHead><TableHead>Address</TableHead><TableHead>Contact</TableHead><TableHead>Status</TableHead>
            <TableHead className="w-12"></TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {isLoading && <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">Loading…</TableCell></TableRow>}
            {!isLoading && sites.length === 0 && <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">No sites yet.</TableCell></TableRow>}
            {sites.map((s) => (
              <TableRow key={s.id}>
                <TableCell><Link href={`/sites/${s.id}`} className="font-medium hover:underline">{s.name}</Link></TableCell>
                <TableCell className="text-sm">{s.address}</TableCell>
                <TableCell className="text-sm">{s.contactName ? `${s.contactName}${s.contactPhone ? ` · ${s.contactPhone}` : ""}` : "—"}</TableCell>
                <TableCell>
                  {s.active
                    ? <Badge className="bg-success/[0.08] text-success border-success/25">Active</Badge>
                    : <Badge className="bg-muted text-muted-foreground border-border">Inactive</Badge>}
                </TableCell>
                <TableCell>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Delete site"
                    onClick={() => deleteSite(s)}
                    className="text-destructive hover:bg-destructive/[0.07]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
      <SiteFormDialog open={open} onOpenChange={setOpen} onSaved={() => qc.invalidateQueries({ queryKey: ["sites"] })} />
    </>
  );
}
