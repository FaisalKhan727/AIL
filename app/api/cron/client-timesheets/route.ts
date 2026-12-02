import { cronRoute } from "@/lib/cron";
import { runClientTimesheetTasks } from "@/lib/server/client-timesheets";

export const dynamic = "force-dynamic";

// Hourly (vercel.json): client approvals whose worked times changed go back
// to waiting, and with client_timesheet_auto_approve_days set, shifts a
// client didn't action in time are approved automatically.
export const GET = cronRoute("client-timesheets", () => runClientTimesheetTasks());
export const POST = GET;
