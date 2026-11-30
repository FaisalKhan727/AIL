"use client";
// Shared pieces of the staff app's Site screens: the location picker, photo
// input and the back link.
import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Camera, ChevronLeft, X } from "lucide-react";
import { Select } from "@/components/ui/select";
import { api } from "@/lib/fetcher";
import { fileToDataUrl } from "@/lib/file-to-dataurl";
import type { FormField } from "@/lib/field-ops/forms";

export interface GuardForm { id: string; name: string; description: string | null; version: number; siteIds: string[]; fields: FormField[] }
export interface GuardForms { sites: { id: string; name: string; onShift: boolean }[]; forms: GuardForm[] }

export interface GuardSiteRow { id: string; name: string; address: string; shiftId: string | null; onShift: boolean; startAt: string | null; endAt: string | null; pendingPostOrders: number; formCount: number; visitorsOnSite: number }
export interface SiteHub { security: boolean; forms: boolean; sites: GuardSiteRow[] }

export function useSiteHub() {
  return useQuery<SiteHub>({ queryKey: ["m-site"], queryFn: () => api(`/api/m/site`), refetchInterval: 60_000 });
}

/** The chosen location (?site=), defaulting to the one the guard is on shift at. */
export function useChosenSite(): { siteId: string | null; site: GuardSiteRow | null; hub: SiteHub | undefined; setSite: (id: string) => void; loading: boolean } {
  const params = useSearchParams();
  const router = useRouter();
  const { data, isLoading } = useSiteHub();
  const wanted = params.get("site");
  const site = data?.sites.find((s) => s.id === wanted) ?? data?.sites[0] ?? null;
  const setSite = (id: string) => {
    const u = new URL(window.location.href);
    u.searchParams.set("site", id);
    router.replace(`${u.pathname}?${u.searchParams.toString()}`);
  };
  return { siteId: site?.id ?? null, site, hub: data, setSite, loading: isLoading };
}

export function SitePicker({ sites, value, onChange }: { sites: GuardSiteRow[]; value: string | null; onChange: (id: string) => void }) {
  if (sites.length <= 1) return null;
  return (
    <Select aria-label="Location" value={value ?? ""} onChange={(e) => onChange(e.target.value)} className="h-11">
      {sites.map((s) => <option key={s.id} value={s.id}>{s.name}{s.onShift ? " (on shift)" : ""}</option>)}
    </Select>
  );
}

export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
      <ChevronLeft className="h-4 w-4" /> {label}
    </Link>
  );
}

export function NoSites() {
  return <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">You aren&apos;t rostered anywhere in the next 12 hours, so there&apos;s no site log to open.</p>;
}

/** A photo from the camera or library, downscaled and returned as a data URL. */
export function PhotoInput({ value, onChange, label = "Add photo", testId }: { value: string | null; onChange: (v: string | null) => void; label?: string; testId?: string }) {
  const ref = React.useRef<HTMLInputElement>(null);
  const [err, setErr] = React.useState<string | null>(null);
  return (
    <div>
      {value ? (
        <div className="relative inline-block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={value} alt="Attached" className="h-24 rounded-md border object-cover" />
          <button type="button" aria-label="Remove photo" onClick={() => onChange(null)} className="absolute -right-2 -top-2 rounded-full border bg-card p-1"><X className="h-3.5 w-3.5" /></button>
        </div>
      ) : (
        <button type="button" onClick={() => ref.current?.click()} className="flex h-11 items-center gap-2 rounded-md border border-dashed px-3 text-sm text-muted-foreground">
          <Camera className="h-4 w-4" /> {label}
        </button>
      )}
      <input
        ref={ref}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        data-testid={testId}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try { setErr(null); onChange((await fileToDataUrl(f)).dataUrl); } catch (x) { setErr(x instanceof Error ? x.message : "That photo couldn't be used."); }
        }}
      />
      {err && <p className="mt-1 text-xs text-destructive">{err}</p>}
    </div>
  );
}
