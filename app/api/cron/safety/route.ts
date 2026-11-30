import { cronRoute } from "@/lib/cron";
import { runSafetyJob } from "@/lib/server/field-ops/safety";

export const dynamic = "force-dynamic";

// Every minute (vercel.json, or scripts/worker.mjs): remind lone workers whose
// welfare check-in is overdue, then alert the company's safety contacts and
// console users. Each reminder and escalation happens once per check.
export const GET = cronRoute("safety", () => runSafetyJob());
export const POST = GET;
