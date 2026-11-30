import { cronRoute } from "@/lib/cron";
import { pruneJobs, runJobs } from "@/lib/jobs";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Every minute (vercel.json), and from scripts/worker.mjs on long-running
// hosts: run due background jobs for up to ~45 seconds, put back jobs whose
// worker died, and clear out old finished ones.
async function run() {
  const result = await runJobs({ budgetMs: 45_000 });
  const pruned = await pruneJobs();
  return { ...result, pruned };
}

export const GET = cronRoute("jobs", run);
export const POST = GET;
