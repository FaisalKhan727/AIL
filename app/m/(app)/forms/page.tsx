"use client";
import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, CloudOff } from "lucide-react";
import { api } from "@/lib/fetcher";
import { BackLink } from "@/components/field-ops/guard-site";
import { useFieldQueue } from "@/components/field-ops/guard-safety";
import type { GuardForms } from "@/components/field-ops/guard-site";

function List() {
  const site = useSearchParams().get("site");
  const { data, isLoading } = useQuery<GuardForms>({ queryKey: ["m-forms"], queryFn: () => api(`/api/m/forms`) });
  const queued = useFieldQueue("form");
  if (isLoading || !data) return <p className="text-muted-foreground">Loading…</p>;
  const forms = data.forms.filter((f) => !site || !f.siteIds.length || f.siteIds.includes(site));
  return (
    <div className="space-y-4">
      <BackLink href={site ? `/m/site?site=${site}` : "/m/site"} label="Site" />
      <h1 className="font-display text-2xl font-bold">Forms</h1>
      {queued.length > 0 && <p className="flex items-center gap-2 rounded-md bg-warning/10 p-2.5 text-xs" data-testid="forms-queued"><CloudOff className="h-4 w-4" /> {queued.length} form{queued.length === 1 ? "" : "s"} saved on this phone, waiting to send.</p>}
      {forms.length === 0 ? <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No forms to fill in here.</p> : (
        <ul className="space-y-2">
          {forms.map((f) => (
            <li key={f.id}>
              <Link href={`/m/forms/${f.id}${site ? `?site=${site}` : ""}`} className="flex items-center gap-3 rounded-lg border bg-card p-3.5" data-testid={`form-${f.name}`}>
                <span className="flex-1"><span className="block font-medium">{f.name}</span>{f.description && <span className="block text-xs text-muted-foreground">{f.description}</span>}</span>
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function FormsPage() {
  return <React.Suspense fallback={<p className="text-muted-foreground">Loading…</p>}><List /></React.Suspense>;
}
