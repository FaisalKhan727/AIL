"use client";
import * as React from "react";
import { cn } from "@/lib/utils";

/** The company's own logo (from its invoice template), small, beside the Vigilo mark. Hidden if it fails to load. */
export function CompanyLogo({ src, className }: { src: string; className?: string }) {
  const [failed, setFailed] = React.useState(false);
  if (failed) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- served by /api/branding/logo, sized by CSS
    <img src={src} alt="" data-testid="company-logo" className={cn("h-6 max-w-[72px] shrink-0 object-contain", className)} onError={() => setFailed(true)} />
  );
}
