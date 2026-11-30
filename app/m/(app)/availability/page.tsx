"use client";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { AvailabilityEditor } from "@/components/shared/availability-editor";

export default function GuardAvailability() {
  return (
    <div className="space-y-4">
      <Link href="/m/profile" className="-ml-1 inline-flex h-11 items-center gap-1 text-sm text-muted-foreground"><ChevronLeft className="h-4 w-4" /> Profile</Link>
      <div>
        <h1 className="font-display text-2xl font-bold">Availability</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Tell the office when you can work. They&apos;ll see a warning if they roster you outside it. For time off, request leave instead.
        </p>
      </div>
      <AvailabilityEditor endpoint="/api/m/availability" large />
      <Link href="/m/leave" className="flex h-11 items-center text-sm text-cyan underline-offset-4 hover:underline">Request leave →</Link>
    </div>
  );
}
