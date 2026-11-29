import { Badge } from "@/components/ui/badge";
import { statusBadgeClass } from "@/lib/utils";

export function StatusBadge({ status }: { status: string }) {
  const label = status.replace(/_/g, " ").toLowerCase();
  return <Badge className={statusBadgeClass(status)}>{label.charAt(0).toUpperCase() + label.slice(1)}</Badge>;
}
