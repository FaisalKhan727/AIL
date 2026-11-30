"use client";
import * as React from "react";
import Link from "next/link";
import { ArrowLeft, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

/** The toolbar above a printable document; hidden when printing. */
export function PrintBar({ back, backLabel, children, autoPrint }: { back?: string; backLabel?: string; children?: React.ReactNode; autoPrint?: boolean }) {
  React.useEffect(() => {
    if (autoPrint) setTimeout(() => window.print(), 300);
  }, [autoPrint]);
  return (
    <div className="doc-noprint mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center gap-2">
      {back && <Button asChild variant="ghost" size="sm"><Link href={back}><ArrowLeft className="h-4 w-4" /> {backLabel ?? "Back"}</Link></Button>}
      <span className="flex-1" />
      {children}
      <Button size="sm" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print or save as PDF</Button>
    </div>
  );
}
