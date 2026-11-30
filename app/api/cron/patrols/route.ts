import { cronRoute } from "@/lib/cron";
import { prisma } from "@/lib/prisma";
import { generateScheduledJobs } from "@/lib/server/patrol";
import { patrolTimingAlerts } from "@/lib/server/patrol-scan";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Every few minutes: create the next week's scheduled patrol tours for runs
// with a schedule, then alert managers (through the job queue) about tours
// not started on time and tours still running after their window.
async function run() {
  const companies = await prisma.patrolRun.findMany({ where: { active: true, toursPerDay: { gt: 0 } }, distinct: ["companyId"], select: { companyId: true } });
  const off = new Set((await prisma.setting.findMany({ where: { key: "module_security", value: "false" }, select: { companyId: true } })).map((s) => s.companyId));
  let created = 0;
  for (const c of companies) if (!off.has(c.companyId)) created += await generateScheduledJobs(c.companyId);
  const alerts = await patrolTimingAlerts();
  return { companies: companies.length, created, ...alerts };
}

export const GET = cronRoute("patrols", run);
