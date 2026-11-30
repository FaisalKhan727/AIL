import { cronRoute } from "@/lib/cron";
import { runHrReminders } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

// Daily (vercel.json): visa and employee-document expiry reminders, texted to
// the employee and the company's alert phones through the job queue.
export const GET = cronRoute("hr-reminders", () => runHrReminders());
export const POST = GET;
