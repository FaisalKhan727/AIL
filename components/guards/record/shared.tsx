"use client";
// Small building blocks shared by the employee record's tabs.
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import type { LeaveBalanceResult } from "@/lib/hr";

export function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-[12px] font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-[13px]">{children ?? "—"}</dd>
    </div>
  );
}

export function Fields({ children }: { children: React.ReactNode }) {
  return <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">{children}</dl>;
}

/** yyyy-MM-dd (or ISO) as dd/MM/yyyy. */
export function auDay(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

export function auDateTime(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-AU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export const fmtHours = (n: number | null | undefined) => (n == null ? "—" : `${(Math.round(n * 100) / 100).toLocaleString("en-AU", { maximumFractionDigits: 2 })} h`);
export const fmtBytes = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export const EMPLOYMENT_LABEL: Record<string, string> = { FULL_TIME: "Full-time", PART_TIME: "Part-time", CASUAL: "Casual" };

/** Whether the signed-in admin has HR access (and is an owner). */
export function useHrAccess() {
  return useQuery<{ canAccess: boolean; isOwner: boolean }>({ queryKey: ["hr-settings"], queryFn: () => api(`/api/hr/settings`), staleTime: 60_000 });
}

export function RestrictedNote() {
  return (
    <div className="rounded-lg border border-dashed bg-card px-4 py-8 text-center text-[13px] text-muted-foreground">
      HR records are restricted to selected admins. Ask an owner to give you HR access.
    </div>
  );
}

/** Multipart upload (the JSON fetcher sets a JSON content type, so it can't send files). */
export async function upload<T>(url: string, form: FormData): Promise<T> {
  const res = await fetch(url, { method: "POST", body: form });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error((body && typeof body.error === "string" && body.error) || `Upload failed (${res.status})`);
  return body as T;
}

export function LeaveBalanceTiles({ balances }: { balances: LeaveBalanceResult[] }) {
  return (
    <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2">
      {balances.map((b) => (
        <div key={b.type} className="bg-card px-4 py-3">
          <div className="text-[12px] font-medium text-muted-foreground">{b.type === "ANNUAL" ? "Annual leave" : "Personal/carer's leave"}</div>
          <div className="mt-1 text-[20px] font-semibold leading-7 tabular-nums">{b.balance === null ? "—" : fmtHours(b.balance)}</div>
          <div className="mt-0.5 text-[12px] text-muted-foreground">
            {b.known
              ? `${b.opening !== null ? `${fmtHours(b.opening)} at ${auDay(b.asAt)}` : "From start date"}${b.accrued ? ` + ${fmtHours(b.accrued)} accrued` : ""}${b.taken ? ` − ${fmtHours(b.taken)} taken` : ""}`
              : b.note}
          </div>
        </div>
      ))}
    </div>
  );
}
