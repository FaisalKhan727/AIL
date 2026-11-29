import { Badge } from "@/components/ui/badge";
import { STATUS_LABEL, type LicenceStatus } from "@/lib/licences";
import { cn } from "@/lib/utils";

const TONE: Record<LicenceStatus, string> = {
  VALID: "bg-success/[0.08] text-success border-success/25",
  EXPIRING: "bg-warning/[0.08] text-warning border-warning/25",
  URGENT: "bg-destructive/[0.07] text-destructive border-destructive/25",
  EXPIRED: "bg-red-600 text-white border-red-600",
  UNVERIFIED: "bg-primary/[0.07] text-primary border-primary/20",
  REJECTED: "bg-muted text-muted-foreground border-border line-through",
};

export function LicenceStatusBadge({ status, className }: { status: LicenceStatus; className?: string }) {
  return <Badge className={cn(TONE[status], className)}>{STATUS_LABEL[status]}</Badge>;
}

/** "in 12 days" / "3 days ago" / "today" */
export function daysLabel(days: number | null): string {
  if (days === null) return "No expiry";
  if (days === 0) return "today";
  if (days < 0) return `${-days} day${days === -1 ? "" : "s"} ago`;
  return `in ${days} day${days === 1 ? "" : "s"}`;
}

/** yyyy-MM-dd -> dd/MM/yyyy */
export function auDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}
