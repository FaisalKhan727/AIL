"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { DataTable, Pill } from "@/components/ops/kit";
import { expiryState } from "@/lib/hr";
import { auDay } from "@/components/guards/record/shared";

interface Item { id: string; kind: "VISA" | "DOCUMENT"; label: string; expiryDate: string; guardId: string; guardName: string }

/** Compliance page: visas and employee documents expired or expiring within 30 days. Shown to admins with HR access only. */
export function HrExpiringCard() {
  const q = useQuery<{ items: Item[] }>({
    queryKey: ["hr-expiring"],
    queryFn: async () => {
      const res = await fetch("/api/hr/expiring");
      if (res.status === 403) return { items: [] };
      if (!res.ok) throw new Error("load failed");
      return res.json();
    },
    refetchInterval: 120_000,
  });
  if (!q.data || q.data.items.length === 0) return null;
  return (
    <section className="mt-6">
      <h2 className="mb-1 !font-sans text-[14px] font-semibold !tracking-normal">Employee documents and visas</h2>
      <p className="mb-3 text-[13px] text-muted-foreground">Expired or expiring within 30 days. Employees and your alert phones are texted automatically.</p>
      <DataTable
        rows={q.data.items}
        empty="Nothing expiring."
        pageSize={10}
        cols={[
          { h: "Employee", c: (i) => <Link className="font-medium hover:underline" href={`/guards/${i.guardId}?tab=${i.kind === "VISA" ? "hr" : "documents"}`}>{i.guardName}</Link> },
          { h: "Record", c: (i) => i.label },
          { h: "Expires", c: (i) => <span className="flex flex-wrap items-center gap-1"><span className="num">{auDay(i.expiryDate)}</span>{expiryState(i.expiryDate) === "EXPIRED" ? <Pill tone="red">Expired</Pill> : <Pill tone="amber">Soon</Pill>}</span> },
        ]}
      />
    </section>
  );
}
